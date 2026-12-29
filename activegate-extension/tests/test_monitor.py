"""Runs the monitor against a small stand-in for the USQL API, with a clock that the tests move."""

import json
import re
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from impossible_travel import usql
from impossible_travel.detect import Case, Settings
from impossible_travel.monitor import HOUR, MOST_ALERTS, Alerts, Monitor
from impossible_travel.usql import MINUTE, UsqlClient, UsqlError

T0 = 1_798_000_000_000
PJ = ("Malaysia", "Selangor", "Petaling Jaya")
BUCHAREST = ("Romania", "Bucuresti", "Bucharest")


def matches(query, row, now):
    """LIKE and IN as USQL reads them. More than 10 LIKE conditions with a leading wildcard are refused."""
    patterns = re.findall(r'targetUrl LIKE "((?:[^"])*)"', query)
    assert len(patterns) <= 10
    if within := re.search(r'(\S+) >= \$NOW - DURATION\("(\d+)m"\)', query):
        if row[within[1]] < now - int(within[2]) * MINUTE:
            return False
    if ids := re.search(r"(\S+) IN \((.*)\) LIMIT", query):
        return str(row[ids[1]]) in json.loads(f"[{ids[2]}]")
    if not patterns:
        return True
    parts = {"*": ".*", "%": ".*", "?": "."}
    likes = [re.sub(r"\\(.)|(.)", lambda m: re.escape(m[1]) if m[1] else parts.get(m[2]) or re.escape(m[2]), p) for p in patterns]
    return any(re.fullmatch(like, row["targetUrl"]) for like in likes)


class FakeUsql:
    """Shows a session only once it has closed, as Dynatrace does."""

    def __init__(self):
        self.sessions, self.actions, self.requests, self.status, self.refuse, self.now = [], [], [], 200, None, T0
        self.busy, self.refuse_end = 0, False
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                fake.requests.append(query)
                usql_query = query["query"]
                columns = usql_query.split("SELECT ")[1].split(" FROM")[0].split(", ")
                refused = fake.refuse and fake.refuse in columns
                busy, fake.busy = fake.busy > 0, fake.busy - 1
                if fake.refuse_end and " >= $NOW - DURATION(" in usql_query:
                    refused = True
                self.send_response(429 if busy else 404 if refused else fake.status)
                if fake.status == 302:
                    self.send_header("Location", "http://127.0.0.1:1/stolen")
                self.end_headers()
                start, end = int(query["startTimestamp"]), int(query["endTimestamp"])
                limit = int(usql_query.split("LIMIT ")[1]) if "LIMIT " in usql_query else None
                table = fake.actions if " FROM useraction " in usql_query else fake.sessions
                rows = [s for s in table if s["closes"] <= fake.now and start <= s["startTime"] < end and matches(usql_query, s, fake.now)][:limit]
                if columns == ["COUNT(*)"]:
                    rows = [{"COUNT(*)": len(rows)}]
                body = {"extrapolationLevel": 1, "columnNames": columns, "values": [[r.get(c) for c in columns] for r in rows]}
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *_):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def add(self, name, user, device, place, start, end, idle=30, **more):
        """Minutes after T0. The session closes after some idle minutes."""
        self.sessions.append({
            "userSessionId": name, "userId": user, "internalUserId": device, "startTime": T0 + start * MINUTE, "endTime": T0 + end * MINUTE,
            "closes": T0 + (end + idle) * MINUTE, "country": place[0], "region": place[1], "city": place[2],
            "isp": "Home", "browserFamily": "Chrome", "osFamily": "Windows", "rootedOrJailbroken": False, "useraction.application": ["Bank"], **more,
        })  # fmt: skip

    def load(self, session, minute, url, kind="Load", application="Bank"):
        """A page load in the latest session with this name. Minutes after T0."""
        s = next(x for x in reversed(self.sessions) if x["userSessionId"] == session)
        self.actions.append({
            "startTime": T0 + round(minute * MINUTE), "type": kind, "targetUrl": url, "application": application, "closes": s["closes"],
            **{f"usersession.{k}": v for k, v in s.items()},
        })  # fmt: skip


@pytest.fixture
def fake():
    f = FakeUsql()
    yield f
    f.server.shutdown()


def monitor(fake, places, state=None, history_days=0):
    return Monitor(UsqlClient(fake.url, "secret"), places, Settings(), 24, history_days, state)


def play(m, fake, start, end):
    """Runs every 5 minutes and returns (minute, case) for each new case."""
    found = []
    for minute in range(start, end + 1, 5):
        fake.now = T0 + minute * MINUTE
        _, new = m.run(fake.now)
        m.reported(new, fake.now)
        found += [(minute, c) for c in new]
    return found


def test_sessions_like_the_first_real_ones(fake, places):
    """One user in two places, with sessions that split when the user signs out."""
    fake.add("bucharest-1", "Aisha", "d2", BUCHAREST, 13, 14, idle=0)
    fake.add("bucharest-2", None, "d2", BUCHAREST, 14, 14)
    fake.add("pj-1", "aisha", "d1", PJ, 0, 6, idle=0)
    fake.add("pj-2", "aisha", "d1", PJ, 6, 9, idle=0)
    fake.add("pj-3", None, "d1", PJ, 9, 9)
    ((_, case),) = play(monitor(fake, places), fake, 60, 60)
    assert (case.rule, case.start.id, case.end.id, case.risk, case.band) == ("account", "pj-2", "bucharest-1", 60, "high")
    assert round(case.distance_km) == 8617


def test_finds_a_trip_between_runs_and_reports_it_once(fake, places):
    fake.add("real", "amy", "d1", PJ, 0, 10)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55)
    ((minute, case),) = play(monitor(fake, places), fake, 0, 26 * 60)
    assert (minute, case.end.id) == (85, "impostor")


def test_finds_a_trip_when_the_first_session_closes_last(fake, places):
    fake.add("real", "amy", "d1", PJ, 0, 120)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55)
    assert [m for m, _ in play(monitor(fake, places), fake, 0, 300)] == [150]


def test_does_not_repeat_a_case_after_a_restart(fake, places, tmp_path):
    fake.add("real", "amy", "d1", PJ, 0, 10)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55)
    state = tmp_path / "state.json"
    assert len(play(monitor(fake, places, state), fake, 90, 90)) == 1
    assert "amy" not in state.read_text() and oct(state.stat().st_mode)[-3:] == "600"
    assert play(monitor(fake, places, state), fake, 95, 200) == []
    state.write_text("[broken")
    assert len(play(monitor(fake, places, state), fake, 95, 95)) == 1


def test_catches_up_after_an_outage(fake, places):
    fake.add("real", "amy", "d1", PJ, 0, 10)
    m = monitor(fake, places)
    play(m, fake, 40, 45)
    fake.add("impostor", "amy", "d2", BUCHAREST, 60, 70)
    fake.now, fake.status = T0 + 110 * MINUTE, 500
    with pytest.raises(UsqlError):
        m.run(fake.now)
    fake.status = 200
    assert len(play(m, fake, 15 * 60, 15 * 60)) == 1


def test_uses_earlier_history(fake, places):
    fake.add("old", "amy", "d1", PJ, -3 * 24 * 60, -3 * 24 * 60 + 5)
    fake.add("real", "amy", "d1", PJ, 0, 10)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55, isp="Hosting")
    ((_, case),) = play(monitor(fake, places, history_days=7), fake, 90, 90)
    assert (case.evidence, case.risk, case.band) == (["unfamiliarClient", "newCountry", "newIsp"], 85, "critical")


def test_reads_everything_when_an_answer_is_cut_off(fake, places, monkeypatch):
    monkeypatch.setattr(usql, "ROW_LIMIT", 10)
    for i in range(95):
        fake.add(f"s{i}", f"u{i}", f"d{i}", PJ, i, i, idle=0)
    m = monitor(fake, places)
    play(m, fake, 100, 100)
    assert m.summary().startswith("95 sessions in memory, 95 with a user, 0 without")


def test_reads_history_only_for_users_with_a_trip(fake, places):
    fake.add("old", "Amy", "d1", PJ, -3 * 24 * 60, -3 * 24 * 60 + 5)
    fake.add("other", "bob", "d9", PJ, -3 * 24 * 60, -3 * 24 * 60 + 5)
    fake.add("bob", "bob", "d9", PJ, 0, 5)
    fake.add("real", "Amy", "d1", PJ, 0, 10)
    fake.add("impostor", "Amy", "d2", BUCHAREST, 45, 55)
    m = monitor(fake, places, history_days=7)
    ((_, case),) = play(m, fake, 90, 95)
    assert case.evidence == ["unfamiliarClient", "newCountry"]
    asked = [r["query"] for r in fake.requests if " IN (" in r["query"]]
    assert len(asked) == 1 and 'userId IN ("Amy")' in asked[0]  # and not again in the second scan


def test_a_user_id_cannot_change_the_query(fake, places):
    bad = 'x") OR userId IN ("bob'
    fake.add("real", bad, "d1", PJ, 0, 10)
    fake.add("impostor", bad, "d2", BUCHAREST, 45, 55)
    assert len(play(monitor(fake, places, history_days=7), fake, 90, 90)) == 1
    assert not any(" IN (" in r["query"] for r in fake.requests)
    assert list(usql.among("a", ["b", 'c"', "d\\", "e"])) == ['a IN ("b", "e")']
    assert len(list(usql.among("a", ["x" * 100 + str(i) for i in range(100)]))) == 3


def test_leaves_out_sessions_that_ended_long_ago(fake, places):
    for i in range(20):
        fake.add(f"s{i}", f"u{i}", f"d{i}", PJ, i * 20, i * 20 + 1)
    m = monitor(fake, places)
    play(m, fake, 420, 425)
    assert m.reads(fake.now)["rows"] < 10 and len(m.sessions()) == 20
    fake.refuse_end = True
    m = monitor(fake, places)
    play(m, fake, 420, 425)
    assert len(m.sessions()) == 20


def test_waits_when_dynatrace_is_busy(fake, places, monkeypatch):
    monkeypatch.setattr(usql, "RETRY_SECONDS", (0, 0, 0))
    fake.add("s", "u", "d", PJ, 0, 1)
    fake.busy = 3
    m = monitor(fake, places)
    play(m, fake, 60, 60)
    assert len(m.sessions()) == 1
    fake.busy = 4
    with pytest.raises(UsqlError, match="too many requests"):
        m.run(fake.now)


def test_falls_back_when_a_column_is_unknown(fake, places):
    fake.refuse = "isp"
    fake.add("real", "amy", "d1", PJ, 0, 10)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55)
    m = monitor(fake, places)
    assert len(play(m, fake, 90, 95)) == 1
    assert m._client.sessions.reduced and sum("isp" in r["query"] for r in fake.requests) == 2


def test_never_sends_the_token_elsewhere(fake):
    fake.status = 302
    with pytest.raises(UsqlError, match="302"):
        UsqlClient(fake.url, "secret").test(T0)
    with pytest.raises(UsqlError, match="https"):
        UsqlClient("http://dynatrace.example.com", "secret")


def test_explains_a_refused_token(fake):
    fake.status = 403
    with pytest.raises(UsqlError, match="DTAQLAccess") as e:
        UsqlClient(fake.url, "secret").test(T0)
    assert "secret" not in str(e.value)


def test_corrects_the_app_address():
    assert UsqlClient("https://abc12345.apps.dynatrace.com/ui/", "x")._url.startswith("https://abc12345.live.dynatrace.com/api/")


def test_forgets_old_sessions(fake, places):
    fake.add("real", "amy", "d1", PJ, 0, 10)
    m = monitor(fake, places)
    play(m, fake, 40, 45)
    m.run(T0 + 10 * MINUTE + 25 * HOUR)
    assert m.summary().startswith("0 sessions")


def a_case(risk=60, key="a"):
    return Case(key, "account", None, None, 9000, 5, None, risk, 80, [])


def scan(alerts, cases, now=T0):
    due = alerts.due(cases)
    alerts.sent(due, now, 24 * HOUR)
    return [c.key for c in due]


def test_alerts_once_for_a_trip_unless_its_risk_rises(tmp_path):
    alerts = Alerts(True, 60, False, 5, tmp_path / "a.json")
    assert [scan(alerts, [a_case()]) for _ in range(3)] == [["a"], [], []]
    assert scan(Alerts(True, 60, False, 5, tmp_path / "a.json"), [a_case()]) == []  # after a restart
    assert scan(alerts, [a_case(75)]) == ["a"] and scan(alerts, [a_case(59, "b")]) == []


def test_alerts_on_every_scan_while_the_trip_is_remembered():
    alerts = Alerts(True, 60, True, 5, None)
    assert [scan(alerts, c) for c in ([a_case()], [a_case()], [])] == [["a"], ["a"], []]
    many = [a_case(key=str(i)) for i in range(500)]
    assert (len(scan(alerts, many)), len(scan(alerts, many))) == (MOST_ALERTS, MOST_ALERTS)


def test_many_new_trips_open_problems_over_several_scans():
    alerts, many = Alerts(True, 60, False, 5, None), [a_case(key=str(i)) for i in range(250)]
    due = alerts.due(many)
    assert [alerts.state_of(c, due) for c in (many[0], many[249])] == ["sent", "waiting"]
    assert [len(scan(alerts, many)) for _ in range(4)] == [100, 100, 50, 0]


@pytest.mark.parametrize("minutes", [5, 15, 30, 60])
def test_a_repeated_alert_arrives_before_the_last_one_ends(minutes):
    assert Alerts(True, 60, True, minutes, None).timeout > minutes


def test_alerts_that_are_switched_on_later_cover_open_trips(tmp_path):
    for every_scan in (False, True):
        assert scan(Alerts(False, 60, every_scan, 5, tmp_path / "a.json"), [a_case()]) == []
    assert scan(Alerts(True, 60, False, 5, tmp_path / "a.json"), [a_case()]) == ["a"]


def test_an_hourly_scan_finds_the_same_trips(fake, places):
    for i in range(12):
        fake.add(f"real{i}", f"amy{i}", f"d{i}", PJ, i * 37, i * 37 + 10)
        fake.add(f"impostor{i}", f"amy{i}", f"e{i}", BUCHAREST, i * 37 + 45, i * 37 + 55)
    m, found = monitor(fake, places), []
    for minute in range(0, 600, 60):
        found += play(m, fake, minute, minute)
    assert len(found) == 12


def test_the_settings_form_offers_what_the_code_reads():
    folder = Path(__file__).parents[1]
    schema = json.loads((folder / "extension" / "activationSchema.json").read_text("utf-8"))
    form = schema["types"]["dynatrace.datasource.python:impossible_travel-endpoint"]["properties"]
    code = (folder / "impossible_travel" / "__main__.py").read_text("utf-8")
    assert set(form) | {"endpoints"} == set(re.findall(r"""config(?:\.get\(|\[)['"](\w+)['"]""", code))
    assert all(("default" in p) != p["nullable"] for p in form.values())  # Dynatrace refuses a default on an optional setting
    # Dynatrace does not fill in new settings when it updates a saved configuration. A new one that is required blocks the update.
    required = {"url", "token", "memoryHours", "historyDays", "maxSpeedKmh", "minDistanceKm", "alertFromRisk", "showUserIds"}
    assert {k for k, p in form.items() if not p["nullable"]} == required | {"knownExits", "excludedUsers"}
    choices = {name: [i["value"] for i in e["items"]] for name, e in schema["enums"].items()}
    assert choices == {"scanMinutes": ["5", "15", "30", "60"], "alerts": ["once", "every_scan", "off"], "diagnostics": ["off", "on"], "onOff": ["on", "off"]}
