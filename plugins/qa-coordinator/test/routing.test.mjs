import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { runDoctor } from "../mcp/doctor.mjs";
import { askProfile, clearAuthCache, deriveFamily, status } from "../mcp/providers.mjs";
import { callTool } from "../mcp/server.mjs";

const nodeDir = dirname(process.execPath);

const MOCK_CLI = `#!/usr/bin/env node
const probe = process.argv.slice(2).join(" ");
if (["login --status", "login status", "auth status"].includes(probe)) process.exit(0);
if (probe === "auth list --format json") {
  process.stdout.write(JSON.stringify([{ provider: "mock" }]));
  process.exit(0);
}
const chunks = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  process.stdout.write("MOCK:" + process.argv.slice(2).join("|") + "::" + chunks.join("").trim());
});
`;

function writeMock(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, MOCK_CLI);
  chmodSync(path, 0o755);
  return path;
}

function startOpenAiMock() {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : null;
      requests.push({ url: req.url, body: parsed });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ model: parsed?.model, choices: [{ message: { content: `API:${parsed?.model}` } }] }));
    });
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      resolvePromise({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "qa-coord-routing-")));
  const home = join(root, "home");
  const project = join(root, "project");
  const bin = join(root, "bin");
  for (const dir of [home, project, bin]) mkdirSync(dir);
  for (const name of ["agy", "opencode", "claude", "codex", "gemini"]) writeMock(join(bin, name));
  const env = {
    PATH: `${bin}${delimiter}${nodeDir}`,
    HOME: home,
    QA_COORDINATOR_RUN_DIR: join(root, "runs"),
    QA_COORDINATOR_PROJECT_DIR: project,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
  };
  const writeConfig = (profiles) => {
    const path = join(root, "models.json");
    writeFileSync(path, JSON.stringify({ replace_defaults: true, profiles }));
    return path;
  };
  const writeProject = (content) => writeFileSync(join(project, "qa-coordinator.project.json"), JSON.stringify(content));
  // ask_* sends nothing until the project names who may read its code; a test that is about the
  // policy writes its own file over this one.
  writeProject({ allowed_families: ["*"] });
  return { root, home, project, bin, env, writeConfig, writeProject, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function cli(id, command, family) {
  return { id, transport: "cli", command, args: [], promptMode: "stdin", ...(family ? { family } : {}) };
}

function withProcessEnv(env, fn) {
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("QA_")) delete process.env[key];
  }
  Object.assign(process.env, env);
  const restore = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  };
  return Promise.resolve().then(fn).finally(restore);
}

test("built-in gateways take the family of the model they will run; fixed backends keep theirs", async () => {
  const box = sandbox();
  const api = await startOpenAiMock();
  clearAuthCache();
  try {
    const base = { ...box.env, OPENROUTER_API_KEY: "or-key-value", OPENROUTER_BASE_URL: api.baseUrl };

    const plain = await status({ env: base });
    assert.equal(plain.profiles.gemini.active_backend, "antigravity-cli");
    assert.equal(plain.profiles.gemini.family, "google");
    assert.equal(plain.profiles.opencode.ready, true);
    assert.equal(plain.profiles.opencode.family, null);
    assert.equal(plain.profiles.claude.family, "anthropic");
    assert.equal(plain.profiles.openrouter.ready, false);
    assert.equal(plain.profiles.openrouter.family, null);
    assert.equal(plain.profiles.opencode.backends[0].gateway, true);
    assert.equal(plain.profiles.claude.backends[0].gateway, false);

    const modelled = {
      ...base,
      QA_ANTIGRAVITY_MODEL: "claude-opus-4-6",
      QA_OPENCODE_MODEL: "openai/gpt-5",
      QA_OPENROUTER_MODEL: "deepseek/deepseek-v4",
      QA_CLAUDE_MODEL: "gpt-5",
    };
    const st = await status({ env: modelled });
    assert.equal(st.profiles.gemini.family, "anthropic");
    assert.equal(st.profiles.opencode.family, "openai");
    assert.equal(st.profiles.openrouter.ready, true);
    assert.equal(st.profiles.openrouter.family, "deepseek");
    assert.equal(st.profiles.claude.family, "anthropic");

    const unknown = await status({ env: { ...base, QA_OPENCODE_MODEL: "kimi-k2" } });
    assert.equal(unknown.profiles.opencode.ready, true);
    assert.equal(unknown.profiles.opencode.family, null);

    const opencode = await askProfile("opencode", "review", { env: modelled, cwd: box.project });
    assert.equal(opencode.family, "openai");
    assert.match(opencode.text, /--model\|openai\/gpt-5/);
    const routed = await askProfile("openrouter", "review", { env: modelled, cwd: box.project });
    assert.equal(routed.family, "deepseek");
    assert.equal(api.requests.at(-1).body.model, "deepseek/deepseek-v4");

    const doctor = await runDoctor({ env: modelled });
    const ready = doctor.checks.find((c) => c.id === "ready-profile").detail;
    for (const expected of ["gemini (anthropic)", "opencode (openai)", "claude (anthropic)", "openrouter (deepseek)"]) {
      assert.ok(ready.includes(expected), `${expected} in ${ready}`);
    }

    box.writeProject({ allowed_families: ["*"], claude: { model: "gpt-5" } });
    const overridden = await status({ env: base });
    assert.equal(overridden.profiles.claude.backends[0].model, "gpt-5");
    assert.equal(overridden.profiles.claude.family, "anthropic");
    const claude = await askProfile("claude", "review", { env: base, cwd: box.project });
    assert.equal(claude.family, "anthropic");
    assert.match(claude.text, /--model\|gpt-5/);

    box.writeProject({ allowed_families: ["anthropic", "google"] });
    const allowed = await status({ env: modelled });
    assert.equal(allowed.profiles.gemini.ready, true);
    assert.equal(allowed.profiles.gemini.family, "anthropic");
    assert.equal(allowed.profiles.gemini.backends[0].operator, "google");
    assert.equal(allowed.profiles.opencode.ready, false);
    assert.equal(allowed.profiles.opencode.reason, 'family "openai" is not allowed by qa-coordinator.project.json');
    const gemini = await askProfile("gemini", "review", { env: modelled, cwd: box.project });
    assert.equal(gemini.family, "anthropic");

    box.writeProject({ allowed_families: ["anthropic"] });
    const operatorBlocked = await status({ env: modelled });
    assert.equal(operatorBlocked.profiles.gemini.ready, false);
    assert.equal(operatorBlocked.profiles.gemini.reason, 'gateway operator "google" is not allowed by qa-coordinator.project.json');
    assert.equal(operatorBlocked.profiles.claude.ready, true);
    await assert.rejects(
      () => askProfile("gemini", "review", { env: modelled, cwd: box.project }),
      /gateway operator "google" is not allowed/,
    );
    const blocked = await status({ env: base });
    assert.equal(blocked.profiles.gemini.ready, false);
    assert.equal(blocked.profiles.gemini.reason, 'family "google" is not allowed by qa-coordinator.project.json');
  } finally {
    await api.close();
    box.cleanup();
  }
});

test("a project model id cannot carry a profile past allowed_families", async () => {
  const box = sandbox();
  clearAuthCache();
  try {
    box.writeProject({ allowed_families: ["openai"], profiles: { gemini: { model: "gpt-5" } } });
    await withProcessEnv(box.env, async () => {
      const st = await status({ env: box.env });
      const gemini = st.profiles.gemini;
      assert.equal(gemini.ready, false);
      const [agy, geminiCli] = gemini.backends;
      assert.equal(agy.model, "gpt-5");
      assert.equal(agy.family, "openai");
      assert.equal(agy.operator, "google");
      assert.equal(agy.reason, 'gateway operator "google" is not allowed by qa-coordinator.project.json');
      assert.equal(geminiCli.model, "gpt-5");
      assert.equal(geminiCli.family, "google");
      assert.equal(geminiCli.reason, 'family "google" is not allowed by qa-coordinator.project.json');
      assert.equal(st.profiles.gpt.ready, true);

      await assert.rejects(() => askProfile("gemini", "review", { env: box.env, cwd: box.project }), /profile "gemini" is not ready/);
      const asked = await callTool("ask_model", { profile: "gemini", prompt: "review" }).catch((err) => err);
      assert.match(asked.message, /profile "gemini" is not ready/);
      const routed = await callTool("route_qa_task", { lane: "e2e-review", author_profile: "claude" });
      assert.ok(!routed.ready_profiles.includes("gemini"));
      assert.deepEqual(routed.reviewers, ["gpt"]);
    });
  } finally {
    box.cleanup();
  }
});

test("a per-call model of another family never reaches a fixed backend, and a command path does not set the family", async () => {
  const box = sandbox();
  try {
    const odd = writeMock(join(box.root, "claude-tools", "mock"));
    const configPath = box.writeConfig({
      gpt: { family: "openai", backends: [{ id: "codex-cli", transport: "cli", preset: "codex", model: "" }] },
      opencode: { backends: [{ id: "opencode-cli", transport: "cli", preset: "opencode", model: "" }] },
      grok: { backends: [cli("grok-cli", odd, "xai")] },
    });
    const env = { ...box.env, QA_COORDINATOR_CONFIG: configPath };

    const foreign = await askProfile("gpt", "review", { env, cwd: box.project, model: "deepseek-chat" });
    assert.ok(!foreign.text.includes("deepseek-chat"), foreign.text);
    assert.ok(!foreign.text.includes("-m|"), foreign.text);
    assert.equal(foreign.family, "openai");

    const same = await askProfile("gpt", "review", { env, cwd: box.project, model: "gpt-5.5" });
    assert.match(same.text, /^MOCK:exec\|-m\|gpt-5\.5\|/);

    const gateway = await askProfile("opencode", "review", { env, cwd: box.project, model: "deepseek/deepseek-v4" });
    assert.match(gateway.text, /--model\|deepseek\/deepseek-v4/);
    assert.equal(gateway.family, "deepseek");

    const grok = await askProfile("grok", "review", { env, cwd: box.project });
    assert.equal(grok.family, "xai");
    const st = await status({ env });
    assert.equal(st.profiles.grok.family, "xai");
  } finally {
    box.cleanup();
  }
});

test("route_qa_task skips ready profiles of an unknown family and says how to name it", async () => {
  const box = sandbox();
  try {
    const mock = join(box.bin, "codex");
    const configPath = box.writeConfig({
      gpt: { family: "openai", backends: [cli("gpt-cli", mock, "openai")] },
      opencode: { backends: [{ id: "opencode-cli", transport: "cli", preset: "opencode", model: "" }] },
      kimi: { backends: [{ ...cli("kimi-cli", mock), model: "kimi-k2" }] },
    });
    await withProcessEnv({ ...box.env, QA_COORDINATOR_CONFIG: configPath }, async () => {
      const routed = await callTool("route_qa_task", { lane: "api-contract-review", sensitive: true, author_profile: "claude" });
      assert.deepEqual(routed.reviewers, ["gpt"]);
      assert.equal(routed.dual_review_possible, false);
      assert.deepEqual(routed.skipped.map((s) => s.profile), ["opencode", "kimi"]);
      const [gateway, custom] = routed.skipped;
      assert.match(gateway.reason, /model id/);
      assert.match(gateway.reason, /"gateway": false/);
      assert.match(custom.reason, /set "family" on profile "kimi"/);
      assert.match(routed.reason, /skipped/);
      assert.equal(routed.recommended.bias_reader, null);
      assert.equal(typeof routed.bias_reader_note, "string");

      box.writeProject({ allowed_families: ["openai"] });
      const allowed = await callTool("route_qa_task", { lane: "api-contract-review", sensitive: true, author_profile: "claude" });
      assert.deepEqual(allowed.ready_profiles, ["gpt"]);
      assert.deepEqual(allowed.skipped, []);
      const st = await status({ env: box.env, configPath });
      assert.match(st.profiles.kimi.reason, /has no model family/);
    });
  } finally {
    box.cleanup();
  }
});

test("bias-audit has no reviewers and takes its bias reader from every eligible profile", async () => {
  const box = sandbox();
  try {
    const mock = join(box.bin, "codex");
    const configPath = box.writeConfig({
      claude: { family: "anthropic", backends: [cli("claude-cli", mock, "anthropic")] },
      gpt: { family: "openai", backends: [cli("gpt-cli", mock, "openai")] },
      custom_google: { family: "google", backends: [cli("google-cli", mock, "google")] },
    });
    await withProcessEnv({ ...box.env, QA_COORDINATOR_CONFIG: configPath }, async () => {
      const routed = await callTool("route_qa_task", { lane: "bias-audit", author_profile: "claude", sensitive: true });
      assert.deepEqual(routed.reviewers, []);
      assert.equal(routed.recommended.reviewer, null);
      assert.deepEqual(routed.recommended.reviewers, []);
      assert.equal(routed.recommended.bias_reader, "gpt");
      assert.equal(routed.bias_reader_note, null);
      assert.equal(routed.dual_review_possible, true);
      assert.equal(routed.reason, null);
    });
  } finally {
    box.cleanup();
  }
});

test("the bias reader never shares the author's family or a reviewer, and a shared reviewer family is noted", async () => {
  const box = sandbox();
  try {
    const mock = join(box.bin, "codex");
    const base = {
      claude: { family: "anthropic", backends: [cli("claude-cli", mock, "anthropic")] },
      claude_alt: { family: "anthropic", backends: [cli("claude-alt-cli", mock, "anthropic")] },
      gpt: { family: "openai", backends: [cli("gpt-cli", mock, "openai")] },
      gpt_alt: { family: "openai", backends: [cli("gpt-alt-cli", mock, "openai")] },
    };
    const configPath = box.writeConfig(base);
    await withProcessEnv({ ...box.env, QA_COORDINATOR_CONFIG: configPath }, async () => {
      const route = (extra = {}) => callTool("route_qa_task", { lane: "e2e-review", author_profile: "claude", sensitive: false, ...extra });

      const shared = await route();
      assert.deepEqual(shared.reviewers, ["gpt"]);
      assert.equal(shared.recommended.bias_reader, "gpt_alt");
      assert.match(shared.bias_reader_note, /gpt_alt/);
      assert.match(shared.bias_reader_note, /openai/);

      box.writeConfig({ ...base, grok: { family: "xai", backends: [cli("grok-cli", mock, "xai")] } });
      const distinct = await route();
      assert.deepEqual(distinct.reviewers, ["gpt"]);
      assert.equal(distinct.recommended.bias_reader, "grok");
      assert.equal(distinct.bias_reader_note, null);

      const sensitive = await route({ sensitive: true });
      assert.deepEqual(sensitive.reviewers, ["gpt", "grok"]);
      assert.equal(sensitive.recommended.bias_reader, "gpt_alt");
      assert.match(sensitive.bias_reader_note, /shares/);

      box.writeConfig({
        claude: base.claude,
        claude_alt: base.claude_alt,
        gpt: base.gpt,
      });
      const none = await route();
      assert.deepEqual(none.reviewers, ["gpt"]);
      assert.equal(none.recommended.bias_reader, null);
      assert.equal(typeof none.bias_reader_note, "string");
    });
  } finally {
    box.cleanup();
  }
});

test("local means served from this machine: open-weight models elsewhere map to their vendor", async () => {
  const box = sandbox();
  const api = await startOpenAiMock();
  clearAuthCache();
  try {
    assert.equal(deriveFamily("meta-llama/llama-3.3-70b-instruct"), "meta");
    assert.equal(deriveFamily("qwen2.5-coder:14b"), "alibaba");
    assert.equal(deriveFamily("mistral-large"), "mistral");
    assert.equal(deriveFamily("ollama/anything"), null);
    assert.equal(deriveFamily("qwen2.5-coder:14b", { loopback: true }), "local");

    const remote = "http://192.0.2.1/api/v1";
    const env = {
      ...box.env,
      OPENROUTER_API_KEY: "or-key-value",
      OPENROUTER_BASE_URL: remote,
      QA_OPENROUTER_MODEL: "meta-llama/llama-3.3-70b-instruct",
    };
    box.writeProject({ allowed_families: ["local", "openrouter"] });
    const st = await status({ env, checkAuth: false });
    assert.equal(st.profiles.openrouter.ready, false);
    assert.equal(st.profiles.openrouter.backends[0].family, "meta");
    assert.equal(st.profiles.openrouter.reason, 'family "meta" is not allowed by qa-coordinator.project.json');
    let started = Date.now();
    await assert.rejects(
      () => askProfile("openrouter", "review", { env, cwd: box.project, timeoutMs: 5000 }),
      /profile "openrouter" is not ready: family "meta" is not allowed/,
    );
    assert.ok(Date.now() - started < 1000, "refused before any request");

    box.writeProject({ allowed_families: ["local"] });
    const both = await status({ env, checkAuth: false });
    assert.equal(both.profiles.openrouter.reason, 'family "meta" and gateway operator "openrouter" are not allowed by qa-coordinator.project.json');

    const remoteOllama = { ...env, OLLAMA_BASE_URL: "http://192.0.2.1:11434/v1" };
    const ollama = (await status({ env: remoteOllama, checkAuth: false })).profiles.ollama;
    assert.equal(ollama.ready, false);
    assert.equal(ollama.backends[0].family, null);
    assert.match(ollama.reason, /configuration error: family "local" needs a base URL on this machine/);
    started = Date.now();
    await assert.rejects(
      () => askProfile("ollama", "review", { env: remoteOllama, cwd: box.project, timeoutMs: 5000 }),
      /configuration error: family "local" needs a base URL on this machine/,
    );
    assert.ok(Date.now() - started < 1000, "refused before any request");

    const configPath = box.writeConfig({
      loopback_llama: { backends: [{ id: "loopback-llama", transport: "openai-compatible", base_url: `${api.baseUrl}/v1`, requiresKey: false, model: "llama3.3" }] },
      remote_llama: { backends: [{ id: "remote-llama", transport: "openai-compatible", base_url: remote, requiresKey: false, model: "llama3.3" }] },
      remote_local: { family: "local", backends: [{ id: "remote-local", transport: "openai-compatible", base_url: remote, requiresKey: false, model: "qwen2.5" }] },
    });
    const custom = await status({ env: { ...box.env, QA_COORDINATOR_CONFIG: configPath }, checkAuth: false });
    assert.equal(custom.profiles.loopback_llama.ready, true);
    assert.equal(custom.profiles.loopback_llama.family, "local");
    assert.equal(custom.profiles.remote_llama.ready, false);
    assert.equal(custom.profiles.remote_llama.backends[0].family, "meta");
    assert.equal(custom.profiles.remote_local.ready, false);
    assert.match(custom.profiles.remote_local.reason, /configuration error/);
    const local = await askProfile("loopback_llama", "review", { env: { ...box.env, QA_COORDINATOR_CONFIG: configPath }, cwd: box.project });
    assert.equal(local.family, "local");
    assert.equal(api.requests.length, 1);
  } finally {
    await api.close();
    box.cleanup();
  }
});

test("family names are trimmed and lowercased once, so case never makes a second family", async () => {
  const box = sandbox();
  try {
    const mock = join(box.bin, "codex");
    const configPath = box.writeConfig({
      gpt: { family: "openai", backends: [cli("gpt-cli", mock, "openai")] },
      shouty: { family: " OpenAI ", backends: [cli("shouty-cli", mock, "OPENAI")] },
      mixed: { family: "Google", backends: [cli("mixed-cli", mock)] },
    });
    const env = { ...box.env, QA_COORDINATOR_CONFIG: configPath };
    box.writeProject({ allowed_families: [" OpenAI", "GOOGLE "] });
    const st = await status({ env });
    assert.equal(st.profiles.shouty.ready, true);
    assert.equal(st.profiles.shouty.family, "openai");
    assert.equal(st.profiles.mixed.family, "google");

    await withProcessEnv(env, async () => {
      const routed = await callTool("route_qa_task", { lane: "e2e-review", sensitive: true, author_profile: "claude" });
      assert.deepEqual(routed.reviewers, ["gpt", "mixed"]);
      assert.equal(routed.recommended.bias_reader, "shouty");
      assert.match(routed.bias_reader_note, /openai/);
    });

    box.writeConfig({
      gpt: { family: "openai", backends: [cli("gpt-cli", mock, "openai")] },
      shouty: { family: "OpenAI", backends: [cli("shouty-cli", mock, "OpenAI")] },
    });
    await withProcessEnv(env, async () => {
      const routed = await callTool("route_qa_task", { lane: "e2e-review", sensitive: true, author_profile: "claude" });
      assert.deepEqual(routed.reviewers, ["gpt"]);
      assert.equal(routed.dual_review_possible, false);
    });
    const doctor = await runDoctor({ env });
    const dual = doctor.checks.find((c) => c.id === "dual-review");
    assert.equal(dual.status, "missing");
    assert.match(dual.detail, /^ready families: openai;/);
  } finally {
    box.cleanup();
  }
});
