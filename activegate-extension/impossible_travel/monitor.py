"""Keeps recent sessions in memory and decides which cases are new. Knows nothing about Dynatrace extensions."""

import hashlib
import json
import os
from collections import defaultdict
from collections.abc import Iterator
from pathlib import Path

from .detect import Case, History, Session, Settings, Trips, find_trips, score_trips
from .diagnostics import Diagnostics
from .logins import FailedLogins, LoginWatch, Rules
from .places import PlaceIndex
from .usql import MINUTE, UsqlClient, UsqlError, among, to_session, why_unusable

HOUR = 60 * MINUTE
LONGEST_SESSION = 6 * HOUR
MOST_ALERTS = 100  # new or repeated ones in one scan. The others follow in the next scans
HISTORY_LASTS = 60 * MINUTE
MOST_HISTORIES = 1000  # users or devices read in one scan
OVERLAP = 2 * HOUR  # sessions appear only after they close, so each run reads the recent past again


class ReportedCases:
    """Remembers what was reported, also after a restart on the same ActiveGate. Holds no names."""

    def __init__(self, path: Path | None):
        self._path = path
        self._seen: dict[str, list[int]] = {}
        try:
            if path and (not hasattr(os, "getuid") or path.lstat().st_uid == os.getuid()):
                self._seen = {str(k): [int(rank), int(at)] for k, (rank, at) in json.loads(path.read_text("utf-8")).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            pass  # The first start, or a damaged file. At worst a case is reported twice.

    def is_new(self, case: Case | FailedLogins) -> bool:
        return case.rank > self._seen.get(case.key, [-1])[0]

    def add(self, cases: list, now: int, keep: int) -> None:
        self._seen = {k: v for k, v in self._seen.items() if now - v[1] < keep}
        for c in cases:
            self._seen[c.key] = [c.rank, now]
        if not self._path:
            return
        draft = self._path.with_suffix(f".{os.getpid()}")
        try:
            draft.unlink(missing_ok=True)
            with os.fdopen(os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
                json.dump(self._seen, f)
            os.replace(draft, self._path)
        except OSError:
            self._path = None  # Cannot write here. Reported cases are then remembered until a restart.


class Alerts:
    """Decides which cases open a problem now. Keeps its own list, so that alerts switched on later still cover open cases."""

    def __init__(self, enabled: bool, from_rank: int, every_scan: bool, scan_minutes: int, state: Path | None):
        self._enabled = enabled
        self._from_rank = from_rank
        self._every_scan = every_scan
        self._sent = ReportedCases(state)
        # A repeated alert must arrive before the last one ends, or the problem closes in between.
        self.timeout = max(60, 2 * scan_minutes) if every_scan else 60

    def due(self, cases: list) -> list:
        """Expects the riskiest cases first. A wrong setting or an attack must not open thousands of problems at once."""
        if not self._enabled:
            return []
        risky = [c for c in cases if c.rank >= self._from_rank]
        fresh = [c for c in risky if self._sent.is_new(c)]
        if not self._every_scan:
            return fresh[:MOST_ALERTS]
        keys = {c.key for c in fresh}
        return (fresh + [c for c in risky if c.key not in keys])[:MOST_ALERTS]

    def state_of(self, case: Case, sent: list) -> str:
        if not self._enabled:
            return "off"
        if case.rank < self._from_rank:
            return "below_risk_score"
        if any(c.key == case.key for c in sent):
            return "sent"
        return "waiting" if self._sent.is_new(case) else "already_sent"

    def sent(self, cases: list, now: int, keep: int) -> None:
        self._sent.add(cases, now, keep)


class Monitor:
    def __init__(
        self, client: UsqlClient, places: PlaceIndex, settings: Settings, memory_hours: int, history_days: int, state: Path | None,
        diagnostics: Diagnostics | None = None, travel: bool = True, login_rules: Rules | None = None, login_state: Path | None = None,
    ):  # fmt: skip
        """Each detector works without the other. Without login_rules, failed logins are not read."""
        self._client = client
        self._places = places
        self._settings = settings
        self.memory = memory_hours * HOUR
        self._history_ms = history_days * 24 * HOUR
        self._history: dict[str, tuple[int, History]] = {}  # with the time when it was read
        self._sessions: dict[tuple, Session] = {}
        self._reported = ReportedCases(state)
        self._last_run: int | None = None
        self.unusable = 0
        self._rows = 0
        self._diagnostics = diagnostics or Diagnostics({})
        self._travel = travel
        self.logins = LoginWatch(client, places, login_rules, self.memory, LONGEST_SESSION, OVERLAP) if login_rules else None
        self._reported_logins = ReportedCases(login_state)
        self.failed: list[FailedLogins] = []
        self.new_failed: list[FailedLogins] = []
        self.login_error: UsqlError | None = None  # must not stop the search for trips

    def _read(self, start: int, end: int, ended_since: int) -> Iterator[Session]:
        self.unusable = 0
        for r in self._client.rows(start, end, ended_since=ended_since):
            self._rows += 1
            if s := to_session(r, self._places):
                yield s
            else:
                self.unusable += 1
                self._diagnostics.unusable(why_unusable(r), str(r.get("country")), str(r.get("userId")))

    def _history_of(self, trips: Trips, now: int) -> dict[str, History]:
        """Reads the earlier sessions of users and devices with a trip only. Reading those of everyone took minutes in a busy environment."""
        if not self._history_ms:
            return {}
        until = now - self.memory
        self._history = {k: v for k, v in self._history.items() if now - v[0] < HISTORY_LASTS}
        users, devices = {}, {}
        for _, b, *_ in trips.pairs:
            if (b.user or b.device) not in self._history:
                if b.user:
                    users.setdefault(b.user, set()).add(b.user_id or b.user)
                elif b.device:
                    devices[b.device] = {b.device}
        for column, wanted in (("userId", users), ("internalUserId", devices)):
            wanted = dict(list(wanted.items())[:MOST_HISTORIES])
            found = {k: History() for k in wanted}
            for condition in among(column, sorted(set().union(*wanted.values()))):
                for r in self._client.rows(until - self._history_ms, until, self._client.sessions.only(condition)):
                    self._rows += 1
                    s = to_session(r, self._places)
                    if s and s.last_seen < until and (s.user or s.device) in found:
                        found[s.user or s.device].add(s)
            self._history |= {k: (now, h) for k, h in found.items()}
        return {k: h for k, (_, h) in self._history.items()}

    def run(self, now: int) -> tuple[list[Case], list[Case]]:
        """Reads what is new. Returns all current cases, and those that were not reported before."""
        self._rows = self._client.requests = self._client.splits = 0
        oldest = now - self.memory
        # After an outage this reaches back to the last run that worked.
        since = oldest if self._last_run is None else max(self._last_run - OVERLAP, oldest)
        for s in self._read(since - LONGEST_SESSION, now, since):
            self._sessions[s.id, s.first_seen] = s
        for key in [k for k, s in self._sessions.items() if s.last_seen < oldest]:
            del self._sessions[key]
        self._last_run = now
        self._read_logins(now)
        if not self._travel:
            return [], []

        users = defaultdict(set)
        for s in self._sessions.values():
            if s.ip and s.user:
                users[s.ip].add(s.user)
        trips = find_trips(list(self._sessions.values()), self._settings, self._diagnostics.pair)
        users_by_ip = {ip: len(u) for ip, u in users.items()}
        cases = score_trips(trips, self._history_of(trips, now), users_by_ip, self._settings, self._failures_of(trips, now))
        return cases, [c for c in cases if self._reported.is_new(c)]

    def _read_logins(self, now: int) -> None:
        self.failed, self.new_failed, self.login_error = [], [], None
        if not self.logins:
            return
        self.logins.start()
        try:
            self.logins.read(now)
            self.failed = self.logins.repeated(now)
        except UsqlError as e:
            self.login_error = e
            return
        devices = {f.device for f in self.failed if f.device}
        users = defaultdict(set)
        for s in self._sessions.values():
            if s.user and s.device in devices:
                users[s.device].add(s.user)
        for f in self.failed:
            f.other_users = sorted(users[f.device] - {f.user}) if f.device else []
        self.new_failed = [f for f in self.failed if self._reported_logins.is_new(f)]

    def _failures_of(self, trips: Trips, now: int) -> dict:
        if not trips.pairs or not self.logins or self.login_error:
            return {}
        try:
            return self.logins.by_user({b.user for _, b, *_ in trips.pairs if b.user}, now)
        except UsqlError as e:
            self.login_error = e
            return {}

    def reported_logins(self, found: list[FailedLogins], now: int) -> None:
        self._reported_logins.add(found, now, self.memory)

    def reported(self, cases: list[Case], now: int) -> None:
        self._reported.add(cases, now, self.memory)

    def reads(self, now: int) -> dict:
        return {
            "rows": self._rows, "requests": self._client.requests, "splits": self._client.splits, "reduced_columns": self._client.sessions.reduced,
            "minutes_since_last_good_scan": self._last_run and (now - self._last_run) // MINUTE,
        }  # fmt: skip

    def sessions(self) -> list[Session]:
        return list(self._sessions.values())

    def session_counts(self) -> dict[str, int]:
        s = self._sessions.values()
        users = sum(1 for x in s if x.user)
        return {"with_user": users, "without_user": len(s) - users, "without_known_city": sum(1 for x in s if x.lat is None)}

    def summary(self) -> str:
        n = self.session_counts()
        return (
            f"{len(self._sessions)} sessions in memory, {n['with_user']} with a user, {n['without_known_city']} without "
            f"a known city, {self.unusable} unusable"
        )


def state_path(folder: str, name: str, url: str, config_id: str) -> Path:
    # The 2 stands for the fields that are reported. Raise it when they change, so that open cases are sent again with the new ones.
    return Path(folder) / f"impossible-travel-{name}-2-{hashlib.sha256(f'{url}|{config_id}'.encode()).hexdigest()[:16]}.json"
