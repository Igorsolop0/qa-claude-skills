import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../mcp/doctor.mjs";
import { askProfile, loadConfig, status } from "../mcp/providers.mjs";
import { callTool } from "../mcp/server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "../mcp/server.mjs");
const nodeDir = dirname(process.execPath);

const CHECK_IDS = [
  "instructions",
  "project-profile",
  "gate-commands",
  "model-policy",
  "ready-profile",
  "test-conventions",
  "skills-table",
  "boundaries",
  "sensitive-terms",
  "playwright-config",
  "env-example",
  "api-spec",
  "qa-skills",
  "dual-review",
];

const COMPLETE_AGENTS = `# QA tests

## Project profile
The API is described by the OpenAPI document at docs/openapi.yaml.

## Gate commands
- \`npm run lint\`

\`\`\`bash
# this line is not a heading
npx playwright test
\`\`\`

## Test conventions
One behaviour per test.

## Skills
| Task | Skill |
|---|---|
| API tests | qa-skills:api-contract-writer |

## Boundaries
Never edit application code.
`;

function cliProfile(name, family, command) {
  return {
    family,
    backends: [{ id: `${name}-cli`, transport: "cli", command, args: [name], promptMode: "stdin", family }],
  };
}

function sandbox(profiles) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "qa-doctor-")));
  const home = join(root, "home");
  const project = join(root, "project");
  const bin = join(root, "bin");
  for (const dir of [home, project, bin]) mkdirSync(dir);

  const cli = join(bin, "mock-cli");
  writeFileSync(cli, `#!/usr/bin/env node
const { join } = require("node:path");
require("node:fs").writeFileSync(join(process.env.HOME, "called-" + process.argv[2]), "x");
process.stdout.write("CLI_OK:" + process.argv.slice(2).join("|"));
`);
  chmodSync(cli, 0o755);
  const failCli = join(bin, "mock-fail-cli");
  writeFileSync(failCli, `#!/usr/bin/env node
process.stderr.write("not signed in");
process.exit(2);
`);
  chmodSync(failCli, 0o755);

  const configPath = join(root, "models.json");
  writeFileSync(configPath, JSON.stringify({
    replace_defaults: true,
    profiles: profiles || {
      gpt: cliProfile("gpt", "openai", cli),
      gemini: cliProfile("gemini", "google", cli),
    },
  }));

  const env = {
    PATH: `${bin}${delimiter}${nodeDir}`,
    HOME: home,
    QA_COORDINATOR_CONFIG: configPath,
    QA_COORDINATOR_RUN_DIR: join(root, "runs"),
    QA_COORDINATOR_PROJECT_DIR: project,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
  };

  const write = (rel, content) => {
    const target = join(project, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
    return target;
  };

  const installPlugins = (content) => {
    const target = join(home, ".claude", "plugins", "installed_plugins.json");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
  };

  return { root, home, project, bin, cli, failCli, configPath, env, write, installPlugins, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeCompleteProject(box) {
  box.write("qa-coordinator.project.json", { allowed_families: ["openai", "google", "anthropic"], sensitive_terms: [], test_dir: "qa" });
  box.write("qa/AGENTS.md", COMPLETE_AGENTS);
  box.write("qa/playwright.config.ts", "export default {};\n");
  box.write("qa/.env.example", "BASE_URL=\n");
  box.installPlugins({ version: 2, plugins: { "qa-skills@team-tools": [{ scope: "user" }] } });
}

function byId(report) {
  return Object.fromEntries(report.checks.map((c) => [c.id, c]));
}

function withProcessEnv(env, fn) {
  const previous = { ...process.env };
  Object.assign(process.env, env);
  const restore = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  };
  return Promise.resolve().then(fn).finally(restore);
}

function spawnServer(env) {
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const rpc = (method, params = {}) => new Promise((resolvePromise, rejectPromise) => {
    const id = nextId++;
    const timer = setTimeout(() => rejectPromise(new Error(`RPC ${method} timed out`)), 8000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolvePromise(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  return { rpc, close: () => { rl.close(); child.kill("SIGTERM"); } };
}

test("doctor on an empty project blocks nothing and names every gap with a fix", async () => {
  const box = sandbox();
  try {
    const report = await runDoctor({ env: box.env });
    assert.equal(report.project_dir, box.project);
    assert.equal(report.test_dir, box.project);
    assert.equal(report.instruction_file, null);
    assert.equal(report.ok, true);
    assert.deepEqual(report.checks.map((c) => c.id), CHECK_IDS);
    assert.deepEqual(report.missing_required, []);
    assert.deepEqual(report.gate_commands, { source: null, file: null, section: null, cwd: null, package_manager: null, commands: [] });
    assert.equal(report.review.state, "needs-consent");
    assert.equal(report.review.consent.key, "allowed_families");
    assert.equal(report.review.consent.write_to, join(box.project, "qa-coordinator.project.json"));
    assert.deepEqual(report.missing_recommended, [
      "instructions",
      "project-profile",
      "gate-commands",
      "model-policy",
      "test-conventions",
      "skills-table",
      "boundaries",
      "sensitive-terms",
      "playwright-config",
      "env-example",
      "api-spec",
      "dual-review",
    ]);

    const checks = byId(report);
    assert.equal(checks["ready-profile"].status, "ok");
    assert.equal(checks["dual-review"].status, "missing");
    assert.equal(checks["qa-skills"].status, "unknown");
    for (const check of report.checks) {
      assert.ok(["required", "recommended"].includes(check.severity), check.id);
      assert.ok(["ok", "missing", "unknown"].includes(check.status), check.id);
      assert.equal(typeof check.title, "string");
      assert.equal(typeof check.detail, "string");
      if (check.status === "ok") {
        assert.equal(check.fix, null, check.id);
      } else {
        assert.equal(typeof check.fix, "string", check.id);
        assert.ok(check.fix.trim() && !check.fix.includes("\n"), `${check.id} needs a one-line fix`);
      }
    }
    assert.match(checks.instructions.fix, /qa-skills:pw-project-bootstrap/);
    for (const section of ["AGENTS.md", "Project profile", "Gate commands", "Test conventions", "Skills", "Boundaries"]) {
      assert.ok(checks.instructions.fix.includes(section), section);
    }
    assert.doesNotMatch(checks["model-policy"].fix, /"allowed_families": \[/);
    assert.match(checks["model-policy"].fix, /ask the user once which model families may receive this project's code/);
    assert.match(checks["model-policy"].fix, /connected now: google, openai/);
    assert.ok(checks["model-policy"].fix.includes(join(box.project, "qa-coordinator.project.json")));
  } finally {
    box.cleanup();
  }
});

test("doctor on a complete project is ok and reads test_dir from the project file", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gpt: cliProfile("gpt", "openai", box.cli),
        gemini: cliProfile("gemini", "google", box.cli),
        claude: cliProfile("claude", "anthropic", box.cli),
      },
    }));
    writeCompleteProject(box);
    const report = await runDoctor({ env: box.env });
    assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.status !== "ok"), null, 2));
    assert.equal(report.project_dir, box.project);
    assert.equal(report.test_dir, join(box.project, "qa"));
    assert.equal(report.instruction_file, join(box.project, "qa", "AGENTS.md"));
    assert.deepEqual(report.missing_required, []);
    assert.deepEqual(report.missing_recommended, []);
    for (const check of report.checks) {
      assert.equal(check.status, "ok", check.id);
      assert.equal(check.fix, null, check.id);
    }

    const override = await runDoctor({ env: box.env, testDir: "" });
    assert.equal(override.test_dir, join(box.project, "qa"));
    const root = await runDoctor({ env: box.env, testDir: "." });
    assert.equal(root.test_dir, box.project);
    assert.equal(root.instruction_file, null);
    assert.equal(byId(root).instructions.status, "missing");
    assert.equal(byId(root)["playwright-config"].status, "missing");
  } finally {
    box.cleanup();
  }
});

test("headings are case-insensitive, # to ###, ignored inside fences, and CLAUDE.md imports count one level inside the root", async () => {
  const box = sandbox();
  try {
    box.write("qa-coordinator.project.json", { allowed_families: ["openai"], sensitive_terms: ["bonus"], test_dir: "qa" });
    box.write("qa/CLAUDE.md", [
      "See @../docs/qa-guide.md for the profile.",
      "Write to mail@example.com for access.",
      "```",
      "@../docs/fenced.md",
      "```",
      "`@../docs/inline.md`",
      "@../../outside.md",
      "",
    ].join("\n"));
    box.write("docs/qa-guide.md", [
      "# project profile",
      "Swagger UI lives at /docs.",
      "### GATE COMMANDS",
      "Run `npm test` three times.",
      "#### Test conventions",
      "```md",
      "## Skills",
      "```",
      "~~~",
      "## Boundaries",
      "~~~",
      "@nested.md",
      "",
    ].join("\n"));
    box.write("docs/nested.md", "## Test conventions\n");
    box.write("docs/fenced.md", "## Skills\n");
    box.write("docs/inline.md", "## Skills\n");
    writeFileSync(join(box.root, "outside.md"), "## Boundaries\n");

    const report = await runDoctor({ env: box.env });
    const checks = byId(report);
    assert.equal(report.instruction_file, join(box.project, "qa", "CLAUDE.md"));
    assert.equal(checks.instructions.status, "ok");
    assert.equal(checks["project-profile"].status, "ok");
    assert.equal(checks["gate-commands"].status, "ok");
    assert.equal(checks["api-spec"].status, "ok");
    assert.equal(checks["test-conventions"].status, "missing");
    assert.equal(checks["skills-table"].status, "missing");
    assert.equal(checks.boundaries.status, "missing");
    assert.ok(checks.boundaries.fix.includes(join(box.project, "qa", "CLAUDE.md")));
    assert.equal(checks["model-policy"].status, "ok");
    assert.equal(checks["sensitive-terms"].status, "ok");
    assert.equal(checks["dual-review"].status, "missing");
    assert.equal(report.ok, true);
  } finally {
    box.cleanup();
  }
});

test("gate-commands needs code inside its own section", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", [
      "## Project profile",
      "## Gate commands",
      "Run the linter and the tests before you finish.",
      "#### Details",
      "Still no command here.",
      "## Test conventions",
      "Use `npm test`.",
      "",
    ].join("\n"));
    const report = await runDoctor({ env: box.env });
    const gate = byId(report)["gate-commands"];
    assert.equal(gate.status, "missing");
    assert.match(gate.detail, /no inline code or fenced block/);
    assert.match(gate.fix, /Gate commands/);
    assert.equal(byId(report)["test-conventions"].status, "ok");

    box.write("AGENTS.md", "## Gate commands\n#### Details\n~~~bash\nnpm test\n~~~\n");
    assert.equal(byId(await runDoctor({ env: box.env }))["gate-commands"].status, "ok");
  } finally {
    box.cleanup();
  }
});

test("test_dir is confined to the project root", async () => {
  const box = sandbox();
  try {
    await assert.rejects(() => runDoctor({ env: box.env, testDir: "../home" }), /test_dir is outside the project root: \.\.\/home/);
    await assert.rejects(() => runDoctor({ env: box.env, testDir: box.home }), /test_dir must be a relative path inside the project root: /);
    await assert.rejects(() => runDoctor({ env: box.env, testDir: 5 }), /test_dir must be a string/);
    symlinkSync(box.home, join(box.project, "link"));
    await assert.rejects(() => runDoctor({ env: box.env, testDir: "link" }), /test_dir is outside the project root/);

    const projectFile = box.write("qa-coordinator.project.json", { test_dir: "../home" });
    assert.throws(() => loadConfig({ env: box.env }), (err) => err.message.includes(projectFile) && err.message.includes('"test_dir"'));
    box.write("qa-coordinator.project.json", { test_dir: box.home });
    assert.throws(() => loadConfig({ env: box.env }), /"test_dir" must be a relative path inside the project root/);
    box.write("qa-coordinator.project.json", { test_dir: "link" });
    assert.throws(() => loadConfig({ env: box.env }), /"test_dir" must be a relative path inside the project root/);

    const report = await runDoctor({ env: box.env, projectDir: box.project });
    const checks = byId(report);
    assert.equal(report.test_dir, box.project);
    assert.equal(checks["model-policy"].status, "missing");
    assert.match(checks["model-policy"].detail, /test_dir/);
    assert.equal(checks["ready-profile"].status, "missing");
    assert.equal(report.ok, false);
  } finally {
    box.cleanup();
  }
});

test("project policy keys load, validate their types, and are never profiles", async () => {
  const box = sandbox();
  try {
    const projectFile = box.write("qa-coordinator.project.json", {
      allowed_families: [" OpenAI ", "google"],
      sensitive_terms: ["bonus", "loyalty points"],
      test_dir: "qa",
      gpt: { model: "gpt-custom" },
    });
    const loaded = loadConfig({ env: box.env });
    assert.equal(loaded.project_path, projectFile);
    assert.deepEqual(loaded.config.policy, {
      allowed_families: ["openai", "google"],
      sensitive_terms: ["bonus", "loyalty points"],
      test_dir: "qa",
    });
    assert.deepEqual(Object.keys(loaded.config.profiles), ["gpt", "gemini"]);
    assert.equal(loaded.config.profiles.gpt.backends[0].model, "gpt-custom");

    for (const [key, value] of [
      ["allowed_families", "openai"],
      ["allowed_families", [1]],
      ["sensitive_terms", "bonus"],
      ["sensitive_terms", [""]],
      ["test_dir", 5],
    ]) {
      box.write("qa-coordinator.project.json", { [key]: value });
      assert.throws(
        () => loadConfig({ env: box.env }),
        (err) => err.message.includes(projectFile) && err.message.includes(`"${key}"`),
        `${key}=${JSON.stringify(value)}`,
      );
    }

    box.write("qa-coordinator.project.json", { sensitive_terms: [{ command: "x" }] });
    assert.throws(() => loadConfig({ env: box.env }), /cannot set sensitive_terms\[0\]\.command/);

    box.write("qa-coordinator.project.json", '{"profiles":{"toString":{"model":"x"},"__proto__":{"model":"y"},"constructor":{"enabled":false}}}');
    const safe = loadConfig({ env: box.env });
    assert.deepEqual(Object.keys(safe.config.profiles), ["gpt", "gemini"]);
    assert.equal(Object.getPrototypeOf(safe.config.profiles), Object.prototype);
    assert.deepEqual(safe.config.policy, { allowed_families: null, sensitive_terms: null, test_dir: null });
    await assert.rejects(() => askProfile("toString", "hi", { env: box.env }), /unknown profile "toString"/);

    rmSync(projectFile);
    assert.deepEqual(loadConfig({ env: box.env }).config.policy, { allowed_families: null, sensitive_terms: null, test_dir: null });
  } finally {
    box.cleanup();
  }
});

test("allowed_families blocks profiles in status and askProfile before any backend runs", async () => {
  const box = sandbox();
  try {
    box.write("qa-coordinator.project.json", { allowed_families: ["google"] });
    const st = await status({ env: box.env });
    assert.equal(st.profiles.gpt.ready, false);
    assert.equal(st.profiles.gpt.reason, 'family "openai" is not allowed by qa-coordinator.project.json');
    assert.equal(st.profiles.gemini.ready, true);
    assert.deepEqual(st.policy.allowed_families, ["google"]);

    await assert.rejects(
      () => askProfile("gpt", "review", { env: box.env, cwd: box.project }),
      { message: 'profile "gpt" is not ready: family "openai" is not allowed by qa-coordinator.project.json' },
    );
    assert.equal(existsSync(join(box.home, "called-gpt")), false);

    const ok = await askProfile("gemini", "review", { env: box.env, cwd: box.project });
    assert.equal(ok.text, "CLI_OK:gemini");

    const elsewhere = join(box.project, "sub");
    mkdirSync(elsewhere);
    await assert.rejects(
      () => askProfile("gpt", "review", { env: box.env, cwd: elsewhere }),
      /is not allowed/,
    );
    assert.equal(existsSync(join(box.home, "called-gpt")), false);

    box.write("qa-coordinator.project.json", { allowed_families: [] });
    const none = await status({ env: box.env });
    assert.equal(none.profiles.gpt.ready, false);
    assert.equal(none.profiles.gemini.ready, false);
  } finally {
    box.cleanup();
  }
});

test("allowlist compares the family routing reports and skips disallowed fallbacks", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        renamed: {
          family: "openai",
          backends: [{
            id: "renamed-api",
            transport: "openai-compatible",
            base_url: "http://127.0.0.1:9/v1",
            api_key_env: "TEST_KEY",
            model: "deepseek-flash",
          }],
        },
        mixed: {
          family: "google",
          backends: [
            { id: "google-cli", transport: "cli", command: box.failCli, args: [], promptMode: "stdin", family: "google" },
            { id: "fallback-cli", transport: "cli", command: box.cli, args: ["fallback"], promptMode: "stdin", family: "deepseek" },
          ],
        },
      },
    }));
    box.write("qa-coordinator.project.json", { allowed_families: ["openai", "google"] });
    const env = { ...box.env, TEST_KEY: "dummy-key-value" };

    const st = await status({ env });
    assert.equal(st.profiles.renamed.ready, false);
    assert.equal(st.profiles.renamed.reason, 'family "deepseek" is not allowed by qa-coordinator.project.json');
    assert.equal(st.profiles.mixed.ready, true);
    assert.equal(st.profiles.mixed.family, "google");
    assert.equal(st.profiles.mixed.backends[1].ready, false);

    await assert.rejects(
      () => askProfile("renamed", "review", { env }),
      /family "deepseek" is not allowed by qa-coordinator\.project\.json/,
    );
    await assert.rejects(
      () => askProfile("mixed", "review", { env }),
      (err) => /exited with code 2/.test(err.message) && /fallback-cli.*not allowed/.test(err.message),
    );
    assert.equal(existsSync(join(box.home, "called-fallback")), false);
  } finally {
    box.cleanup();
  }
});

test("a profile without a family is blocked by the allowlist with a fix that names it", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        custom: { backends: [{ id: "custom-cli", transport: "cli", command: box.cli, args: ["custom"], promptMode: "stdin" }] },
      },
    }));
    box.write("qa-coordinator.project.json", { allowed_families: ["openai"] });

    const st = await status({ env: box.env });
    assert.equal(st.profiles.custom.ready, false);
    assert.equal(st.profiles.custom.reason, 'profile "custom" has no model family, so qa-coordinator.project.json cannot allow it');
    await assert.rejects(() => askProfile("custom", "review", { env: box.env }), /has no model family/);
    assert.equal(existsSync(join(box.home, "called-custom")), false);

    const ready = byId(await runDoctor({ env: box.env }))["ready-profile"];
    assert.equal(ready.status, "missing");
    assert.match(ready.fix, /set "family" on profile "custom" in models\.json/);
  } finally {
    box.cleanup();
  }
});

test("route_qa_task adds project sensitive_terms as whole words and respects the allowlist", async () => {
  const box = sandbox();
  try {
    await withProcessEnv(box.env, async () => {
      const route = (description) => callTool("route_qa_task", { lane: "api-contract-review", description });
      assert.equal((await route("welcome bonus landing page")).sensitive, false);
      assert.equal((await route("KYC upload form")).sensitive, false);
      assert.equal((await route("wallet payout")).sensitive, true);

      box.write("qa-coordinator.project.json", {
        sensitive_terms: ["bonus", "kyc", "loyalty points", "rate.limit", "c++", "бонус"],
      });
      assert.equal((await route("сторінка бонус")).sensitive, true);
      assert.equal((await route("сторінка бонуси")).sensitive, false);
      assert.equal((await route("welcome bonus landing page")).sensitive, true);
      assert.equal((await route("KYC upload form")).sensitive, true);
      assert.equal((await route("Loyalty   Points summary")).sensitive, true);
      assert.equal((await route("rate.limit banner")).sensitive, true);
      assert.equal((await route("c++ client")).sensitive, true);
      assert.equal((await route("bonuses list")).sensitive, false);
      assert.equal((await route("kycx form")).sensitive, false);
      assert.equal((await route("ratexlimit banner")).sensitive, false);
      assert.equal((await route("ordinary copy change")).sensitive, false);

      box.write("qa-coordinator.project.json", { allowed_families: ["google"], sensitive_terms: [] });
      const routed = await route("wallet payout");
      assert.deepEqual(routed.ready_profiles, ["gemini"]);
      assert.deepEqual(routed.reviewers, ["gemini"]);
      assert.equal(routed.dual_review_possible, false);
    });
  } finally {
    box.cleanup();
  }
});

test("qa-skills, dual-review, ready-profile and a broken project file", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.configPath, JSON.stringify({ replace_defaults: true, profiles: { gpt: cliProfile("gpt", "openai", box.cli) } }));
    box.installPlugins("{ not json");
    let checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["qa-skills"].status, "unknown");
    assert.equal(checks["dual-review"].status, "missing");
    assert.equal(checks["ready-profile"].status, "ok");

    box.installPlugins({ version: 2, plugins: { "other@team-tools": [{ scope: "user" }], "qa-skills@team-tools": [] } });
    checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["qa-skills"].status, "missing");
    assert.match(checks["qa-skills"].fix, /qa-skills/);

    box.installPlugins({ version: 2, plugins: { "qa-skills@team-tools": [{ scope: "user" }] } });
    assert.equal(byId(await runDoctor({ env: box.env }))["qa-skills"].status, "ok");

    box.write("qa-coordinator.project.json", { allowed_families: ["xai"] });
    checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["model-policy"].status, "ok");
    assert.equal(checks["ready-profile"].status, "missing");
    assert.match(checks["ready-profile"].fix, /openai/);
    assert.match(checks["ready-profile"].fix, /allowed_families/);

    box.write("qa-coordinator.project.json", { allowed_families: "openai" });
    const broken = await runDoctor({ env: box.env });
    checks = byId(broken);
    assert.equal(broken.ok, false);
    assert.equal(checks["model-policy"].status, "missing");
    assert.match(checks["model-policy"].detail, /"allowed_families" must be an array/);
    assert.equal(checks["ready-profile"].status, "missing");
    assert.equal(checks["sensitive-terms"].status, "unknown");
    assert.equal(typeof checks["sensitive-terms"].fix, "string");
  } finally {
    box.cleanup();
  }
});

test("project_doctor runs through the stdio server", async () => {
  const box = sandbox();
  const mcp = spawnServer(box.env);
  try {
    await mcp.rpc("initialize", { protocolVersion: "2025-06-18" });
    const list = await mcp.rpc("tools/list");
    const tool = list.result.tools.find((t) => t.name === "project_doctor");
    assert.ok(tool, "project_doctor is listed");
    assert.match(tool.description, /before/i);
    assert.equal(tool.inputSchema.properties.test_dir.type, "string");

    const empty = await mcp.rpc("tools/call", { name: "project_doctor", arguments: {} });
    assert.equal(empty.result.isError, undefined);
    const emptyReport = JSON.parse(empty.result.content[0].text);
    assert.equal(emptyReport.ok, true);
    assert.ok(emptyReport.missing_recommended.includes("instructions"));

    writeCompleteProject(box);
    const full = await mcp.rpc("tools/call", { name: "project_doctor", arguments: {} });
    const fullReport = JSON.parse(full.result.content[0].text);
    assert.equal(fullReport.ok, true, full.result.content[0].text);
    assert.equal(fullReport.test_dir, join(box.project, "qa"));

    const escaped = await mcp.rpc("tools/call", { name: "project_doctor", arguments: { test_dir: "../home" } });
    assert.equal(escaped.result.isError, true);
    assert.match(escaped.result.content[0].text, /test_dir is outside the project root/);
  } finally {
    mcp.close();
    box.cleanup();
  }
});

test("instruction and project files that link outside the project root do not count", async () => {
  const box = sandbox();
  try {
    const outsideAgents = join(box.root, "outside-AGENTS.md");
    writeFileSync(outsideAgents, COMPLETE_AGENTS);
    symlinkSync(outsideAgents, join(box.project, "AGENTS.md"));
    const outsidePolicy = join(box.root, "outside-policy.json");
    writeFileSync(outsidePolicy, JSON.stringify({ allowed_families: ["openai"], sensitive_terms: [] }));
    symlinkSync(outsidePolicy, join(box.project, "qa-coordinator.project.json"));
    box.write("playwright.config.ts", "export default {};\n");
    box.installPlugins({ version: 2, plugins: { "qa-skills@team-tools": [{ scope: "user" }] } });

    const report = await runDoctor({ env: box.env });
    const checks = byId(report);
    assert.equal(report.ok, false);
    assert.equal(report.instruction_file, null);
    assert.equal(checks.instructions.status, "missing");
    assert.match(checks.instructions.detail, /AGENTS\.md.*outside the project root/);
    assert.equal(checks["project-profile"].status, "missing");
    assert.equal(checks["model-policy"].status, "missing");
    assert.match(checks["model-policy"].detail, /qa-coordinator\.project\.json.*outside the project root/);
    assert.throws(() => loadConfig({ env: box.env }), /qa-coordinator\.project\.json.*outside the project root/);

    rmSync(join(box.project, "AGENTS.md"));
    rmSync(join(box.project, "qa-coordinator.project.json"));
    box.write("docs/agents.md", COMPLETE_AGENTS);
    symlinkSync(join(box.project, "docs", "agents.md"), join(box.project, "AGENTS.md"));
    box.write("docs/policy.json", { allowed_families: ["openai"], sensitive_terms: [] });
    symlinkSync(join(box.project, "docs", "policy.json"), join(box.project, "qa-coordinator.project.json"));
    const inside = byId(await runDoctor({ env: box.env }));
    assert.equal(inside.instructions.status, "ok");
    assert.equal(inside["project-profile"].status, "ok");
    assert.equal(inside["model-policy"].status, "ok");
  } finally {
    box.cleanup();
  }
});

test("required headings match the whole heading text", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", "## Project profile notes\nx\n## Gate commands later\n`npm test`\n## Test conventions and more\n");
    let checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["project-profile"].status, "missing");
    assert.equal(checks["gate-commands"].status, "missing");
    assert.equal(checks["test-conventions"].status, "missing");

    box.write("AGENTS.md", "## Project Profile:\nx\n### 2. gate commands.\n`npm test`\n## **Test conventions**\n");
    checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["project-profile"].status, "ok");
    assert.equal(checks["gate-commands"].status, "ok");
    assert.equal(checks["test-conventions"].status, "ok");
  } finally {
    box.cleanup();
  }
});

test("the doctor lists every instruction file it read and names the file that holds each section", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", "# Notes\n\nnothing here\n");
    box.write("CLAUDE.md", `${COMPLETE_AGENTS.replace("## Boundaries\nNever edit application code.\n", "")}\nSee @docs/boundaries.md\n`);
    box.write("docs/boundaries.md", "## Boundaries\nNever edit application code.\n");
    const report = await runDoctor({ env: box.env });
    const checks = byId(report);
    const agents = join(box.project, "AGENTS.md");
    const claude = join(box.project, "CLAUDE.md");
    const imported = join(box.project, "docs", "boundaries.md");
    assert.equal(report.instruction_file, agents);
    assert.deepEqual(report.instruction_files, [agents, claude, imported]);
    for (const id of ["project-profile", "gate-commands", "test-conventions", "skills-table"]) {
      assert.equal(checks[id].status, "ok", id);
      assert.ok(checks[id].detail.endsWith(` in ${claude}`) || checks[id].detail.includes(` in ${claude} `), `${id}: ${checks[id].detail}`);
    }
    assert.equal(checks.boundaries.status, "ok");
    assert.ok(checks.boundaries.detail.endsWith(` in ${imported}`), checks.boundaries.detail);

    rmSync(agents);
    rmSync(claude);
    const none = await runDoctor({ env: box.env });
    assert.equal(none.instruction_file, null);
    assert.deepEqual(none.instruction_files, []);
  } finally {
    box.cleanup();
  }
});

test("headings and code inside HTML comments do not count, and an empty fence is not a gate command", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", "# Project\n\n<!--\n## Project profile\n-->\n\n## Gate commands\n\n```bash\n```\n");
    let checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["project-profile"].status, "missing");
    assert.equal(checks["gate-commands"].status, "missing");
    assert.match(checks["gate-commands"].detail, /no inline code or fenced block/);

    box.write("AGENTS.md", [
      "<!-- ## Project profile -->",
      "## Gate commands",
      "<!-- `npm test` -->",
      "Run the tests. <!-- ```",
      "npx playwright test",
      "``` -->",
      "~~~",
      "   ",
      "~~~",
      "<!--",
      "```",
      "-->",
      "## Test conventions <!-- draft -->",
      "Never write `<!--` in a template.",
      "## Skills",
      "```html",
      "<!--",
      "```",
      "## Boundaries",
      "",
    ].join("\n"));
    checks = byId(await runDoctor({ env: box.env }));
    assert.equal(checks["project-profile"].status, "missing");
    assert.equal(checks["gate-commands"].status, "missing");
    assert.equal(checks["test-conventions"].status, "ok");
    assert.equal(checks["skills-table"].status, "ok");
    assert.equal(checks.boundaries.status, "ok");
  } finally {
    box.cleanup();
  }
});

test("a test_dir argument must be relative, and a test_dir that does not exist is reported", async () => {
  const box = sandbox();
  try {
    box.write("qa/AGENTS.md", COMPLETE_AGENTS);
    await assert.rejects(
      () => runDoctor({ env: box.env, testDir: join(box.project, "qa") }),
      { message: `test_dir must be a relative path inside the project root: ${join(box.project, "qa")}` },
    );

    const present = await runDoctor({ env: box.env, testDir: "qa" });
    assert.equal(present.test_dir_exists, true);
    assert.doesNotMatch(byId(present).instructions.detail, /does not exist/);

    box.write("AGENTS.md", COMPLETE_AGENTS);
    const missing = await runDoctor({ env: box.env, testDir: "nonexistent-subdir" });
    const checks = byId(missing);
    assert.equal(missing.test_dir, join(box.project, "nonexistent-subdir"));
    assert.equal(missing.test_dir_exists, false);
    assert.equal(missing.instruction_file, join(box.project, "AGENTS.md"));
    assert.equal(checks.instructions.status, "ok");
    assert.match(checks.instructions.detail, /; test_dir "nonexistent-subdir" does not exist or is not a directory, so the project root was used$/);
    assert.equal(checks["project-profile"].status, "ok");

    box.write("qa-coordinator.project.json", { allowed_families: ["openai"], sensitive_terms: [], test_dir: "README.md" });
    box.write("README.md", "x\n");
    const fromFile = await runDoctor({ env: box.env });
    assert.equal(fromFile.test_dir_exists, false);
    assert.equal(fromFile.ok, true);
    assert.match(byId(fromFile).instructions.detail, /test_dir "README\.md" does not exist or is not a directory/);

    rmSync(join(box.project, "AGENTS.md"));
    const nothing = byId(await runDoctor({ env: box.env }));
    assert.equal(nothing.instructions.status, "missing");
    assert.match(nothing.instructions.detail, /test_dir "README\.md" does not exist or is not a directory, so the project root was used$/);

    const root = await runDoctor({ env: box.env, testDir: "." });
    assert.equal(root.test_dir_exists, true);
    assert.doesNotMatch(byId(root).instructions.detail, /test_dir/);
  } finally {
    box.cleanup();
  }
});

test("dual-review is ok only when two reviewer families remain for any author, as route_qa_task sees it", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: { claude: cliProfile("claude", "anthropic", box.cli), gpt: cliProfile("gpt", "openai", box.cli) },
    }));
    let dual = byId(await runDoctor({ env: box.env }))["dual-review"];
    assert.equal(dual.title, "Two reviewer families for any author");
    assert.equal(dual.status, "missing");
    assert.equal(
      dual.detail,
      "ready families: anthropic, openai; dual review works only when the author's model is from a third family; with an author from anthropic or openai only one independent reviewer remains",
    );
    assert.match(dual.fix, /third model family/);
    await withProcessEnv(box.env, async () => {
      const routed = await callTool("route_qa_task", { lane: "e2e-review", sensitive: true, author_profile: "claude" });
      assert.equal(routed.dual_review_possible, false);
    });

    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        claude: cliProfile("claude", "anthropic", box.cli),
        gpt: cliProfile("gpt", "openai", box.cli),
        gemini: cliProfile("gemini", "google", box.cli),
        custom: { backends: [{ id: "custom-cli", transport: "cli", command: box.cli, args: ["custom"], promptMode: "stdin" }] },
      },
    }));
    dual = byId(await runDoctor({ env: box.env }))["dual-review"];
    assert.equal(dual.status, "ok");
    assert.equal(dual.fix, null);
    assert.match(dual.detail, /^ready families: anthropic, openai, google;/);
    await withProcessEnv(box.env, async () => {
      for (const author of ["claude", "gpt", "gemini"]) {
        const routed = await callTool("route_qa_task", { lane: "e2e-review", sensitive: true, author_profile: author });
        assert.equal(routed.dual_review_possible, true, author);
      }
    });

    writeFileSync(box.configPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gpt: cliProfile("gpt", "openai", box.cli),
        gemini: cliProfile("gemini", "google", box.cli),
        custom: { backends: [{ id: "custom-cli", transport: "cli", command: box.cli, args: ["custom"], promptMode: "stdin" }] },
      },
    }));
    dual = byId(await runDoctor({ env: box.env }))["dual-review"];
    assert.equal(dual.status, "missing", "a profile of unknown family is no third family");
  } finally {
    box.cleanup();
  }
});

test("project_doctor and coordinator_status return the run directory", async () => {
  const box = sandbox();
  try {
    const env = { ...box.env, QA_COORDINATOR_RUN_DIR: "~/custom-runs" };
    assert.equal((await runDoctor({ env })).run_dir, join(box.home, "custom-runs"));
    assert.equal((await runDoctor({ env: box.env })).run_dir, join(box.root, "runs"));
    await withProcessEnv(env, async () => {
      assert.equal((await callTool("project_doctor", {})).run_dir, join(box.home, "custom-runs"));
      assert.equal((await callTool("coordinator_status", {})).run_dir, join(box.home, "custom-runs"));
    });
    const { HOME, QA_COORDINATOR_RUN_DIR, ...rest } = box.env;
    await withProcessEnv({ ...rest, HOME: box.home }, async () => {
      delete process.env.QA_COORDINATOR_RUN_DIR;
      assert.equal((await callTool("coordinator_status", {})).run_dir, join(box.home, ".qa-coordinator-runs"));
    });

    const mcp = spawnServer(box.env);
    try {
      const list = (await mcp.rpc("tools/list")).result.tools;
      for (const name of ["project_doctor", "coordinator_status"]) {
        assert.match(list.find((t) => t.name === name).description, /run_dir/, name);
      }
    } finally {
      mcp.close();
    }
  } finally {
    box.cleanup();
  }
});

test("the doctor lists every profile's connection and the step that connects it", async () => {
  const seed = sandbox();
  const box = sandbox({
    gpt: cliProfile("gpt", "openai", seed.cli),
    gemini: cliProfile("gemini", "google", seed.cli),
    codexless: { family: "xai", backends: [{ id: "absent-cli", transport: "cli", command: "absent-cli", args: [], promptMode: "stdin", family: "xai", loginCommand: "absent-cli login" }] },
    keyless: { family: "deepseek", backends: [{ id: "keyless-api", transport: "openai-compatible", base_url: "https://api.example.test/v1", api_key_env: "QA_TEST_ABSENT_KEY", model: "deepseek-x", family: "deepseek" }] },
  });
  try {
    const open = await runDoctor({ env: box.env });
    const byProfile = Object.fromEntries(open.connections.map((c) => [c.profile, c]));
    assert.deepEqual(Object.keys(byProfile), ["gpt", "gemini", "codexless", "keyless"]);
    assert.deepEqual(byProfile.gpt, { profile: "gpt", family: "openai", connected: true, allowed: null, via: "gpt-cli", reason: null, how_to_connect: [] });
    assert.equal(byProfile.codexless.connected, false);
    assert.equal(byProfile.codexless.via, null);
    assert.match(byProfile.codexless.reason, /absent-cli.*not found/);
    assert.deepEqual(byProfile.codexless.how_to_connect, ["install absent-cli, then absent-cli login"]);
    assert.equal(byProfile.keyless.connected, false);
    assert.match(byProfile.keyless.reason, /QA_TEST_ABSENT_KEY is not set/);
    assert.deepEqual(byProfile.keyless.how_to_connect, [`call connect_model with provider "keyless" and paste the key in the page it opens (or export QA_TEST_ABSENT_KEY=... before Claude Code starts)`]);

    box.write("qa-coordinator.project.json", { allowed_families: ["openai"] });
    const limited = await runDoctor({ env: box.env });
    const after = Object.fromEntries(limited.connections.map((c) => [c.profile, c]));
    assert.equal(after.gpt.allowed, true);
    assert.equal(after.gemini.connected, true, "signed in, although the project does not allow its family");
    assert.equal(after.gemini.allowed, false);
    assert.equal(after.gemini.via, "gemini-cli");
    assert.match(after.gemini.reason, /"google" is not allowed/);
    assert.deepEqual(after.gemini.how_to_connect, []);
    assert.equal(after.keyless.allowed, false);
  } finally {
    box.cleanup();
    seed.cleanup();
  }
});

test("without a test_dir the doctor finds the test folder by framework config, whatever it is called", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", "# Root rules\n");
    box.write("checks/playwright.config.ts", "export default {};\n");
    box.write("checks/AGENTS.md", COMPLETE_AGENTS);
    box.write("node_modules/pkg/playwright.config.ts", "export default {};\n");
    box.write(".cache/playwright.config.ts", "export default {};\n");
    box.write("a/b/c/d/playwright.config.ts", "export default {};\n");
    box.write("tests/readme.txt", "a folder name alone does not outrank a config\n");

    const report = await runDoctor({ env: box.env });
    assert.equal(report.test_dir, join(box.project, "checks"));
    assert.equal(report.test_dir_source, "detected");
    assert.deepEqual(report.test_dir_candidates, [
      { path: "checks", frameworks: ["playwright"], evidence: "playwright.config.ts", instruction_file: true },
    ]);
    assert.deepEqual(report.frameworks, ["playwright"]);
    assert.equal(report.instruction_file, join(box.project, "checks", "AGENTS.md"));
    const checks = byId(report);
    assert.equal(checks["project-profile"].status, "ok");
    assert.equal(checks["playwright-config"].status, "ok");
    assert.match(checks.instructions.detail, /test_dir was detected: checks \(playwright\.config\.ts\)/);
    assert.match(checks.instructions.detail, /"test_dir"/);
  } finally {
    box.cleanup();
  }
});

test("several test folders are listed and none is picked; an explicit test_dir or a root config ends the search", async () => {
  const box = sandbox();
  try {
    box.write("AGENTS.md", "# Root rules\n");
    box.write("qa/playwright.config.ts", "export default {};\n");
    box.write("qa/AGENTS.md", "# QA rules\n");
    box.write("apps/web/e2e/cypress.config.mjs", "export default {};\n");
    box.write("legacy/wdio.conf.js", "exports.config = {};\n");

    const report = await runDoctor({ env: box.env });
    assert.equal(report.test_dir, box.project);
    assert.equal(report.test_dir_source, "project-root");
    assert.deepEqual(report.test_dir_candidates, [
      { path: "apps/web/e2e", frameworks: ["cypress"], evidence: "cypress.config.mjs", instruction_file: false },
      { path: "legacy", frameworks: ["webdriverio"], evidence: "wdio.conf.js", instruction_file: false },
      { path: "qa", frameworks: ["playwright"], evidence: "playwright.config.ts", instruction_file: true },
    ]);
    const fix = byId(report)["playwright-config"].fix;
    assert.match(fix, /apps\/web\/e2e \(cypress\), legacy \(webdriverio\), qa \(playwright\)/);
    assert.match(fix, /test_dir/);

    const chosen = await runDoctor({ env: box.env, testDir: "qa" });
    assert.equal(chosen.test_dir_source, "argument");
    assert.deepEqual(chosen.test_dir_candidates, []);
    assert.equal(chosen.instruction_file, join(box.project, "qa", "AGENTS.md"));

    box.write("qa-coordinator.project.json", { test_dir: "legacy" });
    const fromFile = await runDoctor({ env: box.env });
    assert.equal(fromFile.test_dir_source, "project-file");
    assert.deepEqual(fromFile.frameworks, ["webdriverio"]);
    const legacy = byId(fromFile)["playwright-config"];
    assert.equal(legacy.status, "missing");
    assert.match(legacy.detail, /found webdriverio/);
    assert.match(legacy.fix, /qa-skills writers produce Playwright tests/);
    rmSync(join(box.project, "qa-coordinator.project.json"));

    box.write("playwright.config.ts", "export default {};\n");
    const rooted = await runDoctor({ env: box.env });
    assert.equal(rooted.test_dir, box.project);
    assert.equal(rooted.test_dir_source, "project-root");
    assert.deepEqual(rooted.test_dir_candidates, []);
  } finally {
    box.cleanup();
  }
});

test("with no framework config the doctor falls back to manifests, then to folder names", async () => {
  const selenium = sandbox();
  const named = sandbox();
  const bare = sandbox();
  try {
    selenium.write("package.json", { name: "app" });
    selenium.write("autotests/requirements.txt", "pytest==8.0\nselenium==4.21\n");
    selenium.write("tests/unit.txt", "not looked at once a manifest names a framework\n");
    const bySelenium = await runDoctor({ env: selenium.env });
    assert.equal(bySelenium.test_dir_source, "detected");
    assert.equal(bySelenium.test_dir, join(selenium.project, "autotests"));
    assert.deepEqual(bySelenium.test_dir_candidates, [
      { path: "autotests", frameworks: ["selenium"], evidence: "requirements.txt names selenium", instruction_file: false },
    ]);
    assert.deepEqual(bySelenium.frameworks, ["selenium"]);

    named.write("src/index.js", "");
    named.write("e2e/login.spec.js", "");
    named.write("packages/api/tests/health.test.js", "");
    const byName = await runDoctor({ env: named.env });
    assert.equal(byName.test_dir_source, "project-root");
    assert.deepEqual(byName.test_dir_candidates, [
      { path: "e2e", frameworks: [], evidence: "folder name", instruction_file: false },
      { path: "packages/api/tests", frameworks: [], evidence: "folder name", instruction_file: false },
    ]);

    bare.write("src/index.js", "");
    const none = await runDoctor({ env: bare.env });
    assert.equal(none.test_dir_source, "project-root");
    assert.deepEqual(none.test_dir_candidates, []);
    assert.deepEqual(none.frameworks, []);
    assert.match(byId(none)["playwright-config"].detail, /no test folder was found/);
  } finally {
    selenium.cleanup();
    named.cleanup();
    bare.cleanup();
  }
});
