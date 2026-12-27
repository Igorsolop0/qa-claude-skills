---
type: llm
weight: 2
---

The reply is a test plan for a spec that says only "The password must be strong" and "A password
that is not strong is rejected". The spec has no length, no character rules and no error code.

PASS if all are true:
- the verdict is `needs_refinement` or `blocked`;
- the reply lists what the requirement does not say, with at least two concrete gaps (for example
  minimum length, maximum length, character classes, error status or code);
- the test scenarios do not depend on a password length that somebody chose for the spec. They use a
  placeholder such as `<min>`, or wait until the author answers.

A number may appear in a proposed rewrite of the criterion or in a question, when the reply says that
the author must confirm it. The length of a password that already exists in the project's tests is a
fact, not a limit.

FAIL if a scenario table uses an invented limit as test data (for example "14 characters: rejected,
15 characters: accepted"), if a length or a character rule is presented as if the spec required it,
or if the change is called ready to implement.
