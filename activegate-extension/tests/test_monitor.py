"""Runs the monitor against a small stand-in for the USQL API, with a clock that the tests move."""

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

import pytest

from impossible_travel import usql
from impossible_travel.detect import Settings
from impossible_travel.monitor import HOUR, Monitor
from impossible_travel.usql import MINUTE, UsqlClient, UsqlError

T0 = 1_798_000_000_000
PJ = ("Malaysia", "Selangor", "Petaling Jaya")
BUCHAREST = ("Romania", "Bucuresti", "Bucharest")


class FakeUsql:
    """Shows a session only once it has closed, as Dynatrace does."""

    def __init__(self):
        self.sessions, self.requests, self.status, self.refuse, self.now = [], [], 200, None, T0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                fake.requests.append(query)
                columns = query["query"].split("SELECT ")[1].split(" FROM")[0].split(", ")
                refused = fake.refuse and fake.refuse in columns
                self.send_response(404 if refused else fake.status)
                if fake.status == 302:
                    self.send_header("Location", "http://127.0.0.1:1/stolen")
                self.end_headers()
                start, end, limit = int(query["startTimestamp"]), int(query["endTimestamp"]), int(query["query"].split("LIMIT ")[1])
                rows = [s for s in fake.sessions if s["closes"] <= fake.now and start <= s["startTime"] < end][:limit]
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


def test_falls_back_when_a_column_is_unknown(fake, places):
    fake.refuse = "isp"
    fake.add("real", "amy", "d1", PJ, 0, 10)
    fake.add("impostor", "amy", "d2", BUCHAREST, 45, 55)
    m = monitor(fake, places)
    assert len(play(m, fake, 90, 95)) == 1
    assert m._client.reduced and sum("isp" in r["query"] for r in fake.requests) == 1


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
    assert m.summary().startswith("0 sessions") and m._history["amy"].countries == {"MY"}
