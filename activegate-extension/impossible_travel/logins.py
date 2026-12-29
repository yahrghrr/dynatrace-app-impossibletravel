"""Finds repeated failed logins in RUM page loads. Needs no impossible trip, and knows nothing about Dynatrace extensions.

RUM has no event for a failed login, so the login page is watched, as in the app. A page load counts as a failed login when
its address carries an error, or when the login page came back after itself.
"""

import hashlib
import math
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from .detect import Session
from .places import PlaceIndex
from .usql import MINUTE, Table, UsqlClient, _text, _time, among, to_session

PAGE_WORDS = ("login", "logon", "/log-in", "/signin", "/sign-in", "/sign_in")
ERROR_WORDS = ("fail", "error", "invalid", "denied", "incorrect")
# LIKE looks at letter case, so ? stands for the letters that sites write in either. page_of() then checks the words above.
PAGE_PATTERNS = ("*?og?n*", "*?og-?n*", "*?ign?n*", "*?ign-?n*", "*?ign_?n*")
MOST_PATTERNS = 10  # USQL refuses 11 or more LIKE conditions with a leading wildcard

LONGEST_PAGE = 200  # characters
ONE_LOAD_MS = 1000  # the same page twice within a second is one load
LOOKUP = 50  # sessions in one query
MOST_LOOKUPS = 500  # sessions in one scan. The others follow in the next one

_LOAD = "startTime, type, targetUrl, application, usersession.userSessionId"
_SESSION = ", ".join(f"usersession.{c}" for c in ("userId", "internalUserId", "startTime", "endTime", "country", "region", "city"))
_MORE = ", ".join(f"usersession.{c}" for c in ("isp", "ip", "browserFamily", "osFamily"))


def keywords(text: str | None) -> tuple[str, ...]:
    """The words of a setting, separated by commas."""
    return tuple(dict.fromkeys(w for w in (p.strip() for p in (text or "").split(",")) if w))


def like(word: str) -> str:
    """A LIKE pattern for a word that may stand anywhere. Its own wildcards and quotes must not change the query."""
    return "%" + re.sub(r"([\\%*?])", r"\\\1", re.sub(r'["\x00-\x1f]', "", word)) + "%"


@dataclass
class Rules:
    limit: int = 5
    page_words: tuple[str, ...] = ()  # entered by an admin, instead of PAGE_WORDS
    error_words: tuple[str, ...] = ()  # entered by an admin. Then nothing else counts as a failed login
    excluded_users: frozenset[str] = frozenset()

    def patterns(self) -> list[str]:
        return [*([like(w) for w in self.page_words] or PAGE_PATTERNS), *(like(w) for w in self.error_words)]

    def is_page(self, url: str) -> bool:
        if self.page_words:
            return _has(url, self.page_words)
        return _has(urlsplit(url).path, PAGE_WORDS)

    def is_error(self, url: str) -> bool:
        if self.error_words:
            return _has(url, self.error_words)
        return _has(urlsplit(url).query, ERROR_WORDS)


def _has(text: str, words: tuple[str, ...]) -> bool:
    return any(w.lower() in text.lower() for w in words)


def page_of(url: str) -> str:
    """The address without its query, which can hold personal data."""
    try:
        return urlsplit(url).path[:LONGEST_PAGE] or "/"
    except ValueError:
        return "/"


@dataclass(frozen=True, slots=True)
class Load:
    at: int
    page: str
    application: str
    failed: bool


@dataclass
class Visit:
    """One session that opened the login page."""

    session: Session
    loads: list[Load]
    repeats: list[Load] | None = None  # loads right after the same page. None until the other pages of the session were read

    def candidates(self) -> list[Load]:
        """Loads without an error after an earlier load of the same page. Another page may have been open in between."""
        return [b for a, b in zip(self.loads, self.loads[1:]) if not b.failed and (a.page, a.application) == (b.page, b.application)]

    def marked(self) -> list[Load]:
        return [x for x in self.loads if x.failed]

    def unclear(self) -> bool:
        # A site that marks its errors needs no guess from repeats. Leaving the page open again would count as one.
        return self.repeats is None and len(self.candidates()) > len(self.marked())

    def failures(self) -> list[Load]:
        marked = self.marked()
        repeats = self.repeats or []
        return marked if len(marked) >= len(repeats) else sorted(marked + repeats, key=lambda x: x.at)


@dataclass
class FailedLogins:
    """Repeated failed logins of one user, or of one device where nobody signed in."""

    key: str
    kind: str  # user or device
    user: str | None
    device: str | None  # the anonymous ID that Dynatrace gives a browser or app
    attempts: int
    limit: int
    first: int
    last: int
    application: str
    page: str
    by_error: int
    by_repeat: int
    session: Session  # of the last attempt
    sessions: list[tuple[Session, int]]  # the last one first, with its number of attempts
    other_users: list[str] = field(default_factory=list)  # signed in on the same device in other sessions

    @property
    def rank(self) -> int:
        """Rises when the attempts double, so that a long attack does not open an alert for each attempt."""
        return int(math.log2(self.attempts / self.limit))


class LoginWatch:
    def __init__(self, client: UsqlClient, places: PlaceIndex, rules: Rules, memory: int, longest_session: int, overlap: int):
        self._client = client
        self._places = places
        self.rules = rules
        self._memory = memory
        self._longest_session = longest_session
        self._overlap = overlap
        self._visits: dict[tuple, Visit] = {}
        self._last_run: int | None = None
        patterns = rules.patterns()
        self._tables = [
            Table("useraction", f"{_LOAD}, {_SESSION}", f"{_LOAD}, {_SESSION}, {_MORE}",
                  'usersession.userType = "REAL_USER" AND (' + " OR ".join(f'targetUrl LIKE "{p}"' for p in patterns[i : i + MOST_PATTERNS]) + ")",
                  "usersession.endTime")
            for i in range(0, len(patterns), MOST_PATTERNS)
        ]  # fmt: skip
        self.start()

    def start(self) -> None:
        self.rows = self.looked_up = self.waiting = 0
        self.pages: Counter[tuple[str, bool]] = Counter()

    def _load(self, r: dict) -> Load | None:
        at, url = _time(r.get("startTime")), _text(r.get("targetUrl"))
        if at is None or not url or (_text(r.get("type")) or "").lower() != "load":
            return None
        try:
            error = self.rules.is_error(url)
            if not self.rules.is_page(url) and not (error and self.rules.error_words):
                error = None  # another page
        except ValueError:
            return None  # not an address
        # A page that is not a login page only separates two login pages, so its address is not kept.
        page = "" if error is None else sys.intern(page_of(url))
        return Load(at, page, _text(r.get("application")) or "Unnamed application", bool(error))

    @staticmethod
    def _once(found: list[Load]) -> list[Load]:
        once: list[Load] = []
        for x in sorted(found, key=lambda x: (x.at, not x.failed)):
            if once and x.at - once[-1].at < ONE_LOAD_MS and (x.page, x.application) == (once[-1].page, once[-1].application):
                if x.failed and not once[-1].failed:
                    once[-1] = x
                continue
            once.append(x)
        return once

    def read(self, now: int) -> None:
        """Reads the login page loads of sessions that have closed since the last run that worked."""
        oldest = now - self._memory
        since = oldest if self._last_run is None else max(self._last_run - self._overlap, oldest)
        by_session: dict[tuple, list[Load]] = defaultdict(list)
        details: dict[tuple, Session] = {}
        for table in self._tables:
            for r in self._client.rows(since - self._longest_session, now, table, since):
                self.rows += 1
                key = _text(r.get("usersession.userSessionId")), _time(r.get("usersession.startTime"))
                load = self._load(r)
                if None in key or not load or not load.page:
                    continue
                by_session[key].append(load)
                # Most sessions open the login page once. Their details are never needed.
                if key not in details and (load.failed or len(by_session[key]) > 1):
                    details[key] = self._session(r)
        for key, found in by_session.items():
            loads = self._once(found)
            for x in loads:
                self.pages[x.page, x.failed] += 1
            if key not in details:
                continue
            visit = Visit(details[key], loads)
            if not visit.marked() and not visit.candidates():
                continue  # ordinary visits to the login page
            known = self._visits.get(key)
            if known and known.loads == loads:
                known.session = visit.session
            else:
                self._visits[key] = visit
        for key in [k for k, v in self._visits.items() if v.loads[-1].at < oldest]:
            del self._visits[key]
        self._last_run = now

    def _session(self, row: dict) -> Session:
        plain = {k.removeprefix("usersession."): v for k, v in row.items() if k.startswith("usersession.")}
        return to_session(plain | {"useraction.application": row.get("application")}, self._places, needs_country=False)

    def _look_up(self, visits: list[Visit], now: int) -> None:
        """Reads every page of these sessions, because another page between two login pages means that the login had worked."""
        visits = [v for v in visits if v.unclear()]
        room = max(0, MOST_LOOKUPS - self.looked_up)
        self.waiting += len(visits[room:])
        for i in range(0, len(visits[:room]), LOOKUP):
            batch = visits[:room][i : i + LOOKUP]
            start = min(v.session.first_seen for v in batch) - MINUTE
            found = defaultdict(list)
            for condition in among("usersession.userSessionId", sorted({v.session.id for v in batch})):
                for r in self._client.rows(start, now, Table("useraction", _LOAD, _LOAD, condition)):
                    if load := self._load(r):
                        found[_text(r.get("usersession.userSessionId"))].append(load)
            for v in batch:
                every = self._once(found[v.session.id])
                times = {b.at for a, b in zip(every, every[1:]) if b.page and (a.page, a.application) == (b.page, b.application)}
                v.repeats = [x for x in v.candidates() if x.at in times]
            self.looked_up += len(batch)

    def _subject(self, s: Session) -> tuple[str, str]:
        return ("user", s.user) if s.user else ("device", s.device or s.id)

    def _recent(self, v: Visit, now: int) -> list[Load]:
        return [x for x in v.failures() if x.at >= now - self._memory]

    def total(self, now: int) -> int:
        return sum(len(self._recent(v, now)) for v in self._visits.values())

    def attempts_of(self, user: str, now: int) -> list[Load]:
        return sorted((x for v in self._visits.values() if v.session.user == user for x in self._recent(v, now)), key=lambda x: x.at)

    def repeated(self, now: int) -> list[FailedLogins]:
        """The most attempts first."""
        groups: dict[tuple[str, str], list[Visit]] = defaultdict(list)
        for v in self._visits.values():
            if not (v.session.user and v.session.user in self.rules.excluded_users):
                groups[self._subject(v.session)].append(v)
        if not self.rules.error_words:
            # Only where the answer can change the result
            may = [g for g in groups.values() if sum(len(v.marked()) + len(v.candidates()) for v in g) >= self.rules.limit]
            self._look_up([v for g in may for v in g], now)
        found = []
        for (kind, subject), visits in groups.items():
            tried = [(v.session, x) for v in visits for x in self._recent(v, now)]
            if len(tried) < self.rules.limit:
                continue
            tried.sort(key=lambda t: t[1].at)
            session, last = tried[-1]
            each: dict[str, list] = {}
            for s, _ in reversed(tried):
                each.setdefault(s.id, [s, 0])[1] += 1
            marked = sum(x.failed for _, x in tried)
            found.append(FailedLogins(
                key=hashlib.sha256(f"failed-logins\n{kind}\n{subject}".encode()).hexdigest()[:12], kind=kind, user=session.user, device=session.device,
                attempts=len(tried), limit=self.rules.limit, first=tried[0][1].at, last=last.at, application=last.application, page=last.page,
                by_error=marked, by_repeat=len(tried) - marked, session=session, sessions=[(s, n) for s, n in each.values()],
            ))  # fmt: skip
        return sorted(found, key=lambda f: (-f.attempts, -f.last))

    def by_user(self, users: set[str], now: int) -> dict[str, list[tuple[int, str]]]:
        """Times and sessions of the failed logins of these users, as evidence for a trip."""
        mine = [v for v in self._visits.values() if v.session.user in users]
        if not self.rules.error_words:
            self._look_up(mine, now)
        found = defaultdict(list)
        for v in mine:
            found[v.session.user] += [(x.at, v.session.id) for x in v.failures()]
        return {u: t for u, t in found.items() if t}
