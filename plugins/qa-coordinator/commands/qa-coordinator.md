---
description: Run the QA coordinator. Find what the tests do not cover yet, then write and review the spec you pick.
argument-hint: "[what's not covered | spec to cover | bug to reproduce]"
---

Load the `qa-coordinator` skill and follow it.

When the request asks what is not covered, or names no spec, run the main flow: find the specs and
the existing API and E2E tests, list what is not covered at API level and at E2E level, and ask
which spec to cover first.

When the request already names a spec and a level, run write, review, cross-model check and fix
with the bundled skills.

Request: $ARGUMENTS
