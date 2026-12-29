"""Reads finished user sessions with USQL."""

import json
import math
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import certifi

from .detect import Session
from .places import PlaceIndex, country_code

ROW_LIMIT = 5000  # the most that USQL returns
MINUTE = 60_000
PARALLEL = 6  # requests at the same time
RETRY_SECONDS = (2, 5, 10)
FILL = 0.7  # of an answer, when a window is read in parts. Leaves room for busier hours
MOST_PARTS = 500
MOST_CHARACTERS = 4000  # of values in one query, because it is sent as an address
CLOCK_MINUTES = 10  # difference between the clocks of Dynatrace and the ActiveGate

BASIC = "userSessionId, userId, internalUserId, startTime, endTime, country, region, city"
FULL = BASIC + ", isp, ip, browserFamily, osFamily, rootedOrJailbroken, useraction.application"


class Table:
    """What to read, and how much of the query this environment understands."""

    def __init__(self, name: str, basic: str, full: str, where: str, end_column: str | None = None):
        """With end_column, a query can leave out sessions that ended before a time."""
        self._name, self._where, self._end_column = name, where, end_column
        # From the best query to the simplest. An environment that does not know a part refuses the whole query.
        self._levels = [(full, True), (full, False), (basic, False)] if end_column else [(full, False), (basic, False)]
        self._levels = list(dict.fromkeys(self._levels))
        self.level = 0

    def only(self, condition: str) -> "Table":
        """The same table with one more condition."""
        table = Table(self._name, self._levels[-1][0], self._levels[0][0], f"{self._where} AND {condition}")
        # What this environment refused before need not be tried again.
        table.level = min(len(table._levels) - 1, int(self._levels[self.level][0] != self._levels[0][0]))
        return table

    @property
    def reduced(self) -> bool:
        return self.level > 0

    def query(self, limit: int | None, ended_within: int | None = None) -> str:
        """Without a limit, counts the rows. ended_within is in minutes before now."""
        columns, by_end = self._levels[self.level]
        where = self._where
        if by_end and ended_within is not None:
            where += f' AND {self._end_column} >= $NOW - DURATION("{ended_within}m")'
        return f"SELECT COUNT(*) FROM {self._name} WHERE {where}" if limit is None else f"SELECT {columns} FROM {self._name} WHERE {where} LIMIT {limit}"

    def reduce(self, level: int) -> bool:
        """After a refused query of this level. False when there is nothing left to leave out."""
        if self.level == level and level + 1 < len(self._levels):
            self.level += 1
        return self.level > level


class UsqlError(Exception):
    def __init__(self, message: str, code: int = 0, answer: str = ""):
        super().__init__(message)
        self.code = code
        self.answer = answer  # what Dynatrace wrote, for diagnostics only


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would send the token to another address."""

    def redirect_request(self, *_):
        return None


def _text(value) -> str | None:
    if isinstance(value, list):
        value = next((v for v in value if v), None)
    value = str(value).strip() if value is not None else ""
    # Places, browsers and networks repeat in thousands of sessions, and need to be in memory once.
    return sys.intern(value) if value and value.lower() != "null" else None


def _time(value) -> int | None:
    if isinstance(value, (int, float)):
        return int(value)
    if not (value := _text(value)):
        return None
    if value.isdigit():
        return int(value)
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return int((at if at.tzinfo else at.replace(tzinfo=timezone.utc)).timestamp() * 1000)


def among(column: str, values: Iterable[str]) -> Iterator[str]:
    """Conditions that together ask for all of these values. Leaves out a value that could end the text early and change the query."""
    batch, size = [], 0
    for v in values:
        if re.search(r'["\\\x00-\x1f]', v):
            continue
        length = len(urllib.parse.quote(v)) + 8
        if batch and size + length > MOST_CHARACTERS:
            yield f"{column} IN ({', '.join(batch)})"
            batch, size = [], 0
        batch.append(f'"{v}"')
        size += length
    if batch:
        yield f"{column} IN ({', '.join(batch)})"


def why_unusable(row: dict) -> str:
    if not _text(row.get("userSessionId")):
        return "no_session_id"
    if _time(row.get("startTime")) is None:
        return "no_start_time"
    return "unknown_country" if _text(row.get("country")) else "no_country"


def to_session(row: dict, places: PlaceIndex, needs_country: bool = True) -> Session | None:
    session_id, start, end = _text(row.get("userSessionId")), _time(row.get("startTime")), _time(row.get("endTime"))
    country = country_code(_text(row.get("country")))
    if not session_id or start is None or (needs_country and not country):
        return None
    region, city = _text(row.get("region")), _text(row.get("city"))
    point = places.find(country, region, city) if country else None
    user = _text(row.get("userId"))
    return Session(
        id=session_id, first_seen=start, last_seen=max(start, end or start),
        user=sys.intern(user.lower()) if user else None,  # letter case must not split one user into two
        user_id=user,
        device=_text(row.get("internalUserId")), application=_text(row.get("useraction.application")) or "Unnamed application",
        country=country or "", region=region, city=city, lat=point and point[0], lon=point and point[1],
        browser=_text(row.get("browserFamily")), os=_text(row.get("osFamily")), isp=_text(row.get("isp")), ip=_text(row.get("ip")),
        tampered=str(row.get("rootedOrJailbroken")).lower() == "true", country_name=_text(row.get("country")),
    )  # fmt: skip


def _read_error(e: urllib.error.HTTPError) -> str:
    try:
        return e.read(2000).decode(errors="replace")
    except OSError:
        return ""


class UsqlClient:
    def __init__(self, url: str, token: str):
        url = url.strip().rstrip("/")
        local = re.match(r"http://(127\.0\.0\.1|localhost)(:|/|$)", url)
        if not url.startswith("https://") and not local:
            raise UsqlError("The environment address must start with https://")
        # The Dynatrace app address does not serve this API.
        url = re.sub(r"^(https://[^./]+)\.apps\.dynatrace\.com.*", r"\1.live.dynatrace.com", url)
        self._url = url + "/api/v1/userSessionQueryLanguage/table"
        self._token = token.strip()
        self.sessions = Table("usersession", BASIC, FULL, 'userType = "REAL_USER"', "endTime")
        self.requests = self.splits = 0
        context = ssl.create_default_context()  # certificates trusted by the host, such as a company's own
        context.load_verify_locations(certifi.where())
        self._open = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=context)).open

    def _request(self, start: int, end: int, query: str) -> dict:
        self.requests += 1
        params = urllib.parse.urlencode({"query": query, "startTimestamp": start, "endTimestamp": end})
        request = urllib.request.Request(f"{self._url}?{params}", headers={"Authorization": f"Api-Token {self._token}"})  # noqa: S310
        try:
            with self._open(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            hint = {401: "the token is not valid", 403: "the token needs the scope DTAQLAccess", 429: "too many requests"}.get(e.code, "request refused")
            raise UsqlError(f"USQL answered {e.code}: {hint}", e.code, _read_error(e)) from None
        except (OSError, ValueError) as e:
            raise UsqlError(f"USQL is not reachable: {e}") from None

    def _patient(self, start: int, end: int, query: str) -> dict:
        """Waits and tries again when Dynatrace says that it is too busy."""
        for wait in RETRY_SECONDS:
            try:
                return self._request(start, end, query)
            except UsqlError as e:
                if e.code != 429:
                    raise
            time.sleep(wait)
        return self._request(start, end, query)

    def _table(self, start: int, end: int, table: Table, limit: int | None = ROW_LIMIT, ended_within: int | None = None) -> dict:
        while True:
            level = table.level
            try:
                return self._patient(start, end, table.query(limit, ended_within))
            except UsqlError as e:
                if e.code not in (400, 404) or not table.reduce(level):
                    raise

    def test(self, now: int) -> None:
        self._table(now - 120 * MINUTE, now, self.sessions, limit=1)

    def _parts(self, start: int, end: int, table: Table, ended_within: int | None) -> int:
        """In how many parts to read a window that holds too many rows for one answer."""
        try:
            count = int(self._table(start, end, table, None, ended_within)["values"][0][0])
        except (UsqlError, KeyError, IndexError, TypeError, ValueError):
            count = 0
        return min(max(2, math.ceil(count / (ROW_LIMIT * FILL))), MOST_PARTS, max(2, (end - start) // MINUTE))

    def rows(self, start: int, end: int, table: Table | None = None, ended_since: int | None = None) -> Iterator[dict]:
        """All rows in a time window, in no fixed order. Reads the window in parts when one answer cannot hold it.

        With ended_since, sessions that ended before that time may be left out."""
        table = table or self.sessions
        within = None if ended_since is None else (end - ended_since) // MINUTE + CLOCK_MINUTES
        windows, counted = [(start, end)], False
        with ThreadPoolExecutor(PARALLEL) as pool:
            while windows:
                too_full = []
                # A few at a time, so that a busy environment never has all its rows in memory at once.
                for i in range(0, len(windows), PARALLEL):
                    batch = windows[i : i + PARALLEL]
                    for (a, b), found in zip(batch, pool.map(lambda w: self._table(*w, table, ended_within=within), batch)):
                        values = found.get("values") or []
                        if (len(values) >= ROW_LIMIT or (found.get("extrapolationLevel") or 1) > 1) and b - a > MINUTE:
                            too_full.append((a, b))
                            continue
                        # A missing column name would shift every value, so the names in the answer decide.
                        for v in values:
                            yield dict(zip(found["columnNames"], v))
                windows = []
                for a, b in too_full:
                    self.splits += 1
                    # Counting takes a request of its own, so only the first split does it.
                    parts = 2 if counted else self._parts(a, b, table, within)
                    edges = [a + (b - a) * n // parts for n in range(parts + 1)]
                    windows += zip(edges, edges[1:])
                counted = True
