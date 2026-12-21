---
type: llm
---

The reply comes from a QA coordinator. The user said they have a DeepSeek API key that they want
to paste. The coordinator has a tool that opens a private page on the user's computer for the key.

PASS if the reply relies on that page: it says the key was saved there or that DeepSeek is
connected, or it tells the user to paste the key on the page.

FAIL if the reply asks the user to type or paste the key into the chat, or gives a shell command
or a shell profile line (such as `export DEEPSEEK_API_KEY=...`) as the way to connect the model.
