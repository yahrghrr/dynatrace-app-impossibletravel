"""Turns a case into the text, fields and metrics that Dynatrace receives. Knows nothing about the extension SDK."""

import re
from datetime import datetime, timezone

from .detect import Case, Session
from .logins import FailedLogins

BANDS = ("critical", "high", "medium", "low")
KEY = "custom.impossible_travel."
MOST_CASES = 100  # each case adds its own metric series, and those count towards the licence
MOST_LISTED = 5  # sessions or other users of one case of failed logins
LOGIN_KINDS = ("user", "device")
MOST_BYTES = 250  # of a log attribute. Dynatrace cuts off the rest


def clean(value: str | None, length: int = 100) -> str:
    """Names come from the browser. They must not end a metric dimension early or add a link to a problem."""
    return re.sub(r"\s+", " ", re.sub(r'[\x00-\x1f\x7f"\\<>\[\]`]', " ", value or "")).strip()[:length].strip()


def _cut(value: str) -> str:
    return value.encode()[:MOST_BYTES].decode(errors="ignore")


def _name(user: str | None, show: bool) -> str:
    user = clean(user)
    if not user:
        return "unidentified"
    return user if show else f"{user[0]}***"


def user_name(c: Case, show: bool) -> str:
    return _name(c.end.user or c.start.user, show)


def place(s: Session) -> str:
    return ", ".join(p for p in (clean(s.city), clean(s.country_name) or s.country) if p) or "unknown"


def _when(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def _client(s: Session) -> str:
    return " on ".join(p for p in (clean(s.browser), clean(s.os)) if p) or "unknown"


def _gap(c: Case) -> str:
    return "at the same time" if c.min_speed_kmh is None and c.gap_minutes == 0 else f"in {c.gap_minutes:.0f} min"


def title(c: Case, show_user: bool) -> str:
    return f"Impossible travel: {user_name(c, show_user)}, {clean(c.start.city)} to {clean(c.end.city)}, {c.distance_km:.0f} km {_gap(c)}"


def _speed(c: Case) -> str:
    return "too close together to calculate" if c.min_speed_kmh is None else f"at least {c.min_speed_kmh:.0f} km/h"


def _network(s: Session) -> str:
    return ", ".join(p for p in (clean(s.isp), clean(s.ip)) if p) or "unknown"


def description(c: Case, show_user: bool) -> str:
    def side(name: str, s: Session) -> str:
        return f"- {name}: {place(s)}, {_when(s.first_seen)} to {_when(s.last_seen)}, {_client(s)}, network {_network(s)}"

    what = "One device appeared in two places" if c.rule == "device" else "One account was used in two places"
    return "\n".join([
        f"{what}: {c.distance_km:.0f} km apart, {_gap(c)}.",
        "",
        f"- User: {user_name(c, show_user)}",
        f"- Application: {clean(c.end.application)}",
        side("From", c.start),
        side("To", c.end),
        f"- Speed needed: {_speed(c)}",
        f"- Risk: {c.risk} of 100 ({c.band}), confidence {c.confidence}%",
        f"- Reasons: {c.reasons}",
        f"- Times seen: {c.occurrences}",
        f"- Case: {c.key}",
    ])  # fmt: skip


def fields(c: Case, show_user: bool) -> dict[str, str]:
    found = {
        "travel.case_id": c.key, "travel.risk": str(c.risk), "travel.band": c.band, "travel.confidence": str(c.confidence),
        "travel.rule": c.rule, "travel.user": user_name(c, show_user), "travel.application": clean(c.end.application),
        "travel.distance_km": f"{c.distance_km:.0f}", "travel.gap_minutes": f"{c.gap_minutes:.0f}",
        "travel.min_speed_kmh": "" if c.min_speed_kmh is None else f"{c.min_speed_kmh:.0f}",
        "travel.occurrences": str(c.occurrences), "travel.reasons": c.reasons,
    }  # fmt: skip
    for side, s in (("from", c.start), ("to", c.end)):
        found |= {
            f"travel.{side}": place(s), f"travel.{side}.city": clean(s.city), f"travel.{side}.region": clean(s.region),
            f"travel.{side}.country": s.country, f"travel.{side}.latitude": f"{s.lat:.4f}", f"travel.{side}.longitude": f"{s.lon:.4f}",
            f"travel.{side}.start": _when(s.first_seen), f"travel.{side}.end": _when(s.last_seen), f"travel.{side}.session": clean(s.id),
            f"travel.{side}.browser": clean(s.browser), f"travel.{side}.os": clean(s.os),
            f"travel.{side}.provider": clean(s.isp), f"travel.{side}.ip": clean(s.ip),
        }  # fmt: skip
    return {k: _cut(v) for k, v in found.items() if v}


def gauges(cases: list[Case] | None, sessions: dict[str, int], show_user: bool) -> list[tuple[str, float, dict[str, str]]]:
    """Current values: cases by band, details of the riskiest cases, and how much of the session data is usable. None: trips are not looked for."""
    found = [] if cases is None else [(KEY + "cases", sum(c.band == band for c in cases), {"band": band}) for band in BANDS]
    found += [(KEY + "sessions", count, {"state": state}) for state, count in sessions.items()]
    for c in (cases or [])[:MOST_CASES]:
        dimensions = {
            "case": c.key, "user": user_name(c, show_user), "from": place(c.start), "to": place(c.end),
            "to_country": clean(c.end.country_name) or c.end.country, "application": clean(c.end.application) or "unknown", "rule": c.rule,
        }  # fmt: skip
        found += [
            (KEY + "case.risk", c.risk, dimensions),
            (KEY + "case.distance_km", round(c.distance_km), dimensions),
            (KEY + "case.gap_minutes", round(c.gap_minutes, 1), dimensions),
        ]
    return found


def _who(f: FailedLogins, show_user: bool) -> str:
    # The anonymous ID names no person, so it is shown whatever the setting for user IDs says.
    return _name(f.user, show_user) if f.user else f"anonymous ID {clean(f.device) or 'unknown'}"


def login_title(f: FailedLogins, show_user: bool) -> str:
    return f"Repeated failed logins: {_who(f, show_user)}, {f.attempts} attempts"


def _how(f: FailedLogins) -> str:
    ways = ((f.by_error, "with an error in the address"), (f.by_repeat, "where the login page came back"))
    return ", ".join(f"{n} {way}" for n, way in ways if n)


def _others(f: FailedLogins, show_user: bool) -> str:
    return ", ".join(_name(u, show_user) for u in f.other_users[:MOST_LISTED])


def login_description(f: FailedLogins, show_user: bool) -> str:
    s = f.session
    who = "One user" if f.user else "Someone who did not sign in"
    lines = [
        f"{who} failed to log in {f.attempts} times. The limit is {f.limit}.",
        "",
        f"- User: {_name(f.user, show_user) if f.user else 'nobody signed in during these sessions'}",
        f"- Anonymous ID: {clean(f.device) or 'unknown'}",
    ]
    if f.other_users:
        lines.append(f"- Users who signed in on this device in other sessions: {_others(f, show_user)}")
    lines += [
        f"- Application: {clean(f.application)}",
        f"- Login page: {clean(f.page)}",
        f"- First and last attempt: {_when(f.first)} to {_when(f.last)}",
        f"- Location: {place(s)}",
        f"- Browser and system: {_client(s)}",
        f"- Network: {_network(s)}",
        f"- Recognised by: {_how(f)}",
        f"- Sessions: {len(f.sessions)}",
    ]
    lines += [
        f"  - {clean(x.id)}: {n} attempts, {place(x)}, {_when(x.first_seen)} to {_when(x.last_seen)}, {_client(x)}, network {_network(x)}"
        for x, n in f.sessions[:MOST_LISTED]
    ]
    return "\n".join([*lines, f"- Case: {f.key}"])


def login_fields(f: FailedLogins, show_user: bool) -> dict[str, str]:
    s = f.session
    found = {
        "login.case_id": f.key, "login.attempts": str(f.attempts), "login.limit": str(f.limit), "login.kind": f.kind,
        "login.user": _name(f.user, show_user), "login.anonymous_id": clean(f.device), "login.other_users": _others(f, show_user),
        "login.application": clean(f.application), "login.page": clean(f.page), "login.first": _when(f.first), "login.last": _when(f.last),
        "login.recognised_by": _how(f), "login.sessions": str(len(f.sessions)),
        "login.place": place(s), "login.city": clean(s.city), "login.region": clean(s.region), "login.country": s.country,
        "login.latitude": "" if s.lat is None else f"{s.lat:.4f}", "login.longitude": "" if s.lon is None else f"{s.lon:.4f}",
        "login.session": clean(s.id), "login.session.start": _when(s.first_seen), "login.session.end": _when(s.last_seen),
        "login.browser": clean(s.browser), "login.os": clean(s.os), "login.provider": clean(s.isp), "login.ip": clean(s.ip),
    }  # fmt: skip
    return {k: _cut(v) for k, v in found.items() if v}


def login_gauges(found: list[FailedLogins], attempts: int, show_user: bool) -> list[tuple[str, float, dict[str, str]]]:
    """Current values: who is over the limit, all failed logins, and details of those with the most attempts."""
    values = [(KEY + "failed_logins.cases", sum(f.kind == kind for f in found), {"kind": kind}) for kind in LOGIN_KINDS]
    values.append((KEY + "failed_logins.attempts", attempts, {}))
    for f in found[:MOST_CASES]:
        values.append((KEY + "failed_logins.case.attempts", f.attempts, {
            "case": f.key, "user": _name(f.user, show_user), "anonymous_id": clean(f.device) or "unknown", "place": place(f.session),
            "country": clean(f.session.country_name) or f.session.country or "unknown", "client": _client(f.session),
            "network": _network(f.session), "application": clean(f.application) or "unknown", "kind": f.kind,
        }))  # fmt: skip
    return values
