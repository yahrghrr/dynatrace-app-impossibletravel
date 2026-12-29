"""Explains each scan for troubleshooting. Meant to leave a customer's environment, so it holds no user IDs, device IDs, session IDs,
IP addresses, environment address or token. Users and devices get a code that changes at every restart."""

import hashlib
import hmac
import json
import os
import platform
import re
import time
import traceback
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version

from .detect import Case, Session
from .logins import FailedLogins, LoginWatch

MARK = "IMPOSSIBLE-TRAVEL-DIAGNOSTICS"  # in front of each line, so that one search finds them all
FORMAT = 1
MOST_EXAMPLES = 20
MOST_TRACED = 100
REPEAT_MS = 60 * 60_000  # unchanged details are written again after an hour


def _version(package: str) -> str:
    try:
        return version(package)
    except PackageNotFoundError:
        return "unknown"


def _time(ms: int | None) -> str | None:
    return None if ms is None else datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def _peak_memory_mb() -> int | None:
    try:
        import resource  # not on Windows
    except ImportError:
        return None
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024


def scrub(text: str, private: list[str]) -> str:
    """Error texts can hold the environment address."""
    for value in sorted((p for p in private if len(p) > 3), key=len, reverse=True):
        text = re.sub(re.escape(value), "<private>", text, flags=re.IGNORECASE)
    text = re.sub(r"https?://\S+", "<address>", text)
    text = re.sub(r"\b\d{1,3}(\.\d{1,3}){3}\b|\b[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){3,7}\b", "<ip>", text)
    return re.sub(r"\bdt0[a-z]\d\d\.\S+", "<token>", text)[:300]


class Diagnostics:
    def __init__(self, settings: dict, trace_user: str | None = None, address: str = "", token: str = ""):
        self._settings = settings
        self._traced = (trace_user or "").strip().lower()
        # The address, its host, and its parts that name the customer, such as the environment ID
        self._private = [token, address, *re.findall(r"//([^/:]+)", address), *re.findall(r"//([^./]+)", address), *re.findall(r"/e/([^/]+)", address)]
        self._salt = os.urandom(16)
        self._scan = 0
        self._last: tuple[str, int] = ("", 0)
        self._begin()

    def _begin(self) -> None:
        self._started = time.monotonic()
        self._unusable: Counter[str] = Counter()
        self._countries: Counter[str] = Counter()
        self._pairs: Counter[str] = Counter()
        self._seen: set[tuple[str, str]] = set()
        self._examples: list[tuple[float, dict]] = []
        self._traced_pairs: list[dict] = []
        self._traced_unusable: Counter[str] = Counter()

    def start(self) -> None:
        self._scan += 1
        self._begin()

    def code(self, kind: str, value: str | None) -> str | None:
        if not value:
            return None
        if kind == "user" and value == self._traced:
            return "traced-user"
        return f"{kind}-{hmac.new(self._salt, value.encode(), hashlib.sha256).hexdigest()[:8]}"

    def _is_traced(self, *sessions: Session) -> bool:
        return bool(self._traced) and any(s.user == self._traced for s in sessions)

    def unusable(self, reason: str, country: str | None, user: str | None) -> None:
        self._unusable[reason] += 1
        if reason == "unknown_country" and country:
            self._countries[country[:60]] += 1
        if self._traced and (user or "").lower() == self._traced:
            self._traced_unusable[reason] += 1

    def pair(self, reason: str, a: Session, b: Session, km: float, gap: float, speed: float | None) -> None:
        """Called for every two sessions that were compared and did not become a trip."""
        ids = (a.id, b.id)
        if ids in self._seen:
            return  # Two sessions of one user on one device are compared twice.
        self._seen.add(ids)
        self._pairs[reason] += 1
        traced = self._is_traced(a, b) and len(self._traced_pairs) < MOST_TRACED
        if not traced and reason == "same_place":
            return
        # The closest to being reported are the most useful examples.
        rank = 1e6 + speed if reason == "slow_enough" and speed is not None else km
        worth_keeping = reason != "same_place" and (len(self._examples) < MOST_EXAMPLES or rank > self._examples[-1][0])
        if not traced and not worth_keeping:
            return
        found = {
            "reason": reason, "user": self.code("user", b.user or a.user), "same_device": bool(a.device and a.device == b.device),
            "from": self._session(a), "to": self._session(b), "km": round(km), "gap_minutes": round(gap, 1),
            "speed_kmh": None if speed is None else round(speed),
        }  # fmt: skip
        if traced:
            self._traced_pairs.append(found)
        if worth_keeping:
            self._examples = sorted([*self._examples, (rank, found)], key=lambda x: -x[0])[:MOST_EXAMPLES]

    @staticmethod
    def _session(s: Session) -> dict:
        place = ", ".join(p for p in (s.city, s.region, s.country) if p)
        return {"place": place[:120], "start": _time(s.first_seen), "end": _time(s.last_seen)}

    def _scan_part(self, now: int, sessions: list[Session], reads: dict, cases: int, excluded: set[str]) -> dict:
        lost = Counter(", ".join(p for p in (s.city, s.region, s.country) if p)[:120] for s in sessions if s.lat is None)
        return {
            "part": "scan", "format": FORMAT, "time": _time(now), "scan": self._scan, "seconds": round(time.monotonic() - self._started, 2),
            "peak_memory_mb": _peak_memory_mb(),
            "versions": {
                "extension": _version("impossible_travel"), "sdk": _version("dt-extensions-sdk"),
                "python": platform.python_version(), "system": platform.system(),
            },
            "settings": self._settings, "reads": reads,
            "unusable_rows": dict(self._unusable), "unknown_countries": dict(self._countries.most_common(MOST_EXAMPLES)),
            "sessions": {
                "in_memory": len(sessions), "with_user": sum(1 for s in sessions if s.user), "with_device": sum(1 for s in sessions if s.device),
                "excluded_user": sum(1 for s in sessions if s.user and s.user in excluded),
                "without_known_city": sum(lost.values()), "newest_end": _time(max((s.last_seen for s in sessions), default=None)),
            },
            "unknown_places": dict(lost.most_common(MOST_EXAMPLES)),
            "pairs_not_a_trip": dict(self._pairs), "trips": cases,
        }  # fmt: skip

    def _traced_part(self, sessions: list[Session], excluded: set[str]) -> list[dict]:
        if not self._traced:
            return []
        mine = sorted((s for s in sessions if s.user == self._traced), key=lambda s: s.first_seen)
        found = [{
            "part": "traced_user", "sessions": len(mine), "excluded_in_settings": self._traced in excluded, "unusable_rows": dict(self._traced_unusable),
            "hint": None if mine else "No finished session with this user ID. It may still be open, older than the memory, or written differently.",
        }]  # fmt: skip
        found += [
            {
                "part": "traced_session", **self._session(s), "city_known": s.lat is not None, "device": self.code("device", s.device),
                "browser": s.browser, "system": s.os,
            }
            for s in mine[-MOST_TRACED:]
        ]  # fmt: skip
        return found + [{"part": "traced_pair", **p} for p in self._traced_pairs]

    def report(
        self, now: int, sessions: list[Session], reads: dict, cases: list[Case], alerts: Callable[[Case], str], new: set[str], excluded: set[str],
        logins: LoginWatch | None = None, failed: list[FailedLogins] = (), login_alerts: Callable[[FailedLogins], str] = lambda f: "off",
    ) -> list[str]:  # fmt: skip
        """One line for the scan. Details follow when they changed, and otherwise once an hour."""
        details = [
            {
                "part": "trip", "trip": self.code("trip", c.key), "user": self.code("user", c.end.user or c.start.user), "rule": c.rule,
                "from": self._session(c.start), "to": self._session(c.end), "km": round(c.distance_km), "gap_minutes": round(c.gap_minutes, 1),
                "risk": c.risk, "confidence": c.confidence, "reasons": c.reasons, "seen": c.occurrences,
            }
            for c in cases[:MOST_EXAMPLES]
        ]  # fmt: skip
        details += self._traced_part(sessions, excluded)
        details += self._logins_part(logins, failed, now) if logins else []
        details += [{"part": "not_a_trip", **found} for _, found in self._examples]
        signature = hashlib.sha256(json.dumps(details, sort_keys=True).encode()).hexdigest()
        scan = self._scan_part(now, sessions, reads, len(cases), excluded)
        scan["new_trips"] = len(new)
        scan["alerts"] = dict(Counter(alerts(c) for c in cases))
        if logins:
            scan["failed_logins"] = {
                "rows": logins.rows, "sessions_looked_up": logins.looked_up, "sessions_waiting": logins.waiting, "remembered": logins.total(now),
                "cases": len(failed), "alerts": dict(Counter(login_alerts(f) for f in failed)),
                "login_pages": [{"page": self._page(p), "error": e, "loads": n} for (p, e), n in logins.pages.most_common(MOST_EXAMPLES // 2)],
            }  # fmt: skip
        self._seen = set()
        if (signature, True) == (self._last[0], now - self._last[1] < REPEAT_MS):
            return self._lines([scan])
        self._last = (signature, now)
        return self._lines([scan, *details])

    @staticmethod
    def _page(page: str) -> str:
        return re.sub(r"[^/]*(\d{4,}|@|%40)[^/]*", "<id>", page)[:120]

    def _logins_part(self, logins: LoginWatch, failed: list[FailedLogins], now: int) -> list[dict]:
        found = [
            {
                "part": "failed_logins", "case": self.code("case", f.key), "user": self.code("user", f.user), "device": self.code("device", f.device),
                "attempts": f.attempts, "limit": f.limit, "by_error": f.by_error, "by_repeat": f.by_repeat, "page": self._page(f.page),
                "first": _time(f.first), "last": _time(f.last), "sessions": len(f.sessions), "last_session": self._session(f.session),
            }
            for f in failed[:MOST_EXAMPLES]
        ]  # fmt: skip
        if self._traced:
            tried = logins.attempts_of(self._traced, now)
            found.append({"part": "traced_failed_logins", "attempts": len(tried), "times": [_time(x.at) for x in tried[-MOST_TRACED:]]})
        return found

    def failure(self, now: int, error: Exception, reads: dict) -> list[str]:
        part = {
            "part": "error", "format": FORMAT, "time": _time(now), "scan": self._scan, "seconds": round(time.monotonic() - self._started, 2),
            "extension": _version("impossible_travel"), "settings": self._settings, "reads": reads, "type": type(error).__name__,
        }  # fmt: skip
        if hasattr(error, "code"):  # our own errors about USQL, whose text is known
            part |= {"code": error.code, "message": scrub(str(error), self._private), "answer": scrub(getattr(error, "answer", ""), self._private)}
        else:
            # The text of any other error could hold a value from a session, so only the place in the code is given.
            part["at"] = [f"{os.path.basename(f.filename)}:{f.lineno} {f.name}" for f in traceback.extract_tb(error.__traceback__)[-8:]]
        return self._lines([part])

    @staticmethod
    def _lines(parts: list[dict]) -> list[str]:
        return [f"{MARK} {json.dumps(p, ensure_ascii=False, separators=(',', ':'))}" for p in parts]
