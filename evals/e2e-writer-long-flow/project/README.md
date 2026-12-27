# BugBoard QA (Playwright)

Automated tests for https://bugboard.xyz: API and browser (Chromium).

## 1. First run

```
npm install
npx playwright install chromium
```

The `.env` file is hidden. Open it with `code .env` or from the file tree in your editor, not from
Finder. `BASE_URL`, `WEB_URL` and `OPENAPI_SOURCE` are already set there. No passwords are needed: the
tests register the `admin` user (with a private workspace) themselves, once per run.

## 2. Commands

| What | Command |
|---|---|
| All tests | `npm test` |
| API only | `npm run test:api` |
| One domain | `npx playwright test --project=api-health` (`api-<domain>` appears with the first test of the domain) |
| Smoke | `npm run test:smoke` |
| Unit tests for the utilities | `npm run test:unit` |
| Open the HTML report | `npm run report` |
| Type check | `npm run typecheck` |
| Style check (ESLint) | `npm run lint` |
| Update the types from OpenAPI | `npm run types:api` |

Put a project name with an asterisk in quotes: `--project="api-*"`.

## 3. How to read a red run

- The first line of the error is the cause.
- "did not run" means that `setup` failed: read its error first. The `api-health` project does not
  depend on `setup` and always runs.
- `Missing in .env: ...` names what you need to fill in.

## 4. Login problems

Delete the `.auth/` folder and run again. `admin` is then registered anew, and the old account
stays on the server (its email starts with `qa-pw-admin-`). Login has a rate limit (429): if you
hit it, wait a few seconds.

## 5. ESLint

It reads the code without running it and stops a change that breaks the rules in `eslint.config.mjs`
(no `waitForTimeout`, no clicks in specs, imports through `@/fixtures`). `npm run lint` shows the same
as CI.

## 6. CI

GitHub Actions (`.github/workflows/qa.yml`): a manual run with the `project` and `grep` fields
(`@smoke` by default) and a run on every push to `main` (all tests). No secrets are needed: the
addresses are written in the workflow, and the tests create the account themselves. The site is
public, so a hosted runner can reach it. The HTML report is kept as the `playwright-report` artifact
for 14 days.

## 7. Publishing to GitHub

```
gh auth login
gh repo create <name> --private --source . --push
```

The push starts the first CI run.

## 8. Next

Call `api-contract-writer` with an endpoint (for example `POST /auth/login`) or `e2e-writer` with a
scenario.
