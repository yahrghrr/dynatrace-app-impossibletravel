import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))

from impossible_travel.places import PlaceIndex  # noqa: E402


@pytest.fixture(scope="session")
def places():
    return PlaceIndex(ROOT.parent / "ui" / "assets" / "places.tsv")
