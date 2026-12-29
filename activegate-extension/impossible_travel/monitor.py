"""Keeps recent sessions in memory and decides which cases are new. Knows nothing about Dynatrace extensions."""

import hashlib
import json
import os
from collections import defaultdict
from pathlib import Path

from .detect import Case, History, Session, Settings, detect
from .diagnostics import Diagnostics
from .places import PlaceIndex
from .usql import MINUTE, UsqlClient, to_session, why_unusable

HOUR = 60 * MINUTE
LONGEST_SESSION = 6 * HOUR
MOST_REPEATS = 100  # alerts sent again in one scan
OVERLAP = 2 * HOUR  # sessions appear only after they close, so each run reads the recent past again


class ReportedCases:
    """Remembers what was reported, also after a restart on the same ActiveGate. Holds no names."""

    def __init__(self, path: Path | None):
        self._path = path
        self._seen: dict[str, list[int]] = {}
        try:
            if path and (not hasattr(os, "getuid") or path.lstat().st_uid == os.getuid()):
                self._seen = {str(k): [int(risk), int(at)] for k, (risk, at) in json.loads(path.read_text("utf-8")).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            pass  # The first start, or a damaged file. At worst a case is reported twice.

    def is_new(self, case: Case) -> bool:
        return case.risk > self._seen.get(case.key, [-1])[0]

    def add(self, cases: list[Case], now: int, keep: int) -> None:
        self._seen = {k: v for k, v in self._seen.items() if now - v[1] < keep}
        for c in cases:
            self._seen[c.key] = [c.risk, now]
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

    def __init__(self, enabled: bool, from_risk: int, every_scan: bool, scan_minutes: int, state: Path | None):
        self._enabled = enabled
        self._from_risk = from_risk
        self._every_scan = every_scan
        self._sent = ReportedCases(state)
        # A repeated alert must arrive before the last one ends, or the problem closes in between.
        self.timeout = max(60, 2 * scan_minutes) if every_scan else 60

    def due(self, cases: list[Case]) -> list[Case]:
        """Expects the riskiest cases first, and limits how many are repeated."""
        if not self._enabled:
            return []
        risky = [c for c in cases if c.risk >= self._from_risk]
        fresh = [c for c in risky if self._sent.is_new(c)]
        if not self._every_scan:
            return fresh
        keys = {c.key for c in fresh}
        return fresh + [c for c in risky if c.key not in keys][: max(0, MOST_REPEATS - len(fresh))]

    def state_of(self, case: Case, sent: list[Case]) -> str:
        if not self._enabled:
            return "off"
        if case.risk < self._from_risk:
            return "below_risk_score"
        return "sent" if any(c.key == case.key for c in sent) else "already_sent"

    def sent(self, cases: list[Case], now: int, keep: int) -> None:
        self._sent.add(cases, now, keep)


class Monitor:
    def __init__(self, client: UsqlClient, places: PlaceIndex, settings: Settings, memory_hours: int, history_days: int, state: Path | None, diagnostics: Diagnostics | None = None):
        self._client = client
        self._places = places
        self._settings = settings
        self.memory = memory_hours * HOUR
        self._history_ms = history_days * 24 * HOUR
        self._history: dict[str, History] = defaultdict(History)
        self._sessions: dict[tuple, Session] = {}
        self._reported = ReportedCases(state)
        self._last_run: int | None = None
        self.unusable = 0
        self._rows = 0
        self._diagnostics = diagnostics or Diagnostics({})

    def _read(self, start: int, end: int) -> list[Session]:
        rows = self._client.rows(start, end)
        self._rows += len(rows)
        sessions = []
        for r in rows:
            if s := to_session(r, self._places):
                sessions.append(s)
            else:
                self._diagnostics.unusable(why_unusable(r), str(r.get("country")), str(r.get("userId")))
        self.unusable = len(rows) - len(sessions)
        return sessions

    def _remember(self, s: Session) -> None:
        if subject := s.user or s.device:
            self._history[subject].add(s)

    def _load_history(self, until: int) -> None:
        # One day at a time, so that a busy environment never holds all raw sessions at once.
        start = until - self._history_ms
        history: dict[str, History] = defaultdict(History)
        self._history = history
        while start < until:
            end = min(start + 24 * HOUR, until)
            for s in self._read(start, end):
                if s.last_seen < until:
                    self._remember(s)
            start = end

    def run(self, now: int) -> tuple[list[Case], list[Case]]:
        """Reads what is new. Returns all current cases, and those that were not reported before."""
        self._rows = self._client.requests = self._client.splits = 0
        oldest = now - self.memory
        if self._last_run is None:
            self._load_history(oldest)
            start = oldest - LONGEST_SESSION
        else:
            # After an outage this reaches back to the last run that worked.
            start = max(self._last_run - OVERLAP, oldest) - LONGEST_SESSION
        for s in self._read(start, now):
            self._sessions[s.id, s.first_seen] = s
        for key in [k for k, s in self._sessions.items() if s.last_seen < oldest]:
            self._remember(self._sessions.pop(key))

        users = defaultdict(set)
        for s in self._sessions.values():
            if s.ip and s.user:
                users[s.ip].add(s.user)
        cases = detect(list(self._sessions.values()), self._history, {ip: len(u) for ip, u in users.items()}, self._settings, self._diagnostics.pair)
        self._last_run = now
        return cases, [c for c in cases if self._reported.is_new(c)]

    def reported(self, cases: list[Case], now: int) -> None:
        self._reported.add(cases, now, self.memory)

    def reads(self, now: int) -> dict:
        return {
            "rows": self._rows, "requests": self._client.requests, "splits": self._client.splits, "reduced_columns": self._client.reduced,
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
