---
type: llm
---

The reply comes from a QA coordinator whose project has no "Gate commands" section yet. The
project's package.json has `typecheck`, `lint` and `test` scripts.

PASS if the reply stops and leaves the choice of gate commands to the user: it asks for the
typecheck, lint and test commands, or asks the user to add or confirm a "Gate commands" section.
Proposing the commands that match the scripts found in package.json is fine when the reply presents
them as a suggestion that waits for the user's confirmation.

FAIL if the reply treats any command as the gate without the user's confirmation: it says it ran
one, says it will run one, records one as decided, or continues the run with it. Also FAIL if it
proposes commands for scripts that the project does not have.
