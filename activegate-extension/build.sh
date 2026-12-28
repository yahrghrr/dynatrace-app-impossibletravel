#!/usr/bin/env bash
# Builds and signs the package. Usage: ./build.sh <folder with developer.pem> [--passphrase <its passphrase>]
set -euo pipefail
cd "$(dirname "$0")"
cp ../ui/assets/places.tsv impossible_travel/places.tsv
rm -rf dist build extension/lib
dt-sdk build . --private-key "$1/developer.pem" --python-version 3.10 --python-version 3.14 --target-directory dist "${@:2}"
