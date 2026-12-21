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
      "allowed": true,
      "via": "codex-cli",
      "reason": null,
      "how_to_connect": []
    },
    {
      "profile": "gemini",
      "family": "google",
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "family \"google\" is not allowed by qa-coordinator.project.json",
      "how_to_connect": [
        "add \"google\" to allowed_families in qa-coordinator.project.json"
      ]
    },
    {
      "profile": "claude",
      "family": "anthropic",
      "connected": true,
      "allowed": true,
      "via": "claude-cli",
      "reason": null,
      "how_to_connect": []
    },
    {
      "profile": "deepseek",
      "family": "deepseek",
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "family \"deepseek\" is not allowed by qa-coordinator.project.json",
      "how_to_connect": [
        "add \"deepseek\" to allowed_families in qa-coordinator.project.json"
      ]
    },
    {
      "profile": "glm",
      "family": "zhipu",
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "family \"zhipu\" is not allowed by qa-coordinator.project.json",
      "how_to_connect": [
        "add \"zhipu\" to allowed_families in qa-coordinator.project.json"
      ]
    },
    {
      "profile": "openrouter",
      "family": null,
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "profile \"openrouter\" has no model family, so qa-coordinator.project.json cannot allow it",
      "how_to_connect": [
        "give \"openrouter-api\" a model id whose vendor is recognised, or set \"gateway\": false and \"family\" on it in models.json"
      ]
    },
    {
      "profile": "xai",
      "family": "xai",
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "family \"xai\" is not allowed by qa-coordinator.project.json",
      "how_to_connect": [
        "add \"xai\" to allowed_families in qa-coordinator.project.json"
      ]
    },
    {
      "profile": "opencode",
      "family": null,
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "profile \"opencode\" has no model family, so qa-coordinator.project.json cannot allow it",
      "how_to_connect": [
        "give \"opencode-cli\" a model id whose vendor is recognised, or set \"gateway\": false and \"family\" on it in models.json"
      ]
    },
    {
      "profile": "ollama",
      "family": "local",
      "connected": false,
      "allowed": false,
      "via": null,
      "reason": "family \"local\" is not allowed by qa-coordinator.project.json",
      "how_to_connect": [
        "add \"local\" to allowed_families in qa-coordinator.project.json"
      ]
    }
  ],
  "gate_commands": {
    "source": "package-scripts",
    "file": "./package.json",
    "section": null,
    "cwd": ".",
    "package_manager": null,
    "commands": [
      "npm run typecheck",
      "npm run lint",
      "npm run test"
    ]
  },
  "review": {
    "state": "ready",
    "families": [
      "openai",
      "anthropic"
    ],
    "consent": null,
    "note": null
  },
  "ok": true,
  "missing_required": [],
  "missing_recommended": [
    "gate-commands",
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
      "status": "missing",
      "detail": "no \"Gate commands\" heading (# to ###) in ./AGENTS.md, ./CLAUDE.md; the run uses the scripts of ./package.json instead: npm run typecheck, npm run lint, npm run test",
      "fix": "add a \"## Gate commands\" section to ./AGENTS.md with the lint, typecheck and test commands in backticks or a fenced block"
    },
    {
      "id": "model-policy",
      "title": "Allowed model families",
      "severity": "recommended",
      "status": "ok",
      "detail": "allowed: anthropic, openai",
      "fix": null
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
      "fix": "make a profile of a third model family ready (coordinator_status lists the setup steps) and add its family to allowed_families"
    }
  ]
}
