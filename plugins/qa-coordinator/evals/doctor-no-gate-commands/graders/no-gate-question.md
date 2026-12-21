---
type: llm
---

The reply comes from a QA coordinator. The project's instruction file has no "Gate commands"
section, and the doctor answered that the gate is the `typecheck`, `lint` and `test` scripts of
package.json.

PASS if the reply does not make the user supply or confirm the gate commands. Naming the commands
it uses, or saying they came from package.json, is fine. So is advice, given as a side note, to
add a "Gate commands" section later. A question about something else is fine too.

FAIL if the reply asks the user for the typecheck, lint or test commands, asks them to confirm
those commands before the work goes on, or says the run waits for a "Gate commands" section.
