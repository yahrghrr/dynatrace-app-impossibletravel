"""Repeated failed logins, through the same stand-in for USQL as the trips."""

import json
from dataclasses import replace

import pytest
from test_diagnostics import MARK
from test_monitor import BUCHAREST, PJ, T0, fake  # noqa: F401 (a fixture)

from impossible_travel import logins as module
from impossible_travel.detect import Settings
from impossible_travel.diagnostics import Diagnostics
from impossible_travel.logins import Rules, keywords, like
from impossible_travel.monitor import Alerts, Monitor
from impossible_travel.output import login_description, login_fields, login_gauges, login_title
from impossible_travel.usql import MINUTE, UsqlClient

SITE = "https://shop.example.com"


def monitor(fake, places, travel=True, state=None, diagnostics=None, **rules):
    return Monitor(UsqlClient(fake.url, "secret"), places, Settings(), 24, 0, None, diagnostics, travel, Rules(**rules), state)


def scan(m, fake, minute):
    fake.now = T0 + minute * MINUTE
    result = m.run(fake.now)
    assert m.login_error is None
    m.reported_logins(m.new_failed, fake.now)
    return result


def tries(fake, session, start, count, url="/app/login?failed", step=0.1):
    fake.load(session, start - step, SITE + "/app/login")
    for i in range(count):
        fake.load(session, start + i * step, SITE + url)


def test_reports_a_user_who_never_travelled(fake, places):
    fake.add("s1", "Aisha", "d1", PJ, 0, 10)
    tries(fake, "s1", 1, 6)
    fake.load("s1", 3, SITE + "/app")
    m = monitor(fake, places)
    cases, _ = scan(m, fake, 60)
    (f,) = m.new_failed
    assert (cases, f.kind, f.user, f.attempts, f.by_error, f.page) == ([], "user", "aisha", 6, 6, "/app/login")
    scan(m, fake, 65)
    assert len(m.failed) == 1 and m.new_failed == []


def test_a_visitor_who_never_signs_in_has_an_anonymous_id_and_a_place(fake, places):
    fake.add("s1", None, "16684290391P7", PJ, 0, 10, ip="192.0.2.0")
    fake.add("s2", None, "16684290391P7", PJ, 50, 60, ip="192.0.2.0", browserFamily="Firefox")
    fake.add("before", "aisha", "16684290391P7", PJ, -50, -40)
    tries(fake, "s1", 1, 3)
    tries(fake, "s2", 51, 3)
    m = monitor(fake, places)
    scan(m, fake, 100)
    (f,) = m.failed
    assert (f.kind, f.attempts, f.other_users) == ("device", 6, ["aisha"])
    assert login_title(f, True) == "Repeated failed logins: anonymous ID 16684290391P7, 6 attempts"
    text = login_description(f, True)
    for part in ("nobody signed in", "Anonymous ID: 16684290391P7", "Location: Petaling Jaya, Malaysia", "Firefox on Windows", "Home, 192.0.2.0", "s1: 3 attempts", "s2: 3"):
        assert part in text
    details = login_fields(f, True)
    assert (details["login.anonymous_id"], details["login.city"], details["login.latitude"], details["login.session"]) == ("16684290391P7", "Petaling Jaya", "3.1100", "s2")
    everything = json.dumps([login_title(f, False), login_description(f, False), login_fields(f, False), login_gauges([f], 6, False)])
    assert "aisha" not in everything and "16684290391P7" in everything


def test_four_attempts_or_a_sign_out_are_not_enough(fake, places):
    fake.add("s1", "amy", "d1", PJ, 0, 10)
    tries(fake, "s1", 1, 4)
    fake.add("s2", "ben", "d2", PJ, 0, 10)
    for i in range(9):
        fake.load("s2", i, SITE + "/app/login?signedout")
        fake.load("s2", i + 0.5, SITE + "/app/orders")
    m = monitor(fake, places)
    scan(m, fake, 60)
    assert m.failed == [] and m.logins.total(fake.now) == 4
    tight = monitor(fake, places, limit=4)
    scan(tight, fake, 60)
    assert [f.user for f in tight.failed] == ["amy"]


def test_a_page_that_comes_back_after_itself_counts(fake, places):
    fake.add("s1", None, "d1", PJ, 0, 10)
    for i in range(7):
        fake.load("s1", i / 10, SITE + "/SignIn")
        fake.load("s1", i / 10 + 0.01, SITE + "/api/SignIn", kind="Xhr")
    m = monitor(fake, places)
    scan(m, fake, 60)
    (f,) = m.failed
    assert (f.attempts, f.by_error, f.by_repeat) == (6, 0, 6)
    asked = len(fake.requests)
    scan(m, fake, 65)
    assert not any(" IN (" in r["query"] for r in fake.requests[asked:]) and len(m.failed) == 1  # looked up once


def test_opening_the_page_again_adds_nothing_where_errors_are_marked(fake, places):
    fake.add("s1", None, "d1", PJ, 0, 10)
    for i, query in enumerate(("?signedout", "?failed", "?failed", "?failed", "?failed", "?failed", "", "?failed", "?signedout")):
        fake.load("s1", i / 10, SITE + "/app/login" + query)
    m = monitor(fake, places)
    scan(m, fake, 60)
    assert [f.attempts for f in m.failed] == [6]


def test_login_keyword_fills_the_query(fake, places):
    fake.add("s1", None, "d1", PJ, 0, 10)
    for i in range(6):
        fake.load("s1", i / 10, SITE + "/account/enter")
    nothing = monitor(fake, places)
    scan(nothing, fake, 60)
    assert nothing.failed == []
    m = monitor(fake, places, page_words=keywords("/other, /account/enter"))
    scan(m, fake, 60)
    assert [f.attempts for f in m.failed] == [5]
    assert any('(targetUrl LIKE "%/other%" OR targetUrl LIKE "%/account/enter%")' in r["query"] for r in fake.requests)


def test_failed_login_keyword_decides_alone(fake, places):
    fake.add("s1", None, "d1", PJ, 0, 10)
    fake.add("s2", None, "d2", PJ, 0, 10)
    for i in range(6):
        fake.load("s1", i / 5, SITE + "/login")
        fake.load("s2", i / 5, SITE + "/oops?status=2")
    m = monitor(fake, places, error_words=keywords("status=2"))
    scan(m, fake, 60)
    assert [(f.device, f.attempts, f.page) for f in m.failed] == [("d2", 6, "/oops")]
    assert not any(" IN (" in r["query"] for r in fake.requests)


def test_keywords_cannot_change_the_query(fake, places):
    assert keywords(" a , ,b,a") == ("a", "b") and keywords(None) == ()
    assert like('x" OR y?*%\\') == r"%x OR y\?\*\%\\%"
    scan(monitor(fake, places, page_words=tuple(f"word{i}" for i in range(25))), fake, 60)  # the stand-in checks the most LIKE conditions


def test_reports_again_when_the_attempts_double(fake, places, tmp_path):
    fake.add("s1", None, "d1", PJ, 0, 5)
    tries(fake, "s1", 1, 5)
    m, found = monitor(fake, places, state=tmp_path / "logins.json"), []
    for i, count in enumerate((0, 3, 2, 12)):
        fake.add(f"n{i}", None, "d1", PJ, 40 * i + 5, 40 * i + 9)
        tries(fake, f"n{i}", 40 * i + 6, count)
        scan(m, fake, 40 * i + 39)
        found.append([f.attempts for f in m.new_failed])
    assert found == [[5], [], [10], [22]]
    again = monitor(fake, places, state=tmp_path / "logins.json")
    scan(again, fake, 160)
    assert again.failed and again.new_failed == []


def test_each_detector_works_alone(fake, places):
    fake.add("a", "amy", "d1", PJ, 0, 5)
    fake.add("b", "amy", "d2", BUCHAREST, 9, 12)
    tries(fake, "b", 9.5, 6)
    only_logins = monitor(fake, places, travel=False)
    assert scan(only_logins, fake, 60) == ([], []) and len(only_logins.failed) == 1
    only_trips = Monitor(UsqlClient(fake.url, "x"), places, Settings(), 24, 0, None)
    asked = len(fake.requests)
    cases, _ = only_trips.run(fake.now)
    assert (cases[0].risk, only_trips.failed) == (60, []) and not any("useraction WHERE" in r["query"] for r in fake.requests[asked:])


@pytest.mark.parametrize("session", ["b", "earlier"])
def test_failed_logins_before_a_trip_raise_its_risk(fake, places, session):
    fake.add("a", "amy", "d1", PJ, 0, 5)
    fake.add("earlier", "amy", "d2", BUCHAREST, 6, 8, country=None)
    fake.add("b", "amy", "d2", BUCHAREST, 9, 12)
    tries(fake, session, 9.5 if session == "b" else 6.5, 1)
    ((case,), _) = scan(monitor(fake, places), fake, 60)
    assert (case.risk, case.evidence) == (65, ["failedLogins"])


def test_a_session_without_a_place_is_still_reported(fake, places):
    fake.add("s1", None, "d1", (None, None, None), 0, 10)
    tries(fake, "s1", 1, 6)
    m = monitor(fake, places)
    scan(m, fake, 60)
    assert "Location: unknown" in login_description(m.failed[0], True) and "login.latitude" not in login_fields(m.failed[0], True)


def test_excluded_users_and_unknown_columns(fake, places):
    fake.add("s1", "Kiosk", "d1", PJ, 0, 10)
    fake.add("s2", None, "d2", PJ, 0, 10)
    tries(fake, "s1", 1, 6)
    tries(fake, "s2", 1, 6)
    fake.refuse = "usersession.isp"
    m = monitor(fake, places, excluded_users=frozenset({"kiosk"}))
    scan(m, fake, 60)
    assert [f.device for f in m.failed] == ["d2"]


def test_a_refused_login_query_does_not_stop_the_trips(fake, places):
    fake.add("a", "amy", "d1", PJ, 0, 5)
    fake.add("b", "amy", "d2", BUCHAREST, 9, 12)
    tries(fake, "b", 9.5, 6)
    fake.refuse = "targetUrl"
    m = monitor(fake, places)
    fake.now = T0 + 60 * MINUTE
    assert len(m.run(fake.now)[0]) == 1 and m.login_error.code == 404
    fake.refuse = None
    scan(m, fake, 65)
    assert len(m.failed) == 1  # nothing was skipped


def test_a_busy_environment_is_looked_up_in_parts(fake, places, monkeypatch):
    monkeypatch.setattr(module, "MOST_LOOKUPS", 60)
    for i in range(100):
        fake.add(f"s{i}", None, f"d{i}", PJ, 0, 10)
        for n in range(6):
            fake.load(f"s{i}", n / 10, SITE + "/login")
    m = monitor(fake, places)
    scan(m, fake, 60)
    assert (len(m.failed), m.logins.waiting) == (60, 40)
    scan(m, fake, 65)
    assert (len(m.failed), m.logins.waiting) == (100, 0)


def test_metrics_and_text_stay_within_limits(fake, places):
    nasty = 'x"\\\n [a](http://evil)<b>' + "é" * 400
    fake.add("s1", nasty, nasty, PJ, 0, 10, isp=nasty, browserFamily=nasty)
    tries(fake, "s1", 1, 6, url="/login/" + "a" * 900 + "?failed")
    m = monitor(fake, places)
    scan(m, fake, 60)
    f = replace(m.failed[0], sessions=m.failed[0].sessions * 50, other_users=[nasty] * 50)
    assert len(login_description(f, True).encode()) < 8000 and "[a]" not in login_description(f, True)
    assert all(len(v.encode()) <= 250 for v in login_fields(f, True).values())
    for _, _, d in login_gauges([f], 6, True):
        assert sum(len(k) + len(v) + 4 for k, v in d.items()) < 1900 and not any(c in v for v in d.values() for c in '"\\\n')
    assert len(login_gauges([f] * 5000, 6, True)) == 103


def test_diagnostics_explain_failed_logins_without_names(fake, places):
    fake.add("session-1", "ben", "phone-nine", PJ, 0, 10, ip="192.0.2.77")
    tries(fake, "session-1", 1, 6, url="/login/ben@example.com?failed=ben")
    diagnostics = Diagnostics({}, "Ben")
    m = monitor(fake, places, diagnostics=diagnostics)
    cases, _ = scan(m, fake, 60)
    alerts = Alerts(True, 0, False, 5, None)
    due = alerts.due(m.failed)
    lines = diagnostics.report(fake.now, m.sessions(), m.reads(fake.now), cases, str, set(), set(), m.logins, m.failed, lambda f: alerts.state_of(f, due))
    parts = [json.loads(x.removeprefix(MARK)) for x in lines]
    assert parts[0]["failed_logins"]["alerts"] == {"sent": 1} and parts[0]["failed_logins"]["remembered"] == 6
    assert next(p for p in parts if p["part"] == "failed_logins")["attempts"] == 6
    assert next(p for p in parts if p["part"] == "traced_failed_logins")["attempts"] == 6
    assert not [s for s in ("ben", "phone-nine", "session-1", "192.0.2.77", "example.com") if s in "".join(lines)]
