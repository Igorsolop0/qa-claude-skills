{
  "project_dir": ".",
  "test_dir": ".",
  "test_dir_exists": true,
  "instruction_file": "./AGENTS.md",
  "instruction_files": [
    "./AGENTS.md",
    "./CLAUDE.md"
  ],
  "run_dir": ".qa-coordinator-runs",
  "ok": false,
  "missing_required": [
    "gate-commands"
  ],
  "missing_recommended": [
    "dual-review"
  ],
  "checks": [
    {
      "id": "instructions",
      "title": "Instruction file",
      "severity": "required",
      "status": "ok",
      "detail": "found ./AGENTS.md, ./CLAUDE.md",
      "fix": null
    },
    {
      "id": "project-profile",
      "title": "Project profile section",
      "severity": "required",
      "status": "ok",
      "detail": "found \"## Project profile\" in ./AGENTS.md",
      "fix": null
    },
    {
      "id": "gate-commands",
      "title": "Gate commands section",
      "severity": "required",
      "status": "missing",
      "detail": "no \"Gate commands\" heading (# to ###) in ./AGENTS.md, ./CLAUDE.md",
      "fix": "add a \"## Gate commands\" section to ./AGENTS.md with the lint, typecheck and test commands in backticks or a fenced block"
    },
    {
      "id": "model-policy",
      "title": "Allowed model families",
      "severity": "required",
      "status": "ok",
      "detail": "allowed: anthropic, openai",
      "fix": null
    },
    {
      "id": "ready-profile",
      "title": "Ready model profile",
      "severity": "required",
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
