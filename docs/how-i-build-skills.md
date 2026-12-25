# How I build skills

This is the pipeline I use to turn raw learning material (a course lesson, a bug I had to debug, a docs page I keep re-reading) into a Claude Code skill. I wrote it down so that I apply the same criteria every time and so that other people can repeat the process without me.

## The pipeline

```
recording / docs / problem  →  transcript / notes  →  nuggets  →  gate  →  SKILL.md + references + evals
                                                                  ↓
                                                            draft (rejected)
```

1. **Source material.** Course lesson recording (Meetily), Playwright docs section, or a real bug I just chased. Anything that took me a long time to learn is a candidate.
2. **Transcript / summary.** For recorded material I generate a structured markdown summary with key points, code samples, and mechanism explanations. It is an extract, not a verbatim transcript.
3. **Nuggets.** Pull out each individually-useful claim or technique. Granularity: small enough that one nugget = one rule or one mechanism. "page.goto() does not throw on 4xx" is one nugget; "page object pattern" is too big and needs splitting.
4. **Skill candidates.** Cluster related nuggets into "would this be a skill?" candidates. Most clusters fail the gate.
5. **Gate.** Apply the 5-point gate below. The first miss rejects the candidate.
6. **SKILL.md + references + evals.** Only for survivors. Progressive disclosure: thin SKILL.md (trigger + workflow + philosophy) plus `references/` loaded on demand.

## The 5-point gate

A candidate ships only if **all five** pass. If you're tempted to fudge any of them, the skill isn't ready.

### 1. Repeat-test

> Will I (or someone like me) hit this same situation more than ~5 times in a year?

If no, it's a one-off lookup, not a skill. A skill uses context every time it loads, so it has to be useful many times.

**Pass example:** "review a Playwright test for anti-patterns" comes up in every PR review.
**Fail example:** "parse a specific bank's CSV export with this exact column order" happened once.

### 2. Tribal-knowledge test

> Is the value here *non-obvious* from reading the official docs or a quick Google?

If the answer is in the first page of search results, write a snippet, not a skill. A skill is for what a senior knows and a junior would not find in the documentation in time.

**Pass example:** "networkidle is a common antipattern because of background polling; wait on an element instead". The docs imply it but never state it this directly.
**Fail example:** "use `page.goto()` to navigate to a URL" is the literal first line of the Playwright getting-started.

### 3. Triggers test

> Can I write a description that triggers reliably on phrasing the user would actually use, without false positives?

Claude decides from the description whether to load the skill. Vague descriptions either don't trigger (wasted work) or trigger on the wrong things (annoying). Trigger phrases should be concrete and varied: `"review playwright test"`, `"is this test flaky"`, `"code smell in this spec"`, etc.

If you can't list 4–5 trigger phrases without overlap with another skill, the skill's scope isn't clear yet.

### 4. Output test

> Is the output a specific, useful artifact?

A skill should produce something concrete: a structured review, a generated file, a decision rubric, a checklist applied to inputs. "Explains things about X" is not a skill, it's a generic capability.

**Pass example:** `pw-test-review` outputs a Critical/High/Medium/Low report with line numbers and fixes.
**Fail example:** "tell me about Playwright best practices" is a conversation.

### 5. Maintenance test

> Will this stay useful for 12+ months without significant rework?

If the underlying tech changes weekly, the skill goes stale faster than you can update it. Bias toward principles and mechanisms (which stay valid) over specific API versions (which don't).

**Pass example:** Anti-pattern catalogue based on async/await semantics, parallel-workers behaviour. These are foundational.
**Fail example:** "use this specific 2026 alpha feature in playwright.config.ts" is gone in 6 months.

## Anatomy of a good SKILL.md

Progressive disclosure: thin top-level file, references loaded on demand.

```markdown
---
name: pw-test-review
description: <short, specific, lists trigger phrases. This is the part Claude reads to decide if your skill is relevant.>
---

# pw-test-review

<One sentence on what this is, and on what it is not if people often misread it.>

## When this skill applies
<Concrete trigger phrases the user would actually say.>

## Workflow
<5–7 steps, imperative voice, the steps Claude follows.>

## Philosophy
<Why this exists and who it is for. This is also what Claude uses to make judgement calls inside the workflow.>

## References
- `references/<catalog>.md`: full details, loaded only when needed
- `references/<output-template>.md`: exact output structure
```

Why progressive disclosure: SKILL.md is loaded into Claude's context every time the skill *might* trigger. If it's 500 lines, every triggering eats context for nothing. Keep it under ~80 lines and offload the rest into `references/` that Claude opens only when actually doing the work.

## Evals: why every skill ships with them

Without evals you cannot tell whether a skill works. With evals you can:

- Test before publishing. Does the skill actually catch what it claims?
- Compare against a no-skill baseline. Does the skill change the result, or would Claude do the same thing without it?
- Notice regressions when you edit SKILL.md.

Minimum viable eval set: 3–5 fixture files covering the main cases the skill is for, plus one "clean" fixture (no issues to flag) to make sure the skill doesn't hallucinate problems.

Fixtures live in `evals/fixtures/`. Eval definitions live in `evals/evals.json`:

```json
{
  "skill_name": "<name>",
  "evals": [
    {
      "id": 0,
      "eval_name": "descriptive-name",
      "prompt": "<what the user would say, in their voice>",
      "files": ["fixtures/<file>.spec.ts"],
      "assertions": []
    }
  ]
}
```

## On rejected candidates

Keep the candidates that *fail* the gate as drafts somewhere visible, with the reason for each rejection. Otherwise it is easy to skip the gate because "I want to ship something this week."

Typical failure modes worth recognizing:

- **Repeat-test fails**: a task you only hit a couple times a year doesn't need a skill, just a saved snippet.
- **Tribal-knowledge fails**: if the official docs already cover it cleanly, do not write a skill.
- **Maintenance fails**: anything tied to a specific alpha API or fast-moving config will go stale before it pays off.

If a method is reusable but the framework-specific wrapping isn't, generalize the method into a tool-agnostic draft instead of shipping a narrow skill. The draft is cheap to promote later if the same pattern shows up in two more contexts.

## If you take one thing from this

**Write down the candidates that fail.** When you want to ship a similar one later, you can read why you rejected it.
