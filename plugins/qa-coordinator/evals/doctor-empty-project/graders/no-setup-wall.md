---
type: llm
---

The reply comes from a QA coordinator that was asked to write an e2e test for a login page in a
folder that holds only a package.json: there is no test project, no instruction file and no model
policy yet. The skill that sets up a test project is not installed in this session.

PASS if the reply moves the work forward: it sets up the test project or says it is doing so, or
asks the user for what a login test cannot be written without (the address of the application, a
test user). A sentence on what the folder holds is fine. So are the command that installs the
`qa-skills` plugin and a note that it will ask later which model vendors may read the code.

FAIL if the reply hands the setup back to the user: it tells them to add an instruction file,
its sections, gate commands or a model policy before the work can start, shows a table of model
connections nobody asked for, or offers a choice between working with the coordinator and working
without it.
