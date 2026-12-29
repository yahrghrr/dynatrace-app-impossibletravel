"""What reaches problems, logs and metrics, and whether the dashboard asks for the same names."""

import json
import re
from dataclasses import replace
from itertools import combinations
from pathlib import Path

import pytest

from impossible_travel.detect import Case, Session
from impossible_travel.logins import FailedLogins
from impossible_travel.output import KEY, LOGIN_KINDS, clean, description, fields, gauges, login_gauges, title

PJ = Session("s1", "aisha", "d1", "Bank", 1_798_430_000_000, 1_798_430_500_000, "MY", "Selangor", "Petaling Jaya", 3.10726, 101.60671,
             "Chrome", "Windows", "Home", "192.0.2.0", country_name="Malaysia")  # fmt: skip
OT = replace(PJ, id="s2", device="d2", first_seen=1_798_430_740_000, last_seen=1_798_430_800_000, country="RO", region="Bucuresti",
             city="Bucharest", lat=44.43225, lon=26.10626, country_name="Romania")  # fmt: skip
CASE = Case("abc123", "account", PJ, OT, 8617.4, 4.0, 127_761.0, 60, 79, ["newCountry"], risk_from_speed=60)
LOGINS = FailedLogins("def456", "user", "aisha", "d1", 6, 5, 1, 2, "Bank", "/login", 6, 0, PJ, [(PJ, 6)])
COUNTS = {"with_user": 2, "without_user": 1, "without_known_city": 0}
NEW = [(KEY + "new_cases.count", 0, {"band": "low"}), *((KEY + "failed_logins.new_cases.count", 0, {"kind": k}) for k in LOGIN_KINDS)]
DASHBOARD = json.loads((Path(__file__).parents[1] / "dashboard" / "impossible-travel-managed.json").read_text("utf-8"))


def everything(case, show):
    return json.dumps([title(case, show), description(case, show), fields(case, show), gauges([case], COUNTS, show)])


def test_a_case_tells_who_where_and_when():
    assert title(CASE, True) == "Impossible travel: aisha, Petaling Jaya to Bucharest, 8617 km in 4 min"
    text = description(CASE, True)
    for part in ("User: aisha", "From: Petaling Jaya, Malaysia, 2026-12-28", "Chrome on Windows, network Home, 192.0.2.0", "60 of 100 (high)"):
        assert part in text
    found = fields(CASE, True)
    assert (found["travel.user"], found["travel.to"], found["travel.to.latitude"]) == ("aisha", "Bucharest, Romania", "44.4323")


def test_the_setting_hides_users_everywhere():
    assert "aisha" in everything(CASE, True)
    assert "aisha" not in everything(CASE, False) and "a***" in everything(CASE, False)


def test_missing_details_do_not_break_a_case():
    bare = dict.fromkeys(("user", "region", "browser", "os", "isp", "ip", "country_name"))
    case = replace(CASE, start=replace(PJ, **bare), end=replace(OT, **bare), min_speed_kmh=None, gap_minutes=0)
    assert title(case, True) == "Impossible travel: unidentified, Petaling Jaya to Bucharest, 8617 km at the same time"
    assert "" not in fields(case, True).values() and "too close together" in description(case, True)


def test_names_from_a_browser_stay_harmless():
    nasty = 'a"\\\n b [x](http://evil)<b>' + "é" * 400
    case = replace(CASE, end=replace(OT, user=nasty, application=nasty, isp=nasty, city=nasty))
    for _, _, dimensions in gauges([case], COUNTS, True):
        assert not any(re.search(r'["\\\n]', v) for v in dimensions.values())
        assert sum(len(k) + len(v) + 4 for k, v in dimensions.items()) < 1900  # the SDK refuses lines over 2,000
    assert "[x]" not in description(case, True) and len(description(case, True).encode()) < 4096
    assert all(len(v.encode()) <= 250 for v in fields(case, True).values()) and len(fields(case, True)) <= 45
    assert clean(None) == ""


def test_many_cases_do_not_create_unlimited_metrics():
    found = gauges([replace(CASE, key=str(i)) for i in range(5000)], COUNTS, True)
    assert len(found) == 4 + 3 + 3 * 100
    assert (KEY + "cases", 5000, {"band": "high"}) in found


def queries():
    return [(t["name"], q) for t in DASHBOARD["tiles"] if t["tileType"] == "DATA_EXPLORER" for q in t["queries"]]


@pytest.mark.parametrize(("name", "query"), queries())
def test_the_dashboard_reads_metrics_that_exist(name, query):
    sent = {}
    for key, _, dimensions in [*gauges([CASE], COUNTS, True), *login_gauges([LOGINS], 6, True), *NEW]:
        for k, v in dimensions.items():
            sent.setdefault(key, {}).setdefault(k, set()).add(v)
    selector = query["metricSelector"]
    known = sent.get(selector.split(":")[0], {})
    assert selector.split(":")[0] in {k for k, _, _ in [*gauges([CASE], COUNTS, True), *login_gauges([LOGINS], 6, True), *NEW]}
    assert set(re.findall(r'"(\w+)"', "".join(re.findall(r"splitBy\(([^)]*)\)", selector)))) <= set(known)
    for k, v in re.findall(r'eq\("(\w+)","(\w+)"\)', selector):
        assert k in known and (k not in ("state", "kind") or v in known[k])
    assert selector.count("(") == selector.count(")")


def test_dashboard_tiles_do_not_overlap():
    boxes = [t["bounds"] for t in DASHBOARD["tiles"]]
    assert all(v % 38 == 0 for b in boxes for v in b.values())
    for a, b in combinations(boxes, 2):
        apart = a["left"] + a["width"] <= b["left"] or b["left"] + b["width"] <= a["left"]
        assert apart or a["top"] + a["height"] <= b["top"] or b["top"] + b["height"] <= a["top"]
