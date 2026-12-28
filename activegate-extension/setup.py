from pathlib import Path

from setuptools import setup


def find_version() -> str:
    for line in (Path(__file__).parent / "extension" / "extension.yaml").read_text("utf-8").splitlines():
        if line.startswith("version:"):
            return line.split(":", 1)[1].strip().strip('"')
    raise ValueError("extension.yaml has no version")


setup(
    name="impossible_travel",
    version=find_version(),
    description="Finds impossible travel in Dynatrace user sessions",
    packages=["impossible_travel"],
    package_data={"impossible_travel": ["places.tsv", "countries.json"]},
    python_requires=">=3.10",
    install_requires=["dt-extensions-sdk", "certifi"],
    extras_require={"dev": ["dt-extensions-sdk[cli]", "pytest"]},
)
