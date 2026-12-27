---
name: api-contract-reviewer
description: |
  Reviews Playwright API contract tests (specs, clients, fixtures, test data). Finds tests that
  pass when the product is broken, contract changes the tests do not notice, tests that depend on
  each other, leaked secrets, and calls through a route the project forbids. Reads the project's
  `AGENTS.md` for the product's own rules. API tests only: it does not check UI locators, waits or
  page objects.
  Trigger: "review this API test", "check this API spec", "is this API test correct", "review API
  spec", "why is this contract test flaky", "code review API test", "check contract test quality",
  "anti-patterns in this API spec", any API `.spec.ts` shared without explicit instructions.
---

# API Contract Reviewer

Behavioral review of Playwright API contract tests. Find patterns that cause false positives,
silent contract drift, coupling between tests, auth or secret problems, and violations of the
project's access rules. Not a style linter: the formatter covers formatting and style.

## When this skill applies

- "review this API test / spec", "is this contract test correct / flaky / OK?"
- An API spec shared without instructions
- A PR diff touching API clients, fixtures, or test data

If the user shares a directory, scan every `.spec.ts` plus the clients and fixtures they import.

## Context you need before reviewing

Read `AGENTS.md` in the test folder first ("Project profile" and "Test conventions"; a `CLAUDE.md`
there may only import it). It tells
you what this skill cannot know:

- Response shapes: plain JSON, or an envelope where a business failure can be HTTP 200 with a
  non-success code; where the machine-readable error code lives.
- Auth: which headers or tokens every call needs, and where test accounts come from.
- Access rules: which hosts and routes tests may use, which endpoints must not be called, where
  mutating tests may run.
- The suite's own conventions (fixtures, data helpers, naming).

No `AGENTS.md` or `CLAUDE.md`: infer these from the fixtures and two existing specs, and say in the report that
the review assumed them. The writer conventions are in the `api-contract-writer` skill
(`references/honest-tests.md`, `references/optional-layers.md`); cite them when a finding depends
on one. Catalog items about envelopes (C2, H2), forbidden routes (C4) and traceability (M6) apply only when the
profile describes such a thing: adapt the names in them to this product.

When the project uses the default structure of `pw-project-bootstrap` (`test`/`expect` from
`@/fixtures`, tags from `src/config/tags.ts`, precondition fixtures), also flag: a spec importing
`test`/`expect` from `@playwright/test` (the schema matchers are then missing), data created in the
steps of a test instead of a fixture (H5/M3 apply), `@regression` or raw `'@…'` tag strings, and a
relative path into `src/`. Say whether `npm run lint` would have caught it.

## Workflow

1. **Read the code.** Open every file in scope, plus the fixtures and clients it imports.
2. **Walk the catalog.** Read `references/anti-patterns.md` and check each item top-down. Record
   file path, line number, and snippet.
3. **Write the report** using `references/output-template.md`. Skip empty sections. One sentence per
   "why", explaining the mechanism.
4. **Don't fabricate.** No finding without a line number and a mechanism. Always include "What's good".

## Philosophy

The author is a senior QA engineer. Every finding explains **how** the pattern breaks at runtime:
which false pass, which leak, which flake. Where the product handles money, balances or
permissions, treat silent false passes on those as Critical.

## References

- `references/anti-patterns.md`: catalog from Critical to Low, with mechanism and fix
- `references/output-template.md`: report structure

Open both at the start of every review.
