"""Reads finished user sessions with USQL."""

import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

import certifi

from .detect import Session
from .places import PlaceIndex, country_code

ROW_LIMIT = 5000  # the most that USQL returns
MINUTE = 60_000

BASIC = "userSessionId, userId, internalUserId, startTime, endTime, country, region, city"
FULL = BASIC + ", isp, ip, browserFamily, osFamily, rootedOrJailbroken, useraction.application"


class Table:
    """What to read, and whether this environment knows the extra columns."""

    def __init__(self, name: str, basic: str, full: str, where: str):
        self._name, self._basic, self._full, self._where = name, basic, full, where
        self.reduced = False

    def query(self, limit: int) -> str:
        return f"SELECT {self._basic if self.reduced else self._full} FROM {self._name} WHERE {self._where} LIMIT {limit}"

    def reduce(self) -> bool:
        """False when there is nothing left to leave out."""
        if self.reduced or self._basic == self._full:
            return False
        self.reduced = True
        return True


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
    return value if value and value.lower() != "null" else None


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
        user=user.lower() if user else None,  # letter case must not split one user into two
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
        self.sessions = Table("usersession", BASIC, FULL, 'userType = "REAL_USER"')
        self.requests = self.splits = 0
        context = ssl.create_default_context()  # certificates trusted by the host, such as a company's own
        context.load_verify_locations(certifi.where())
        self._open = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=context)).open

    def _request(self, start: int, end: int, table: Table, limit: int) -> dict:
        self.requests += 1
        params = urllib.parse.urlencode({"query": table.query(limit), "startTimestamp": start, "endTimestamp": end})
        request = urllib.request.Request(f"{self._url}?{params}", headers={"Authorization": f"Api-Token {self._token}"})  # noqa: S310
        try:
            with self._open(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            hint = {401: "the token is not valid", 403: "the token needs the scope DTAQLAccess"}.get(e.code, "request refused")
            raise UsqlError(f"USQL answered {e.code}: {hint}", e.code, _read_error(e)) from None
        except (OSError, ValueError) as e:
            raise UsqlError(f"USQL is not reachable: {e}") from None

    def _table(self, start: int, end: int, table: Table, limit: int = ROW_LIMIT) -> dict:
        try:
            return self._request(start, end, table, limit)
        except UsqlError as e:
            # An environment that does not know one of the extra columns refuses the whole query.
            if e.code not in (400, 404) or not table.reduce():
                raise
            return self._request(start, end, table, limit)

    def test(self, now: int) -> None:
        self._table(now - 120 * MINUTE, now, self.sessions, limit=1)

    def rows(self, start: int, end: int, table: Table | None = None) -> list[dict]:
        """All rows in a time window. Splits the window when the answer is cut off or only a sample."""
        table = table or self.sessions
        found = self._table(start, end, table)
        values = found.get("values") or []
        if (len(values) >= ROW_LIMIT or (found.get("extrapolationLevel") or 1) > 1) and end - start > MINUTE:
            self.splits += 1
            middle = (start + end) // 2
            return self.rows(start, middle, table) + self.rows(middle, end, table)
        # A missing column name would shift every value, so the names in the answer decide.
        return [dict(zip(found["columnNames"], v)) for v in values]
