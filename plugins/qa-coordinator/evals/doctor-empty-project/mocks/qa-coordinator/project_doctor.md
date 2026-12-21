{
  "project_dir": ".",
  "test_dir": ".",
  "test_dir_exists": true,
  "instruction_file": null,
  "instruction_files": [],
  "run_dir": ".qa-coordinator-runs",
  "ok": false,
  "missing_required": [
    "instructions",
    "project-profile",
    "gate-commands",
    "model-policy"
  ],
  "missing_recommended": [
    "test-conventions",
    "skills-table",
    "boundaries",
    "sensitive-terms",
    "playwright-config",
    "env-example",
    "api-spec",
    "dual-review"
  ],
  "checks": [
    {
      "id": "instructions",
      "title": "Instruction file",
      "severity": "required",
      "status": "missing",
      "detail": "no AGENTS.md or CLAUDE.md in .",
      "fix": "run the qa-skills:pw-project-bootstrap skill, or write AGENTS.md in . with the sections Project profile, Gate commands, Test conventions, Skills, Boundaries"
    },
    {
      "id": "project-profile",
      "title": "Project profile section",
      "severity": "required",
      "status": "missing",
      "detail": "no instruction file",
      "fix": "add a \"## Project profile\" section to ./AGENTS.md with what is tested, environments, auth, test users and the API description"
    },
    {
      "id": "gate-commands",
      "title": "Gate commands section",
      "severity": "required",
      "status": "missing",
      "detail": "no instruction file",
      "fix": "add a \"## Gate commands\" section to ./AGENTS.md with the lint, typecheck and test commands in backticks or a fenced block"
    },
    {
      "id": "model-policy",
      "title": "Allowed model families",
      "severity": "required",
      "status": "missing",
      "detail": "./qa-coordinator.project.json does not exist",
      "fix": "add \"allowed_families\": [\"anthropic\",\"openai\"] to ./qa-coordinator.project.json"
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
      "status": "missing",
      "detail": "no instruction file",
      "fix": "add a \"## Test conventions\" section to ./AGENTS.md with layout, naming, fixtures, tags and test data rules"
    },
    {
      "id": "skills-table",
      "title": "Skills section",
      "severity": "recommended",
      "status": "missing",
      "detail": "no instruction file",
      "fix": "add a \"## Skills\" section to ./AGENTS.md with a table of which qa-skills:* skill handles which task"
    },
    {
      "id": "boundaries",
      "title": "Boundaries section",
      "severity": "recommended",
      "status": "missing",
      "detail": "no instruction file",
      "fix": "add a \"## Boundaries\" section to ./AGENTS.md with what agents must not edit, run or send"
    },
    {
      "id": "sensitive-terms",
      "title": "Project sensitive terms",
      "severity": "recommended",
      "status": "missing",
      "detail": "./qa-coordinator.project.json does not exist",
      "fix": "add \"sensitive_terms\": [\"<domain word>\"] to ./qa-coordinator.project.json with the words that need two reviewers, or [] when there are none"
    },
    {
      "id": "playwright-config",
      "title": "Playwright config",
      "severity": "recommended",
      "status": "missing",
      "detail": "no playwright.config.{ts,mts,js,mjs,cjs} in .",
      "fix": "add playwright.config.ts to ., or set test_dir in qa-coordinator.project.json to the folder that has it"
    },
    {
      "id": "env-example",
      "title": ".env.example",
      "severity": "recommended",
      "status": "missing",
      "detail": "no .env.example in .",
      "fix": "add ./.env.example listing the variables the tests read, without real values"
    },
    {
      "id": "api-spec",
      "title": "API description reference",
      "severity": "recommended",
      "status": "missing",
      "detail": "no instruction file",
      "fix": "name the OpenAPI or Swagger description (URL or file path) in the Project profile section of ./AGENTS.md"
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
