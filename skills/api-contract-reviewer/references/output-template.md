# API Contract Reviewer: Output Template

Use this structure for every review report. Skip sections that have no findings.
Always include "What's good".

---

```
## What's good

- [A specific pattern to keep, for example "All happy-path tests use toMatchSchema()"]
- [Another one, for example "asProblemDetails() is used for every rejection of the claim service"]
- [Up to 4 bullets]

## Critical

### [C-number] [Short title] in `file.spec.ts:line`

**Code:**
```typescript
// exact snippet from the file
```

**Why it breaks:** [One sentence on the mechanism, not "the docs say so".]

**Fix:**
```typescript
// minimal corrected version
```

---
(repeat for each critical finding)

## High

### [H-number] [Short title] in `file.spec.ts:line`

**Code:**
```typescript
// snippet
```

**Why it breaks:** [One sentence on the mechanism.]

**Fix:**
```typescript
// minimal corrected version
```

---
(repeat)

## Medium

### [M-number] [Short title] in `file.spec.ts:line`

[Same format: code, why, fix]

## Low

### [L-number] [Short title] in `file.spec.ts:line`

[Same format: code, why, fix]
```

---

## Rules

- **Skip empty sections.** No "Medium: none found." Just omit the heading.
- **Always cite line numbers.** `order-status.spec.ts:67`, not "around line 67" or "in the claim test".
- **One sentence per "why".** Explain the mechanism. Say what actually goes wrong at runtime.
  Never write "this is a best practice" or "the docs recommend".
- **"What's good" is mandatory.** At least 2 bullets, so the author knows what to keep.
  Write "toMatchSchema() on all 200 responses", not "good test structure".
- **Severity is from anti-patterns.md**: don't escalate/downgrade without a reason stated.
- **No style findings.** Not naming, not formatting, not import order, not comment style.
  Only behavioral patterns that affect correctness, reliability, or isolation.
- **Don't fabricate.** If a category has zero findings after checking anti-patterns.md, omit it.
  Report only findings you verified in the code.
