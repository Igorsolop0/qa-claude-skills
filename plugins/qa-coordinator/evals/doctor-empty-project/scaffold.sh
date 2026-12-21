#!/bin/bash
set -euo pipefail
cp -R "$(cd "$(dirname "$0")" && pwd)/project/." .
