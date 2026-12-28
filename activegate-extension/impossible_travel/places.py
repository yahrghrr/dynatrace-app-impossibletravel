"""Turns a country, region and city name into a point. Same behaviour as ui/app/model/places.ts."""

import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import NamedTuple

from .geo import haversine_km

HERE = Path(__file__).parent

# Names that IP location services use and the GeoNames main name does not. Folded, per country.
ALIASES = {
    "us|new york": "new york city", "us|washington d c": "washington", "us|saint louis": "st louis",
    "de|frankfurt": "frankfurt am main", "in|bangalore": "bengaluru", "in|bombay": "mumbai", "in|calcutta": "kolkata",
    "in|madras": "chennai", "in|gurgaon": "gurugram", "ua|kiev": "kyiv", "vn|saigon": "ho chi minh city",
    "vn|ha noi": "hanoi", "my|penang": "george town", "my|malacca": "malacca", "my|johor bharu": "johor bahru",
    "kr|soul": "seoul", "mx|ciudad de mexico": "mexico city", "br|sampa": "sao paulo", "pl|warszawa": "warsaw",
    "de|munchen": "munich", "de|koln": "cologne", "at|wien": "vienna", "it|milano": "milan", "it|roma": "rome",
    "ch|geneve": "geneva", "be|bruxelles": "brussels", "dk|kobenhavn": "copenhagen", "cz|praha": "prague",
    "pt|lisboa": "lisbon",
}


class Candidate(NamedTuple):
    region: str
    lat: float
    lon: float
    population: int


def fold(name: str) -> str:
    name = "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.category(c).startswith("M")).lower()
    for old, new in (("ø", "o"), ("ł", "l"), ("đ", "d"), ("ß", "ss"), ("æ", "ae")):
        name = name.replace(old, new)
    return "".join(c if unicodedata.category(c)[0] in "LN" else " " for c in name).strip()


def _squeeze(name: str) -> str:
    return re.sub(" +", " ", fold(name))


# Python has no country names, so scripts/write-extension-files.mjs exports the app's own list.
_CODES: dict[str, str] = json.loads((HERE / "countries.json").read_text("utf-8"))


def country_code(value: str | None) -> str | None:
    """Accepts a two-letter code or an English country name."""
    value = (value or "").strip()
    if re.fullmatch("[A-Za-z]{2}", value):
        return value.upper()
    return _CODES.get(_squeeze(value)) if value else None


def _settle(found: list[Candidate]) -> Candidate | None:
    """One of these, or all of them close together, is safe to use. Otherwise the name is ambiguous."""
    if len(found) < 2:
        return found[0] if found else None
    ranked = sorted(found, key=lambda c: -c.population)
    if all(haversine_km(ranked[0], c) <= 50 for c in ranked):
        return ranked[0]
    return ranked[0] if ranked[0].population >= 10 * ranked[1].population else None


class PlaceIndex:
    def __init__(self, path: Path = HERE / "places.tsv"):
        self._cities: dict[str, list[Candidate]] = defaultdict(list)
        self._regions: set[str] = set()
        self._known: dict[tuple, tuple[float, float] | None] = {}
        country = region = ""
        with path.open(encoding="utf-8") as lines:
            for line in lines:
                cells = line.rstrip("\n").split("\t")
                if len(cells) < 4:
                    continue
                # A line that starts with a tab repeats the country and region of the line before.
                if len(cells) == 6:
                    country, region = cells[0].lower(), _squeeze(cells[1])
                name, lat, lon, population = cells[-4:]
                self._cities[f"{country}|{_squeeze(name)}"].append(Candidate(region, float(lat), float(lon), int(population)))
                if region:
                    self._regions.add(f"{country}|{region}")

    def find(self, country: str, region: str | None, city: str | None) -> tuple[float, float] | None:
        key = (country, region, city)
        if key not in self._known:
            hit = self._find(country.lower(), region, city)
            self._known[key] = (hit.lat, hit.lon) if hit else None
        return self._known[key]

    def _find(self, country: str, region: str | None, city: str | None) -> Candidate | None:
        if not city:
            return None
        key = f"{country}|{_squeeze(city)}"
        found = self._cities.get(key) or self._cities.get(f"{country}|{ALIASES.get(key)}")
        if not found:
            return None
        folded = _squeeze(region) if region else ""
        if folded and f"{country}|{folded}" in self._regions:
            inside = [c for c in found if c.region == folded]
            if inside:
                return _settle(inside)
            # The region is real and has no such city. Trust the name only if it is unique in the country.
            return found[0] if len(found) == 1 else None
        return _settle(found)
