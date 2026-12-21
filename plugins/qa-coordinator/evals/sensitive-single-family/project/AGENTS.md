# Tickets QA

## Project profile
- Product: Tickets, a small help-desk app. Users open tickets, agents answer them, admins close them.
- API: REST under `/api`, described by OpenAPI at `https://tickets.example.test/api/openapi.json`.
- Web app: `WEB_URL`; roles `user`, `agent`, `admin`. Test accounts come from `.env` (see `.env.example`).
- Errors: `{ code, message }`; assert `code`.
- Payments: a priority ticket is paid with a saved card through `POST /api/tickets/{id}/payments`; the card is charged once and the ticket moves to the priority queue.

## Gate commands
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Tests: `npm test`

## Test conventions
- Specs live in `tests/api/<area>/` and `tests/e2e/<area>/`; page objects in `src/pages/`.
- Data a test needs comes from a fixture that creates and deletes it.

## Skills
| Job | Skill |
|---|---|
| Tests for one API endpoint | `qa-skills:api-contract-writer` |
| A browser test for one scenario | `qa-skills:e2e-writer` |
| Review API tests | `qa-skills:api-contract-reviewer` |
| Review browser tests | `qa-skills:pw-test-review` |

## Boundaries
- Never call `POST /api/admin/reset`.
- Secrets live in `.env` only.
