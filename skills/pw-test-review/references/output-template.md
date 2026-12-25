# Output template

Use this exact structure. Skip sections that have no findings.

```
# PW test review: <file or PR identifier>

## Critical (must fix)
- **Line N.** `<code snippet>`. <One sentence on the mechanism.>
  - Fix: `<one-line fix or code snippet>`

## High (strongly recommend)
- ... (same shape)

## Medium
- ...

## Low / nice-to-have
- ...

## What's good
- <1–3 short bullets on what the author should keep, for example uses `getByRole`, no `force: true`, asserts on visible state instead of network>

## Summary
<A verdict in 2–3 sentences, for example "ship after fixing Critical and High findings", "needs restructuring" or "only minor changes needed".>
```

## Behavioral notes for writing the review

- **Be specific.** Cite line numbers and quote the offending code. The author cannot check a finding without a line number.
- **Be brief in the "why".** One sentence per finding is the target. Write two when the mechanism is not obvious, and never more.
- **Don't invent problems.** If you can't honestly justify a finding by mechanism, drop it.
- **Multiple files.** Group findings by file. Top of the report is a one-line tally: `3 Critical, 5 High, 2 Medium across 4 files.`

## What this review is NOT

- Not a stylistic linter (variable names, import order, semicolons). Use the project's existing linter for that.
- Not a recommendation to rewrite working code just because a different pattern exists.
- Not a place to quote docs. Explain the **mechanism**. The reader is senior and needs the why.
- Not a place to say "this might be flaky" without a reason. Say what flake it'll cause and under what condition.
