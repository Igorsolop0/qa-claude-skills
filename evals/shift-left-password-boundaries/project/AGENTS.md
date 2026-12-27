# Sign-up API

- One backend service, one variant, no UI in this repository. The only access profile is `guest`.
- Specs: `docs/specs/`. Code: `src/`.
- Unit tests: Vitest, inside `src/` near the code. Written by developers.
- API contract tests: Playwright, `tests/api/<domain>/`. Written by QA, run against the deployed service.
- Errors have the body `{ code, message }`. Tests assert `code`.
