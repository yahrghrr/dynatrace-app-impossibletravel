"""Diagnostics must explain a missing trip and must not carry customer data."""

import json

import pytest
from test_monitor import BUCHAREST, PJ, T0, fake  # noqa: F401 (a fixture)

from impossible_travel.detect import Settings
from impossible_travel.diagnostics import MARK, Diagnostics
from impossible_travel.monitor import Alerts, Monitor
from impossible_travel.usql import MINUTE, UsqlClient, UsqlError

KL = ("Malaysia", "Kuala Lumpur", "Kuala Lumpur")
SECRETS = ("ben", "chrysler", "tok-secret", "192.0.2.77", "phone-nine", "session-", "127.0.0.1", "HomeNet")


class Scans:
    def __init__(self, fake, places, trace=None, **settings):
        self.diagnostics = Diagnostics({}, trace, fake.url, "tok-secret")
        self.settings = Settings(**settings)
        self.monitor = Monitor(UsqlClient(fake.url, "tok-secret"), places, self.settings, 24, 0, None, self.diagnostics)
        self.alerts, self.fake = Alerts(True, 60, False, 5, None), fake

    def lines(self, minute):
        now = self.fake.now = T0 + minute * MINUTE
        self.diagnostics.start()
        cases, new = self.monitor.run(now)
        due = self.alerts.due(cases)
        self.alerts.sent(due, now, 10**9)
        self.monitor.reported(new, now)
        excluded = {u.lower() for u in self.settings.excluded_users}
        return self.diagnostics.report(
            now, self.monitor.sessions(), self.monitor.reads(now), cases, lambda c: self.alerts.state_of(c, due), {c.key for c in new}, excluded
        )

    def parts(self, minute):
        return [json.loads(line.removeprefix(MARK)) for line in self.lines(minute)]


def add(fake, name, user, device, place, start, end, **more):
    fake.add(f"session-{name}", user, device, place, start, end, ip="192.0.2.77", isp="HomeNet", **more)


def test_a_trip_and_its_alert(fake, places):
    add(fake, "a", "Ben", "phone-nine", PJ, 0, 5)
    add(fake, "b", "ben", "device-8", BUCHAREST, 9, 12)
    scans = Scans(fake, places)
    scan, trip = scans.parts(60)
    assert (scan["trips"], scan["new_trips"], scan["alerts"]) == (1, 1, {"sent": 1})
    assert (trip["part"], trip["km"], trip["risk"]) == ("trip", 8617, 60)
    (again,) = scans.parts(65)  # unchanged details are not repeated
    assert again["alerts"] == {"already_sent": 1} and len(scans.parts(130)) == 2


@pytest.mark.parametrize("trace", [None, "BEN"])
def test_nothing_private_is_written(fake, places, trace):
    add(fake, "a", "ben", "phone-nine", PJ, 0, 5)
    add(fake, "b", "ben", "phone-nine", BUCHAREST, 9, 12)
    add(fake, "c", "chrysler", "device-7", PJ, 0, 5)
    add(fake, "d", "chrysler", "device-7", KL, 9, 12)
    add(fake, "e", "ben", "phone-nine", ("Atlantis", None, "Poseidonis"), 13, 14)
    scans = Scans(fake, places, trace)
    text = "\n".join(scans.lines(60))
    assert text.count(MARK) >= 3 and not [s for s in SECRETS if s in text.lower().replace("homenet", "HomeNet")]
    assert ("traced-user" in text) == bool(trace)


def test_explains_why_two_sessions_were_no_trip(fake, places):
    add(fake, "a", "ben", "d1", PJ, 0, 5)
    add(fake, "b", "ben", "d2", KL, 9, 12)
    add(fake, "c", "ben", "d3", BUCHAREST, 12 * 60, 12 * 60 + 5)
    add(fake, "d", "ben", "d4", ("Malaysia", "Selangor", "Atlantis"), 12 * 60 + 6, 12 * 60 + 7)
    add(fake, "e", "ben", "d4", ("Neverland", None, None), 12 * 60 + 8, 12 * 60 + 9)
    parts = Scans(fake, places, "ben").parts(13 * 60)
    scan = parts[0]
    assert scan["pairs_not_a_trip"] == {"too_near": 1, "slow_enough": 1}
    assert scan["unknown_places"] == {"Atlantis, Selangor, MY": 1} and scan["unknown_countries"] == {"Neverland": 1}
    user = next(p for p in parts if p["part"] == "traced_user")
    assert (user["sessions"], user["unusable_rows"]) == (4, {"unknown_country": 1})
    assert [p["city_known"] for p in parts if p["part"] == "traced_session"] == [True, True, True, False]
    assert [p["reason"] for p in parts if p["part"] == "traced_pair"] == ["too_near", "slow_enough"]


def test_explains_a_user_that_is_missing_or_excluded(fake, places):
    add(fake, "a", "ben", "d1", PJ, 0, 5)
    traced = Scans(fake, places, "ben").parts(10)[1]  # the session is still open
    assert traced["sessions"] == 0 and "still be open" in traced["hint"]
    parts = Scans(fake, places, "ben", excluded_users=["Ben"]).parts(60)
    assert parts[0]["sessions"]["excluded_user"] == 1 and parts[1]["excluded_in_settings"]


def test_a_failed_scan_is_explained_without_the_address(fake, places):
    scans = Scans(fake, places)
    fake.status = 403
    with pytest.raises(UsqlError) as e:
        scans.monitor.run(T0)
    e.value.answer = f"Token tok-secret refused at {fake.url}/api for useraction.application, 192.0.2.77"
    (line,) = scans.diagnostics.failure(T0, e.value, scans.monitor.reads(T0))
    part = json.loads(line.removeprefix(MARK))
    assert part["code"] == 403 and "useraction.application" in part["answer"] and not [s for s in SECRETS if s in line]
    try:
        raise KeyError("ben")
    except KeyError as other:
        (line,) = scans.diagnostics.failure(T0, other, {})
    assert "KeyError" in line and "test_diagnostics.py" in line and "ben" not in line


def test_hides_the_name_of_the_environment():
    diagnostics = Diagnostics({}, None, "https://dynatrace.acme-bank.example/e/1234-abcd", "x")
    error = UsqlError("certificate is not valid for 'dynatrace.acme-bank.example'", 0, "environment 1234-ABCD")
    (line,) = diagnostics.failure(T0, error, {})
    assert "acme" not in line and "1234" not in line


def test_lines_stay_short_and_few_in_a_large_environment(fake, places):
    for i in range(1500):
        add(fake, f"a{i}", f"user{i}", f"d{i}", PJ, i % 300, i % 300 + 1)
        add(fake, f"b{i}", f"user{i}", f"e{i}", (KL, BUCHAREST, ("Malaysia", "Selangor", f"{'Long' * 40}{i}"))[i % 3], i % 300 + 5, i % 300 + 6)
    lines = Scans(fake, places).lines(400)
    assert len(lines) <= 1 + 2 * 20 and max(len(x.encode()) for x in lines) < 8000  # the default limit of a log record in Managed
