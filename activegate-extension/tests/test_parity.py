"""The app and this extension hold the same rules in two languages. The app writes parity.json, see tests/extension.test.ts."""

import json
from collections import defaultdict
from pathlib import Path

import pytest

from impossible_travel.detect import EVIDENCE, History, Session, Settings, detect
from impossible_travel.places import country_code

DATA = json.loads(Path(__file__).with_name("parity.json").read_text("utf-8"))


def test_places_match_the_app(places):
    for look in DATA["lookups"]:
        point = look["point"]
        assert places.find(look["country"], look.get("region"), look["city"]) == (point and (point["lat"], point["lon"])), look


@pytest.mark.parametrize("number", range(len(DATA["scenarios"])))
def test_cases_match_the_app(places, number):
    data = DATA["scenarios"][number]
    sessions = []
    for s in data["sessions"]:
        lat, lon = places.find(s["country"], s.get("region"), s["city"]) or (None, None)
        sessions.append(Session(
            s["id"], s["user"], s["device"], "App", s["start"], s["end"], s["country"], s.get("region"), s["city"], lat, lon,
            s["browser"], s["os"], s["isp"], s["ip"], s["tampered"],
        ))  # fmt: skip
    history = {
        k: History(set(h["countries"]), set(h["isps"]), set(h["devices"]), defaultdict(set, {p: set(range(n)) for p, n in h["days"].items()}))
        for k, h in data["history"].items()
    }
    settings = Settings(known_exits=data["settings"]["knownExits"], excluded_users=data["settings"]["excludedUsers"])
    failures = defaultdict(list)
    for f in data["failures"]:
        failures[f["user"]].append((f["time"], "another session"))
    found = [
        {
            "rule": c.rule, "from": c.start.id, "to": c.end.id, "km": int(c.distance_km + 0.5), "gap": c.gap_minutes, "risk": c.risk,
            "band": c.band, "confidence": c.confidence, "occurrences": c.occurrences, "evidence": c.evidence,
        }
        for c in detect(sessions, history, data["usersByIp"], settings, failures=failures)
    ]  # fmt: skip
    assert sorted(found, key=lambda c: c["from"] + c["to"]) == data["expected"]


def test_scenarios_reach_every_kind_of_evidence():
    seen = {e for s in DATA["scenarios"] for c in s["expected"] for e in c["evidence"]}
    assert seen == set(EVIDENCE)


def test_country_names():
    assert [country_code(x) for x in ("Germany", "Romania", "my", "United States", "Türkiye", "Atlantis", None)] == ["DE", "RO", "MY", "US", "TR", None, None]
