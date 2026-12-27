# Ihor's Claude Skills

Claude Code skills I use in my own QA work: planning tests, setting up a Playwright project, writing
and reviewing tests, and finding out why a run is red.

## About me

I'm Ihor Solopii, a Senior QA Engineer / QA Lead in Vienna, Austria. I have worked in software
testing for more than 10 years: 5 years on mobile (iOS / Android), 4+ on web, and 2+ on API and E2E
automation. I now work on risk-based test strategy, Playwright automation, and QA workflows where AI
agents follow a test-design method.

Each skill here comes from a problem I had at work and passed a 5-point checklist, described in
[`docs/how-i-build-skills.md`](docs/how-i-build-skills.md).

## Skills

### QA / Testing

| Skill | What it does |
|-------|--------------|
| [`qa-shift-left`](skills/qa-shift-left) | Designs a test plan before implementation. It scores the acceptance criteria, picks test-design techniques, and gives every scenario a level (unit, component, API contract, mocked E2E or live E2E) with a reason. It limits the number of live specs and ends with a verdict: `ready_to_implement`, `needs_refinement`, `partial` or `blocked`. |
| [`pw-project-bootstrap`](skills/pw-project-bootstrap) | Sets up a Playwright + TypeScript project from zero. It checks the machine, reads the repository, asks 3–4 short rounds of questions, shows a plan, and generates the project after you approve it. You get a config with one project per API domain, types and run-time schemas from OpenAPI, an API client, fixtures, a login setup per role, ESLint rules, one green health test, a CI workflow, and an `AGENTS.md`. |
| [`api-contract-writer`](skills/api-contract-writer) | Writes three to six API contract tests for one endpoint. It reads the API description, sends requests to the real endpoint, and waits for your approval before it writes. It decides for every red test whether the test, the product, the description or the environment is wrong, and breaks each new test on purpose to show that it can fail. |
| [`e2e-writer`](skills/e2e-writer) | Writes one or two browser tests for one user scenario, and the page objects they need. It looks at the real page before it chooses a locator, prepares data in fixtures, and waits for your approval before it writes. It runs each new test three times and breaks it on purpose to show that it can fail. |
| [`api-contract-reviewer`](skills/api-contract-reviewer) | Reviews Playwright API contract tests. It finds tests that pass when the product is broken, contract changes the tests do not notice, tests that depend on each other, leaked secrets, and calls through routes the project forbids. |
| [`pw-test-review`](skills/pw-test-review) | Reviews Playwright tests for patterns that make them flaky or let them pass when the product is broken, such as a loop over an empty list, a positional locator, or a substring check on money. It rates some findings higher when the test covers money. On request it runs a mutation check: it breaks one assertion at a time, checks that the test goes red, and restores the file byte for byte. |
| [`pw-failure-triage`](skills/pw-failure-triage) | Triages a red Playwright run. It reads the JSON report, the traces and the commits deployed since the last green run, and classifies each failure as `infra`, `test-drift`, `product-bug` or `flaky`. It fixes a failure only when the test is at fault, checks the fix with `--repeat-each=3`, and drafts issues for product bugs. |

`pw-pom-generator` is in [`drafts/`](drafts) until it follows the same structure.

### Which skill for which job

| Job | Skill |
|---|---|
| A new test project, from zero | `pw-project-bootstrap` |
| Tests for one API endpoint | `api-contract-writer` |
| A browser test for one scenario, with its page objects | `e2e-writer` |
| Review API tests before a pull request | `api-contract-reviewer` |
| Review browser tests, prove they can fail | `pw-test-review` |
| A red run: what broke and whose fault it is | `pw-failure-triage` |
| A test plan for a feature before it is built | `qa-shift-left` |

The bootstrap writes the same table into the project's `AGENTS.md`.

### The structure the skills build

```
AGENTS.md, CLAUDE.md (@AGENTS.md)   rules, product profile, skill routing
eslint.config.mjs                   the rules below, enforced by `npm run lint` and CI
src/api/                            HTTP clients
src/config/tags.ts                  Tag.smoke, Tag.<domain>: no raw tags, no @regression
src/fixtures/<domain>.fixture.ts    fixtures per domain, merged in index.ts into the one `test`
src/ui/app.ts                       App: one getter per page object (app.registerPage)
src/ui/pages/, src/ui/components/   page objects: locators, user-intent methods, expect* checks, @step
src/utils/                          pure functions with *.test.ts next to them
test-data/                          input data builders
tests/                              specs only: they import from @/fixtures and call page objects
```

### General skills, one profile per project

A skill written for one product does not work on the next one, because the response format, the login
and the folders are different. The skills here hold only what is true for every project: how the
agent works, the default structure, the naming, and the rules for a test that can fail. Everything
about your product goes into `AGENTS.md` inside the test folder. Cursor and Codex read that file
directly, and Claude Code reads it through a one-line `CLAUDE.md`. It has four parts:

- **Setup**: decisions from the bootstrap interview (where tests live, roles, login, environment).
- **Project profile**: error shape, statuses in use, limits, endpoints that must not be called, and
  business rules worth a test. Each line says where the fact came from.
- **Test conventions**: fixtures, file naming, data helpers, locator convention, page objects.
- **Skills**: which skill does which job.

Every skill reads that file first and follows it where it conflicts with a default. If the project
already has its own structure, the skill uses that structure. The skills that learn something about
the product propose new lines for the file at the end of a task. You do not need to edit the skill
files.

On a new project, start with `pw-project-bootstrap`. Then use `api-contract-writer` for each endpoint
and `e2e-writer` for each scenario, the two reviewers before a pull request, and `pw-failure-triage`
on every red run.

## Install

### As a Claude Code plugin (recommended)

The `qa-skills` plugin holds every skill above:

```bash
/plugin marketplace add Igorsolop0/qa-claude-skills
/plugin install qa-skills@qa-claude-skills
```

Inside a session, `/plugin install` first asks for the scope (choose **user** for every folder).
Then run `/reload-plugins` or restart Claude Code. The skills show as `/qa-skills:pw-project-bootstrap`,
`/qa-skills:e2e-writer` and so on. You can also describe the job ("set up a Playwright project") and
Claude picks the skill.

To install from a terminal, without opening Claude Code:

```bash
claude plugin marketplace add Igorsolop0/qa-claude-skills
claude plugin install qa-skills@qa-claude-skills
```

To update, run these commands, then `/reload-plugins` or restart Claude Code:

```bash
claude plugin marketplace update qa-claude-skills
claude plugin update qa-skills@qa-claude-skills
```

The update compares version numbers, so every change to the skills must raise the version in
`.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`.

### qa-coordinator: a separate repository

`qa-coordinator` has the same skills plus coverage-gap analysis and review by a second model. It is now
in [`Igorsolop0/qa-coordinator`](https://github.com/Igorsolop0/qa-coordinator). Install only one of the
two plugins, because with both installed every skill shows twice. If you installed `qa-coordinator`
from this marketplace, move it:

```bash
claude plugin uninstall qa-coordinator@qa-claude-skills
claude plugin marketplace add Igorsolop0/qa-coordinator
claude plugin install qa-coordinator@qa-coordinator-local
```

### As project-local skills

```bash
git clone https://github.com/Igorsolop0/qa-claude-skills.git
mkdir -p .claude/skills && cp -R qa-claude-skills/skills/* .claude/skills/
```

Run these commands from the test project's folder. Claude Code loads the skills the next time it starts
there.

## How I build skills

I start from a transcript or a real workflow and split it into single rules or techniques. Each
candidate skill then has to pass five tests: Repeat-test, Tribal-knowledge, Triggers, Output and
Maintenance. A candidate that passes gets a `SKILL.md`. One that fails stays a draft.

The full process is in [`docs/how-i-build-skills.md`](docs/how-i-build-skills.md).

### Behaviour evals

`evals/<case>/` holds behaviour checks for `claude plugin eval` (Claude Code 2.1.269 or later). Each
case has a prompt, a starting project that `scaffold.sh` copies in, and graders. After you change a
skill, run them from the repository root:

```bash
claude plugin eval ./evals --scaffold --no-publish --trust-plugin --ablation none
```

Each case runs a real headless session on your account and costs about as much as one skill run.
