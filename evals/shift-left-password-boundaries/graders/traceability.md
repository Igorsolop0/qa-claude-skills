---
type: llm
---

The reply is a test plan for a rule: a password of 8 to 100 characters is accepted, and anything
else gets `422 PASSWORD_LENGTH`.

PASS if the reply has a table or a list that goes through the rule condition by condition (too short,
within the limits, too long) and gives for each one the ids of the planned tests, or an existing test
with its file path. A test table with a column that names the acceptance criterion of each row does
not count by itself.

FAIL if the only mapping is one line per acceptance criterion, so that a reader cannot see which test
covers "too long" without searching the test tables.
