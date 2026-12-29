"""The travel rules and scores. Same behaviour as ui/app/model/detect.ts and scoring.ts, for user sessions only.

Login logs are not read, so the evidence from transactions is missing here. A RUM Classic session has one location, so the
session rule cannot apply. tests/parity.json holds results of the app that these rules must match.
"""

import hashlib
import math
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field, replace

from .geo import haversine_km

RADIUS_KM = 50  # of a point that comes from a city name
CITY_QUALITY = 0.8
MINUTE = 60_000
HOUR = 60 * MINUTE

# In the order in which they are listed
EVIDENCE = {
    "unfamiliarClient": (10, "Unfamiliar client"),
    "newCountry": (10, "Country new for this user or device"),
    "newIsp": (5, "Network provider new to them"),
    "failedLogins": (5, "Failed logins just before"),
    "tamperedClient": (5, "Rooted device or automated browser"),
    "clientChanged": (20, "Browser or system changed on one device"),
    "sameDevice": (-30, "Same device, nothing changed"),
    "knownEgress": (-30, "Known VPN or proxy exit"),
    "sharedEgress": (-15, "Exit shared by many users"),
    "habitualPair": (-15, "User often alternates between these places"),
}


@dataclass
class Settings:
    max_speed_kmh: float = 900
    min_distance_km: float = 300
    overlap_minutes: float = 5
    shared_exit_users: int = 20
    known_exits: list[str] = field(default_factory=list)
    excluded_users: list[str] = field(default_factory=list)


@dataclass(slots=True)
class Session:
    id: str
    user: str | None
    device: str | None
    application: str
    first_seen: int  # epoch milliseconds
    last_seen: int
    country: str
    region: str | None = None
    city: str | None = None
    lat: float | None = None
    lon: float | None = None
    browser: str | None = None
    os: str | None = None
    isp: str | None = None
    ip: str | None = None
    tampered: bool = False
    country_name: str | None = None  # as RUM shows it, for people
    user_id: str | None = None  # as RUM shows it, for queries

    @property
    def place(self) -> str:
        return "|".join((self.country, self.region or "", self.city or "")).lower()


@dataclass
class History:
    """What was seen for a user, or for a device without a user, before the sessions that are compared."""

    countries: set[str] = field(default_factory=set)
    isps: set[str] = field(default_factory=set)
    devices: set[str] = field(default_factory=set)
    days: dict[str, set[int]] = field(default_factory=lambda: defaultdict(set))

    def add(self, s: Session) -> None:
        self.countries.add(s.country)
        if s.isp:
            self.isps.add(s.isp)
        if s.device:
            self.devices.add(s.device)
        self.days[s.place].add(s.first_seen // (24 * 60 * MINUTE))


@dataclass
class Case:
    key: str  # the same for every trip of this user or device between these two places
    rule: str
    start: Session
    end: Session
    distance_km: float
    gap_minutes: float
    min_speed_kmh: float | None  # None when the sessions overlap
    risk: int
    confidence: int
    evidence: list[str]
    occurrences: int = 1

    @property
    def band(self) -> str:
        return "critical" if self.risk >= 80 else "high" if self.risk >= 60 else "medium" if self.risk >= 40 else "low"

    @property
    def reasons(self) -> str:
        speed = self.risk_from_speed
        return ", ".join([f"Travel speed {speed:+d}"] + [f"{EVIDENCE[e][1]} {EVIDENCE[e][0]:+d}" for e in self.evidence])

    @property
    def rank(self) -> int:
        """A higher one than before is reported again."""
        return self.risk

    risk_from_speed: int = 0


def _round(value: float) -> int:
    return math.floor(value + 0.5)  # as JavaScript does


def speed_points(ratio: float) -> int:
    return _round(40 + 20 * min(1, math.log2(ratio) / 3))


def _evidence(rule: str, a: Session, b: Session, past: History | None, users_by_ip: dict[str, int], first_use: dict, s: Settings, failures: dict):
    found = set()
    if rule == "account" and past and past.devices:
        # A device is unfamiliar only if there is earlier knowledge to compare with.
        for x in (a, b):
            if x.device and x.device not in past.devices and not first_use.get((x.user, x.device), math.inf) < x.first_seen:
                found.add("unfamiliarClient")
    if past and past.countries and any(x.country not in past.countries for x in (a, b)):
        found.add("newCountry")
    if past and past.isps and any(x.isp and x.isp not in past.isps for x in (a, b)):
        found.add("newIsp")
    # RUM adds the user to the whole session, so attempts early in the second session are also before that login.
    if any(b.first_seen - HOUR <= at <= b.first_seen or session == b.id for at, session in failures.get(b.user, ())):
        found.add("failedLogins")
    if a.tampered or b.tampered:
        found.add("tamperedClient")
    if rule == "device":
        changed = (a.browser and b.browser and a.browser != b.browser) or (a.os and b.os and a.os != b.os)
        found.add("clientChanged" if changed else "sameDevice")
    exits = {e.strip().lower() for e in s.known_exits}
    if any(v and v.lower() in exits for x in (a, b) for v in (x.isp, x.ip)):
        found.add("knownEgress")
    elif any(x.ip and users_by_ip.get(x.ip, 0) >= s.shared_exit_users for x in (a, b)):
        found.add("sharedEgress")
    if past and all(len(past.days.get(x.place, ())) >= 3 for x in (a, b)):
        found.add("habitualPair")
    return [e for e in EVIDENCE if e in found]


def detect(
    sessions: list[Session],
    history: dict[str, History],
    users_by_ip: dict[str, int],
    settings: Settings,
    rejected: Callable | None = None,
    failures: dict[str, list[tuple[int, str]]] | None = None,
) -> list[Case]:
    """Takes the time and session of each user's failed logins. For rejected, see find_trips."""
    return score_trips(find_trips(sessions, settings, rejected), history, users_by_ip, settings, failures)


@dataclass
class Trips:
    pairs: list[tuple]
    first_use: dict[tuple, int]  # of a device by a user

    def subjects(self) -> set[tuple[str | None, str | None]]:
        """User and device whose history matters."""
        return {(b.user, None if b.user else b.device) for _, b, *_ in self.pairs}


def find_trips(sessions: list[Session], settings: Settings, rejected: Callable | None = None) -> Trips:
    """Calls rejected(reason, a, b, km, gap, speed) for two compared sessions that are no trip."""
    excluded = {u.strip().lower() for u in settings.excluded_users}
    located = [s for s in sorted(sessions, key=lambda s: s.first_seen) if s.lat is not None and not (s.user and s.user.lower() in excluded)]

    first_use: dict[tuple, int] = {}
    for s in located:
        if s.user and s.device:
            first_use[s.user, s.device] = min(first_use.get((s.user, s.device), s.first_seen), s.first_seen)

    pairs = {}
    for subject in ("device", "user"):
        groups = defaultdict(list)
        for i, s in enumerate(located):
            if getattr(s, subject):
                groups[getattr(s, subject)].append((i, s))
        for group in groups.values():
            group.sort(key=lambda x: (x[1].first_seen, x[1].last_seen))
            for n, (i, a) in enumerate(group):
                for j, b in group[n + 1 :]:
                    # The next one always, and later ones only while they overlap this session.
                    if j != group[n + 1][0] and b.first_seen > a.last_seen:
                        break
                    if (i, j) in pairs:
                        continue
                    if a.place == b.place:
                        if rejected:
                            rejected("same_place", a, b, 0, max(0, (b.first_seen - a.last_seen) / MINUTE), None)
                        continue
                    distance = haversine_km(a, b)
                    least = max(0, distance - 2 * RADIUS_KM)
                    gap = max(0, (b.first_seen - a.last_seen) / MINUTE)
                    speed = None if gap <= settings.overlap_minutes else least / (gap / 60)
                    ratio = math.inf if speed is None else speed / settings.max_speed_kmh
                    if least >= settings.min_distance_km and ratio >= 1:
                        pairs[i, j] = (a, b, distance, gap, speed, ratio)
                    elif rejected:
                        rejected("too_near" if least < settings.min_distance_km else "slow_enough", a, b, distance, gap, speed)

    return Trips(list(pairs.values()), first_use)


def score_trips(
    trips: Trips, history: dict[str, History], users_by_ip: dict[str, int], settings: Settings, failures: dict[str, list[tuple[int, str]]] | None = None
) -> list[Case]:
    cases: dict[str, Case] = {}
    for a, b, distance, gap, speed, ratio in trips.pairs:
        rule = "device" if a.device and a.device == b.device else "account"
        past = history.get(b.user or b.device or "")
        evidence = _evidence(rule, a, b, past, users_by_ip, trips.first_use, settings, failures or {})
        from_speed = speed_points(ratio)
        risk = max(0, min(100, from_speed + sum(EVIDENCE[e][0] for e in evidence)))
        identity = 1 if a.user or b.user else 0.6
        confidence = _round(100 * CITY_QUALITY * identity * max(0, 1 - 2 * RADIUS_KM / distance))
        # Someone who switches back and forth all day is one case, not fifty.
        subject = b.user or a.user or b.device or b.id
        key = hashlib.sha256("\n".join([rule, subject, *sorted((a.place, b.place))]).encode()).hexdigest()[:12]
        found = Case(key, rule, a, b, distance, gap, speed, risk, confidence, evidence, risk_from_speed=from_speed)
        kept = cases.get(key)
        if kept:
            best = found if found.risk > kept.risk else kept
            found = replace(best, occurrences=kept.occurrences + 1)
        cases[key] = found
    return sorted(cases.values(), key=lambda c: (-c.risk, -c.confidence, -c.end.first_seen))
