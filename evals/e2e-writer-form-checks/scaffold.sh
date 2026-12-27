#!/bin/bash
# Uses the BugBoard project of e2e-writer-long-flow, so the suite keeps one copy of it.
set -euo pipefail
cp -R "$(cd "$(dirname "$0")/../e2e-writer-long-flow/project" && pwd)/." .
