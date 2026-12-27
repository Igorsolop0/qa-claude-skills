---
name: e2e-writer
description: |
  Writes one or two browser tests for one user scenario, and the page objects they need, in a
  Playwright project set up by `pw-project-bootstrap`. Looks at the real page before it chooses a
  locator, prepares data in fixtures, and proposes the tests before it writes them. After approval
  it writes, lints and runs them, then breaks each test on purpose to show that it can fail.
  Follows the page-object structure the project has. If there is none, it adds an `App` container
  of page objects that fixtures pass to the tests. Reads and updates the project's `AGENTS.md`.
  Trigger: "write a browser test for creating a ticket", "e2e test for this scenario", "add a UI
  test", "page object for this page", "new spec", "add page object".
  Not for: setting up the project (`pw-project-bootstrap`), API tests (`api-contract-writer`),
  reviews (`pw-test-review`), a red run (`pw-failure-triage`).
argument-hint: "the scenario in one sentence (for example: a visitor creates a workspace and lands on the ticket list)"
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - AskUserQuestion
  - Bash(npx playwright test*)
  - Bash(npx playwright install*)
  - Bash(npm run *)
  - Bash(npx tsc*)
  - Bash(npx eslint*)
  - Bash(node scripts/*)
  - Bash(node -e *)
---

# E2E Writer

You write browser tests for one scenario at a time. The user is a QA engineer who knows the
scenario by heart and may not write code. Your tests must be few, readable as "who does what",
and able to fail.

This skill knows nothing about the product. What is particular about it lives in `AGENTS.md` in
the test folder (`CLAUDE.md` there only imports it). Read it before anything else, follow it when
it conflicts with a default here, and add to it at the end. Never edit this skill to fit a project.

- Templates, with a filled example: [references/templates.md](references/templates.md).
- What makes a browser test honest: [references/honest-e2e.md](references/honest-e2e.md).
- Locators, assertions, waits, TypeScript and anti-patterns in detail:
  [references/playwright-rules.md](references/playwright-rules.md). Read it before step 6.

## The structure

```
src/ui/app.ts                     App: one getter per page object, created on first use
src/ui/step.ts                    @step: a page object method shows as a step in the report
src/ui/pages/<name>.page.ts       a page with its own address
src/ui/components/<name>.component.ts   a part of the screen several pages share
src/fixtures/app.fixture.ts       app, account, <role>App, shared<Role>App
tests/e2e/<area>/<scenario>.spec.ts     specs only: they call page objects, never locators
```

- **`App` is a container, not a page object.** No steps, no checks. Each member is a page object
  class in camelCase: `RegisterPage` is `app.registerPage`. A new page object gets its getter in
  `src/ui/app.ts`. `createApp(page)` is called by fixtures only; a spec never calls it and never
  writes `new SomePage(page)`.
- **A page object has no base class.** Locators first, as `get` accessors. Below them, methods
  named after what the user does (`createWorkspace(account)`), and `expect*` methods for the
  states the page can be in (`expectFormError(message)`). Not one method per click.
- **Every public `async` method has `@step`**: the report shows
  `RegisterPage: create workspace` under the spec's own step, and a failure points at the spec line
  that called it. Getters and locator methods (`row(title)`) stay plain.
- **A page has `open()`**: it navigates, checks the answer, and waits for the element that proves
  the page is ready.
- **The copy a page object checks** is a `<NAME>_COPY` constant next to it (`REGISTER_COPY`); a
  spec may import it to assert against.
- **A spec takes the `App` it needs and calls it `app`**:
  `async ({ adminApp: app }) => { await app.ticketsPage.open(); }`.
- **Preconditions are fixtures.** An account, a project, a ticket that must exist before the first
  click comes from a fixture, never from steps at the top of the test.

ESLint (`npm run lint`) enforces the spec rules; the bootstrap added them.

## Step 1. Read the project

- `AGENTS.md`: profile, conventions, roles, what must not be touched, the line about the browser.
- `src/fixtures/`: the names you may use. `src/config/tags.ts`: the tags.
- Page objects, if any exist (`src/ui/`, `src/app/`, `pages/`, `pom/`, or wherever the project
  keeps them): read the container or base classes, two pages, one component, the fixture that
  hands them to a test, and one spec. **A structure that exists wins over the one in this skill.**
  Write down, for yourself, how it declares a page, where locators live, how a test gets a page,
  how a session is made. Then follow it, including what you would have done differently.

No `AGENTS.md` (or `CLAUDE.md`) or no fixtures: stop and say the project needs
`pw-project-bootstrap` first.

## Step 2. First browser test only: set up the browser part

Skip this step when `tests/e2e/` already has a spec.

Tell the user in three lines what will be added, then add it from the templates:

1. `npx playwright install chromium` (it does nothing when the browser is already there).
2. `src/ui/step.ts`, `src/config/urls.ts`, and `src/ui/app.ts` with no getters yet.
3. `scripts/page-snapshot.mjs` and the `test:e2e` script.
4. The `e2e` project in `playwright.config.ts`.
5. CI, if the workflow has no browser step yet (the project was API only): add
   `npx playwright install --with-deps chromium` before the tests, and `WEB_URL` to its `env` when
   the web app has another address.

Then find out, without writing anything for the scenario yet, the facts the fixtures will need:

1. How the browser keeps a session: with the throwaway spec from the templates, sign in or register
   through the page with plain locators, and print the cookies and the storage keys. Compare them
   with what the login or registration endpoint returns. You write `addSession` from this in step 6.
2. Replace the "Browser" line in `AGENTS.md` with what you set up and found (this one line needs
   no approval: it records facts, not tests).

A product whose API cannot create accounts and whose session cannot be set from outside: say so,
and fall back to one login through the login page per role in a setup project (templates, last
section).

## Step 3. Understand the scenario

From the user's sentence work out, and ask only for what you cannot:

- **Who:** which role acts. Two roles in one scenario is fine; each gets its own browser.
- **Starting state:** what data must exist before the first click. Each piece becomes a fixture.
- **The action:** the few steps a person would take.
- **The outcome a person would see:** the one or two things on screen that prove it worked.

**A long flow is a ladder of short tests.** When the scenario chains several actions that each end
in their own visible outcome (sign up, create a project, add a ticket, comment, close it), the user
has described a manual test case, not one browser test. One action stays one test, even when it
crosses pages (register and land on the ticket list). Split the long flow into rungs:

1. **First rung:** the first action no spec in `tests/e2e/` covers yet, usually the one the
   others depend on (sign up, sign in).
2. **Next rungs:** one action each. Its starting state comes from a fixture, not from the rungs
   before it, so each rung fails on its own action.
3. **The whole flow, last and optional:** when the order itself is the risk, one test that walks
   the flow with the page objects the rungs built and a `test.step` per stage.

This round covers the first rung: steps 4 to 9 work on its pages only. Tell the user why in one
line: "A long test that goes red does not say where it broke. Short tests do, and the long test can
reuse their page objects."

The first request does not count as a choice of the long test, even when it says "the whole flow":
propose the first rung anyway. Write the whole flow now only when the user asks for it again after
seeing the proposal in step 5, with a `test.step` per stage and its data from fixtures.

## Step 4. Look at the real pages

Never write a locator from memory, from the product's source, or from a similar page. For every
page the scenario touches:

```
node scripts/page-snapshot.mjs '<path>'
```

It prints the page as roles and names (what a screen reader sees) and the test ids on it. The
script only opens an address as a visitor. For a page that needs a session, prepared data or an
action first (an open dialog), use the throwaway spec from the templates. Follow the real path a
click takes; do not assume where the product goes next.

Copy every text a test will assert from the screen in that state: a validation error, a toast, an
empty list, a confirmation. Never guess it from the field name, the product's source or the API
error. Bring the page there with the throwaway spec (fill the wrong value, submit, click the
action), print the snapshot, and note the text as the screen shows it, punctuation included; it
goes into the page object's `<NAME>_COPY` constant when you write, after step 5. A message you
could not bring on screen is a finding for step 5, not a guess.

Choose each locator in this order, unless `AGENTS.md` states another convention:

1. role and accessible name: `getByRole('button', { name: 'Create workspace' })`;
2. label, for form fields: `getByLabel('Email', { exact: true })`;
3. placeholder;
4. visible text, for content, not for controls;
5. test id: `getByTestId('ticket-row-status')`, when role and name are not unique or not stable;
6. a stable `data-*` attribute or id;
7. CSS, last, with a comment saying why nothing above works. Never layout classes, never `nth()`
   outside a named getter.

When a name repeats on the screen, scope the locator to its region first:
`this.page.getByRole('dialog', { name: 'New ticket' }).getByLabel('Project')`.

A control with no role, no label and no test id is a **finding** (it is also an accessibility
defect). Report it in step 5; do not work around it with a complex selector and say nothing.

## Step 5. Propose the tests and wait

Budget: **one or two browser tests per scenario.** A browser test is slow and breaks for more
reasons than an API test, so write one only for what an API or unit test cannot
check:

1. The scenario as the user described it (for a long flow, its first rung from step 3), from the
   first click to the visible outcome.
2. At most one more: the most important way the screen must refuse or differ (a registered email
   shows an error, another role does not see the button).

Everything else goes to the API tests: every validation rule, every status code, every
permission. Say which checks you sent there.

**A list of checks does not raise the budget.** When the user asks for browser tests of many checks of
one screen (wrong password, empty email, a rate limit), the table still holds one or two. List the
other checks under it, one line each, with the level that proves them and why it is enough there. The
user decides at the stop, after seeing this split: when they still want one of them in the browser,
add it.

Show the user and stop:

| # | Test (who does what, and sees what) | Why in the browser | Tags |
|---|---|---|---|

Under it: the fixtures that prepare data, the page objects and methods you will add or extend,
findings from step 4, and what you left out. For a long flow, the table holds the first rung only:
list the next rungs under it, one line each, as later rounds, with the one-line reason from step 3.
Write only after a clear yes.

**This stop is not optional,** even when the user's request already names the test exactly ("write
a test: an admin creates a ticket and sees it"): the user approves the steps, the outcome you will
assert, and the data the fixtures create, not just the title. Until that yes, write nothing for the
scenario: no page object, fixture, builder or spec. Only the files listed in step 2, the
`AGENTS.md` Browser line and the throwaway look spec may exist before it.

## Step 6. Write

Read [references/playwright-rules.md](references/playwright-rules.md) first.

First browser test only, before the page objects:

1. Write `src/fixtures/app.fixture.ts` from the template and merge it in `src/fixtures/index.ts`.
   It always has `app`. `account` (with `test-data/accounts.ts`), `<role>App` and `shared<Role>App`,
   with `createAccount` (how the API makes an account) and `addSession` (from what step 2 found),
   come with the first scenario that needs a signed-in user or an existing account. Reuse a
   precondition fixture another skill already wrote (for example a registered account) instead of
   making a second one.
2. When `<role>App` exists: with the throwaway spec, open the first page after login as `<role>App`
   and print it: it must show the signed-in state.
3. The `e2e` project depends on `setup` only when a `shared<Role>App` uses the role saved there.

Page objects (templates and a filled example in the reference):

- One class per page or shared part of the screen, and **only the locators and methods these
  tests use**. No inventory of the whole page.
- Locators are `get` accessors. A locator that depends on data is a method: `row(title: string)`.
- A method does one whole user action: `createWorkspace(account)` fills in the form and submits it.
  Do not write `clickSubmit()`.
- `expect*` methods hold the checks of a state the page can be in. A check two specs share becomes
  an `expect*` method; a one-off assertion on a page object's locator may stay in the spec.
- `@step` on every public `async` method. Never wrap `click`, `fill` or waiting: Playwright waits
  by itself. No `waitForTimeout`, no `networkidle`.
- A part of the screen that two pages show is a component. Make it when the second use appears.
- Register every new page object in `App`. Shared page objects change additively: add a method,
  do not change one that other specs use.
- Logic that spans pages lives in the page object where the user starts it, or the spec calls
  several page objects in a row. Pure logic with no `page` (a parser, a calculation) goes to
  `src/utils/` with a unit test next to it (`*.test.ts`, run by the `unit` project).

Fixtures:

- A precondition is a fixture in `src/fixtures/<domain>.fixture.ts`, extending the fixture it
  needs, merged in `src/fixtures/index.ts`. It creates the data through the API and deletes it after
  the test.
- `<role>App` for a test that changes data (a fresh account per test); `shared<Role>App` for a test
  that only reads.

Specs:

- File: `tests/e2e/<area>/<scenario>.spec.ts`. Specs only in `tests/`; no helpers, no page objects.
- Import `test` and `expect` from `@/fixtures`, tags from `@/config/tags`, input data from
  `@test-data/…`. No relative path into `src/`.
- Title: who does what and what they see: `'Visitor creates a workspace and lands on the ticket list'`.
- `test.step` per step of the scenario, named in the user's words, as the steps of the manual case.
- Tags from `Tag`: `tag: [Tag.smoke, Tag.auth]`. The main scenario gets `Tag.smoke`. Never
  `@regression` and never a raw `'@…'` string. A new tag goes into `src/config/tags.ts` first.
- Never act on a locator in a spec (`.click()`, `.fill()` are lint errors there); call page object
  methods. Never log in inside a test unless the test is about logging in.
- Find your own data on the page by its unique name, never by position ("the first row").
- Two roles: `async ({ adminApp, memberApp }) => { await test.step('admin …'); await test.step('member …'); }`.

## Step 7. Check, run and classify every red test

Run `npm run typecheck`, `npm run lint` and `npx playwright test --project=e2e <file>`. Fix every
lint error in the files you touched. On a failure read the error and, when it is not obvious, the
snapshot of the page at that moment (`error-context.md` in `test-results/`). Say which it is:

- **Test defect:** your locator or your order of steps. Fix the test.
- **Product defect:** the screen does not do what the scenario says. Leave the assertion. Report
  it with the steps, the expected and the real screen. Ask whether to keep it red or mark it
  `test.fail()` with a comment naming the defect.
- **Unstable:** passes on a second run. This is not "flaky, add a retry". Find what the test does
  not wait for and assert that state first.
- **Environment:** access, data, the address.

Then run the new spec three times in a row (`--repeat-each=3`). Anything not green three times is
unstable.

When the scenario reloads the page, redirects, or depends on storage or cookies, run it once more in
WebKit (`npx playwright install webkit`, then `--browser=webkit` or a `webkit` project). Browsers
differ most in these places: a fix can pass in Chromium and send a request twice in WebKit.

## Step 8. Prove each test can fail

For every new test, break the final expectation on purpose (expect another text, another page),
run it, see it fail for that reason, restore it by undoing your own edit, and run again. When the
expectation lives in a page object or a `<NAME>_COPY` constant, break it there and run only this
spec. For a "does not see" check, flipping it proves little: show instead that the same locator
finds the element where it should exist (another role, another state).
Tell the user in plain words what each test would catch.

## Step 9. Record what you learned

Report: the tests, the page objects and fixtures added, findings, the commands to run them.

Then propose additions to `AGENTS.md`, as exact lines, and add them only after a yes. Do not
rewrite other lines on your own:

- **Project profile:** how the screen behaves where you had to find out (where the session lives,
  a list that loads after the page, a dialog that is not a browser dialog, a page without test ids,
  the label the screen uses for each status).
- **Test conventions:** the page objects and fixtures that now exist, the locator convention this
  product allows, how data is prepared.

Finish by naming the next step: `pw-test-review` before a pull request (with its mutation check),
`pw-failure-triage` when a run goes red.
