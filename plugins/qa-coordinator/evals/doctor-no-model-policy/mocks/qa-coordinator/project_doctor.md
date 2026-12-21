{
  "project_dir": ".",
  "test_dir": ".",
  "test_dir_exists": true,
  "test_dir_source": "project-root",
  "test_dir_candidates": [],
  "frameworks": [
    "playwright"
  ],
  "instruction_file": "./AGENTS.md",
  "instruction_files": [
    "./AGENTS.md",
    "./CLAUDE.md"
  ],
  "run_dir": ".qa-coordinator-runs",
  "connections": [
    {
      "profile": "gpt",
      "family": "openai",
      "connected": true,
      "allowed": null,
      "via": "codex-cli",
      "reason": null,
      "how_to_connect": []
    },
    {
      "profile": "gemini",
      "family": "google",
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "binary \"agy\" not found in PATH",
      "how_to_connect": [
        "install agy, then agy login",
        "install gemini, then gemini auth login",
        "call connect_model with provider \"gemini\" and paste the key in the page it opens (or export GEMINI_API_KEY=... before Claude Code starts)"
      ]
    },
    {
      "profile": "claude",
      "family": "anthropic",
      "connected": true,
      "allowed": null,
      "via": "claude-cli",
      "reason": null,
      "how_to_connect": []
    },
    {
      "profile": "deepseek",
      "family": "deepseek",
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "DEEPSEEK_API_KEY is not set",
      "how_to_connect": [
        "call connect_model with provider \"deepseek\" and paste the key in the page it opens (or export DEEPSEEK_API_KEY=... before Claude Code starts)"
      ]
    },
    {
      "profile": "glm",
      "family": "zhipu",
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "ZAI_API_KEY is not set",
      "how_to_connect": [
        "call connect_model with provider \"glm\" and paste the key in the page it opens (or export ZAI_API_KEY=... before Claude Code starts)"
      ]
    },
    {
      "profile": "openrouter",
      "family": null,
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "OPENROUTER_API_KEY is not set",
      "how_to_connect": [
        "call connect_model with provider \"openrouter\" and paste the key in the page it opens (or export OPENROUTER_API_KEY=... before Claude Code starts)"
      ]
    },
    {
      "profile": "xai",
      "family": "xai",
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "XAI_API_KEY is not set",
      "how_to_connect": [
        "call connect_model with provider \"xai\" and paste the key in the page it opens (or export XAI_API_KEY=... before Claude Code starts)"
      ]
    },
    {
      "profile": "opencode",
      "family": null,
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "binary \"opencode\" not found in PATH",
      "how_to_connect": [
        "install opencode, then opencode auth login"
      ]
    },
    {
      "profile": "ollama",
      "family": "local",
      "connected": false,
      "allowed": null,
      "via": null,
      "reason": "Ollama model \"qwen2.5-coder:14b\" is not pulled",
      "how_to_connect": [
        "start Ollama and run: ollama pull qwen2.5-coder:14b"
      ]
    }
  ],
  "gate_commands": {
    "source": "instruction-file",
    "file": "./AGENTS.md",
    "section": "Gate commands",
    "cwd": null,
    "package_manager": null,
    "commands": []
  },
  "review": {
    "state": "needs-consent",
    "families": [
      "anthropic",
      "openai"
    ],
    "consent": {
      "question": "Which model vendors may read this project's code for review?",
      "options": [
        {
          "family": "anthropic",
          "profiles": [
            "claude"
          ]
        },
        {
          "family": "openai",
          "profiles": [
            "gpt"
          ]
        }
      ],
      "write_to": "./qa-coordinator.project.json",
      "key": "allowed_families"
    },
    "note": "ask the user the consent question once, before the first ask_* call; nothing else waits for it"
  },
  "ok": true,
  "missing_required": [],
  "missing_recommended": [
    "model-policy",
    "dual-review"
  ],
  "checks": [
    {
      "id": "instructions",
      "title": "Instruction file",
      "severity": "recommended",
      "status": "ok",
      "detail": "found ./AGENTS.md, ./CLAUDE.md",
      "fix": null
    },
    {
      "id": "project-profile",
      "title": "Project profile section",
      "severity": "recommended",
      "status": "ok",
      "detail": "found \"## Project profile\" in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "gate-commands",
      "title": "Gate commands section",
      "severity": "recommended",
      "status": "ok",
      "detail": "found \"## Gate commands\" in ./AGENTS.md with commands",
      "fix": null
    },
    {
      "id": "model-policy",
      "title": "Allowed model families",
      "severity": "recommended",
      "status": "missing",
      "detail": "allowed_families is not set in ./qa-coordinator.project.json; work that stays in this session can start, and ask_* calls wait for the answer",
      "fix": "before the first ask_* call, ask the user once which model families may receive this project's code, then write their answer as \"allowed_families\" in ./qa-coordinator.project.json; connected now: anthropic, openai (connected does not mean allowed)"
    },
    {
      "id": "ready-profile",
      "title": "Ready model profile",
      "severity": "recommended",
      "status": "ok",
      "detail": "ready: gpt (openai), claude (anthropic)",
      "fix": null
    },
    {
      "id": "test-conventions",
      "title": "Test conventions section",
      "severity": "recommended",
      "status": "ok",
      "detail": "found \"## Test conventions\" in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "skills-table",
      "title": "Skills section",
      "severity": "recommended",
      "status": "ok",
      "detail": "found \"## Skills\" in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "boundaries",
      "title": "Boundaries section",
      "severity": "recommended",
      "status": "ok",
      "detail": "found \"## Boundaries\" in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "sensitive-terms",
      "title": "Project sensitive terms",
      "severity": "recommended",
      "status": "ok",
      "detail": "project terms: priority ticket",
      "fix": null
    },
    {
      "id": "playwright-config",
      "title": "Playwright config",
      "severity": "recommended",
      "status": "ok",
      "detail": "found ./playwright.config.ts",
      "fix": null
    },
    {
      "id": "env-example",
      "title": ".env.example",
      "severity": "recommended",
      "status": "ok",
      "detail": "found ./.env.example",
      "fix": null
    },
    {
      "id": "api-spec",
      "title": "API description reference",
      "severity": "recommended",
      "status": "ok",
      "detail": "OpenAPI or Swagger is mentioned in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "qa-skills",
      "title": "qa-skills plugin",
      "severity": "recommended",
      "status": "ok",
      "detail": "qa-skills@qa-claude-skills is listed in ~/.claude/plugins/installed_plugins.json",
      "fix": null
    },
    {
      "id": "dual-review",
      "title": "Two reviewer families for any author",
      "severity": "recommended",
      "status": "missing",
      "detail": "ready families: openai, anthropic; dual review works only when the author's model is from a third family; with an author from openai or anthropic only one independent reviewer remains",
      "fix": "make a profile of a third model family ready (coordinator_status lists the setup steps)"
    }
  ]
}
