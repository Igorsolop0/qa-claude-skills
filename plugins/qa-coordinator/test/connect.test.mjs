import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { connectModel, connectTargets, customProfile, forgetKey, resolveProvider, saveKey, startKeyPage } from "../mcp/connect.mjs";
import { keyStorePath, readStoredKeys, removeKey, resolveKey, storeKey, storedKeyNames } from "../mcp/keys.mjs";
import { askProfile, checkApiKey, normalizeProfile, status } from "../mcp/providers.mjs";
import { runDoctor } from "../mcp/doctor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const serverPath = join(root, "mcp/server.mjs");
const connectScript = join(root, "skills/qa-coordinator/scripts/connect.mjs");
const askScript = join(root, "skills/qa-coordinator/scripts/ask-model.mjs");
const nodeDir = dirname(process.execPath);

const GOOD = "good-key-0123456789";
const BAD = "bad-key-0123456789";

// A provider that accepts GOOD only and records what it was sent.
async function startProvider() {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      const key = (req.headers.authorization || "").replace(/^Bearer /, "") || req.headers["x-api-key"] || req.headers["x-goog-api-key"] || "";
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (code, value) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (req.url.startsWith("/google")) {
        return key === GOOD ? json(200, { models: [] }) : json(400, { error: { status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } });
      }
      if (req.url.startsWith("/nolist")) return json(404, {});
      if (key !== GOOD) return json(401, { error: { type: "authentication_error" } });
      if (req.url.endsWith("/v1/messages")) {
        if (body.messages[0].content.at(-1).text === "refuse") return json(200, { stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] });
        if (body.messages[0].content.at(-1).text === "cut") return json(200, { stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "" }] });
        return json(200, {
          model: body.model,
          stop_reason: "end_turn",
          content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: "PONG" }, { type: "text", text: " again" }],
          usage: { input_tokens: 7, output_tokens: 3 },
        });
      }
      if (req.url.endsWith("/chat/completions")) return json(200, { model: body.model, choices: [{ message: { content: "CHAT_OK" } }], usage: {} });
      return json(200, { data: [] });
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((done) => server.close(done)) };
}

function sandbox(extraEnv = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "qa-connect-")));
  const home = join(top, "home");
  const project = join(top, "project");
  for (const dir of [home, project]) mkdirSync(dir, { recursive: true });
  const env = {
    PATH: nodeDir,
    HOME: home,
    QA_COORDINATOR_PROJECT_DIR: project,
    QA_COORDINATOR_RUN_DIR: join(home, "runs"),
    QA_COORDINATOR_NO_BROWSER: "1",
    ...extraEnv,
  };
  return { top, home, project, env, options: { env, projectDir: project }, cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

const postJson = (url, body, headers = {}) => fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

// fetch() does not let a caller set Host, so this goes through node:http.
function rawGet(url, headers) {
  return new Promise((done, reject) => {
    const req = request(url, { method: "GET", headers }, (res) => { res.resume(); res.on("end", () => done(res.statusCode)); });
    req.on("error", reject);
    req.end();
  });
}

function spawnServer(env) {
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const call = (name, args = {}) => new Promise((done) => {
    const id = nextId++;
    pending.set(id, (msg) => done(msg.result.isError ? { error: msg.result.content[0].text } : JSON.parse(msg.result.content[0].text)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
  });
  return { call, close: () => { rl.close(); child.kill("SIGTERM"); } };
}

test("the key store is one file only the user can read, and a key in the environment wins", () => {
  const box = sandbox();
  try {
    const path = keyStorePath(box.env);
    assert.equal(path, join(box.home, ".config/qa-coordinator/keys.json"));
    assert.deepEqual(readStoredKeys(box.env), { keys: {}, error: null });

    assert.equal(storeKey("DEEPSEEK_API_KEY", `  ${GOOD}\n`, box.env), path);
    storeKey("XAI_API_KEY", "another-key-123", box.env);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(storedKeyNames(box.env), ["DEEPSEEK_API_KEY", "XAI_API_KEY"]);
    assert.deepEqual(resolveKey(box.env, "DEEPSEEK_API_KEY"), { value: GOOD, source: "store", error: null });
    assert.deepEqual(resolveKey({ ...box.env, DEEPSEEK_API_KEY: "from-env-123" }, "DEEPSEEK_API_KEY"), { value: "from-env-123", source: "env", error: null });
    assert.deepEqual(resolveKey(box.env, "GEMINI_API_KEY"), { value: "", source: null, error: null });

    assert.equal(removeKey("XAI_API_KEY", box.env), true);
    assert.equal(removeKey("XAI_API_KEY", box.env), false);
    assert.deepEqual(storedKeyNames(box.env), ["DEEPSEEK_API_KEY"]);

    for (const [name, value, pattern] of [
      ["lower_case", GOOD, /upper-case/],
      ["DEEPSEEK_API_KEY", "short", /too short/],
      ["DEEPSEEK_API_KEY", "has a space in it", /space or a line break/],
      ["DEEPSEEK_API_KEY", 42, /must be text/],
    ]) {
      assert.throws(() => storeKey(name, value, box.env), pattern);
    }
  } finally {
    box.cleanup();
  }
});

test("a key store that others can read, or that is a link, gives no key and says why", { skip: process.platform === "win32" }, () => {
  const box = sandbox();
  try {
    const path = storeKey("DEEPSEEK_API_KEY", GOOD, box.env);
    chmodSync(path, 0o644);
    const open = resolveKey(box.env, "DEEPSEEK_API_KEY");
    assert.equal(open.value, "");
    assert.match(open.error, /can be read by other users; run: chmod 600/);
    assert.throws(() => storeKey("XAI_API_KEY", GOOD, box.env), /chmod 600/);

    chmodSync(path, 0o600);
    const real = join(box.top, "elsewhere.json");
    writeFileSync(real, readFileSync(path));
    rmSync(path);
    symlinkSync(real, path);
    const linked = resolveKey(box.env, "DEEPSEEK_API_KEY");
    assert.equal(linked.value, "");
    assert.match(linked.error, /not a regular file/);

    rmSync(path);
    writeFileSync(path, "{ not json", { mode: 0o600 });
    assert.match(resolveKey(box.env, "DEEPSEEK_API_KEY").error, /not valid JSON/);
  } finally {
    box.cleanup();
  }
});

test("a stored key makes a profile ready on the next status call, and the setup step names connect_model", async () => {
  const box = sandbox();
  try {
    const before = (await status({ ...box.options, checkAuth: false })).profiles.deepseek;
    assert.equal(before.ready, false);
    assert.equal(before.backends[0].key_source, null);
    assert.equal(before.backends[0].setup, 'call connect_model with provider "deepseek" and paste the key in the page it opens (or export DEEPSEEK_API_KEY=... before Claude Code starts)');

    storeKey("DEEPSEEK_API_KEY", GOOD, box.env);
    const after = (await status({ ...box.options, checkAuth: false })).profiles.deepseek;
    assert.equal(after.ready, true);
    assert.equal(after.backends[0].key_present, true);
    assert.equal(after.backends[0].key_source, "store");
    assert.ok(!JSON.stringify(after).includes(GOOD));
  } finally {
    box.cleanup();
  }
});

test("the key page serves one token on 127.0.0.1, refuses a bad key, stores a good one and closes", async () => {
  const provider = await startProvider();
  const box = sandbox({ DEEPSEEK_BASE_URL: provider.baseUrl });
  try {
    const page = await startKeyPage({ ...box.options, preset: { provider: "deepseek" }, waitSeconds: 30 });
    const url = new URL(page.url);
    assert.equal(url.hostname, "127.0.0.1");
    assert.match(url.pathname, /^\/connect\/[0-9a-f]{48}$/);

    const get = await fetch(page.url);
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("cache-control"), "no-store");
    assert.match(get.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
    const html = await get.text();
    assert.match(html, /<input id="key" type="password"/);
    assert.match(html, /"preset":\{"provider":"deepseek"\}/);

    assert.equal((await fetch(`${url.origin}/connect/${"0".repeat(48)}`)).status, 404);
    assert.equal((await fetch(`${url.origin}/`)).status, 404);
    assert.equal(await rawGet(page.url, { host: "evil.example" }), 404);
    assert.equal(await rawGet(page.url, { host: `localhost:${url.port}` }), 404);
    assert.equal((await postJson(page.url, { provider: "deepseek", key: GOOD }, { origin: "https://evil.example" })).status, 404);
    const form = await fetch(page.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `key=${GOOD}` });
    assert.equal(form.status, 405);
    assert.equal(existsSync(keyStorePath(box.env)), false, "nothing is stored by a refused request");

    const rejected = await (await postJson(page.url, { provider: "deepseek", key: BAD })).json();
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /did not accept this key \(the provider answered HTTP 401\); nothing was saved/);
    assert.equal(existsSync(keyStorePath(box.env)), false);
    const short = await (await postJson(page.url, { provider: "deepseek", key: "x" })).json();
    assert.match(short.error, /too short/);

    const saved = await (await postJson(page.url, { provider: "deepseek", key: GOOD })).json();
    assert.deepEqual(saved, { ok: true, message: "Connected deepseek. The provider accepted the key." });
    const outcome = await page.result;
    assert.equal(outcome.status, "connected");
    assert.equal(outcome.provider, "deepseek");
    assert.equal(outcome.family, "deepseek");
    assert.equal(outcome.key_env, "DEEPSEEK_API_KEY");
    assert.equal(outcome.key_check, "ok");
    assert.ok(!JSON.stringify(outcome).includes(GOOD), "the result never holds the key");
    assert.deepEqual(readStoredKeys(box.env).keys, { DEEPSEEK_API_KEY: GOOD });
    await assert.rejects(fetch(page.url), "the page is gone after one use");

    const check = provider.seen.at(-1);
    assert.equal(check.url, "/models");
    assert.equal(check.headers.authorization, `Bearer ${GOOD}`);
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("the key page expires, can be cancelled, and a new page replaces the old one", async () => {
  const box = sandbox();
  try {
    const first = await startKeyPage({ ...box.options, waitSeconds: 30 });
    const second = await startKeyPage({ ...box.options, waitSeconds: 30 });
    assert.deepEqual(await first.result, { status: "replaced" });
    await assert.rejects(fetch(first.url));

    assert.equal((await (await postJson(second.url, { cancel: true })).json()).ok, true);
    assert.deepEqual(await second.result, { status: "cancelled" });

    const short = await startKeyPage({ ...box.options, waitSeconds: 5 });
    assert.equal(short.expires_in_seconds, 5);
    short.close();
    assert.deepEqual(await short.result, { status: "cancelled" });
  } finally {
    box.cleanup();
  }
});

test("provider names: built-in profiles, the names people use, and profiles without a key are left out", () => {
  const box = sandbox();
  try {
    const targets = connectTargets(box.options);
    assert.deepEqual(targets.map((target) => target.provider), ["gpt", "gemini", "claude", "deepseek", "glm", "openrouter", "xai"]);
    assert.deepEqual(targets.find((target) => target.provider === "claude"), {
      provider: "claude",
      label: "Anthropic Claude",
      backend: "anthropic-api",
      key_env: "QA_ANTHROPIC_API_KEY",
      key_source: null,
      host: "api.anthropic.com",
      model: "claude-opus-5-5",
      family: "anthropic",
      operator: null,
    });
    for (const [said, profile] of [["OpenAI", "gpt"], ["anthropic", "claude"], ["Google", "gemini"], ["DeepSeek", "deepseek"], ["z.ai", "glm"], ["grok", "xai"], ["openrouter", "openrouter"], ["ollama", null], ["mistral", null], ["", null]]) {
      assert.equal(resolveProvider(said, targets), profile, said);
    }
  } finally {
    box.cleanup();
  }
});

test("a new OpenAI-compatible provider is checked, written to models.json next to what is there, and ready at once", async () => {
  const provider = await startProvider();
  const box = sandbox();
  try {
    for (const [input, pattern] of [
      [{ name: "deepseek", base_url: "https://api.example.com/v1", model: "m" }, /built-in provider/],
      [{ name: "Bad Name", base_url: "https://api.example.com/v1", model: "m" }, /lower-case letters/],
      [{ name: "profiles", base_url: "https://api.example.com/v1", model: "m" }, /lower-case letters/],
      [{ name: "mistral", base_url: "http://api.example.com/v1", model: "m" }, /must start with https/],
      [{ name: "mistral", base_url: "https://user:pass@api.example.com/v1", model: "m" }, /must not carry a login/],
      [{ name: "mistral", base_url: "not a url", model: "m" }, /is not a URL/],
      [{ name: "mistral", base_url: "https://api.example.com/v1", model: "" }, /model id is missing/],
    ]) {
      assert.throws(() => customProfile(input), pattern);
    }
    assert.deepEqual(customProfile({ name: "mistral", base_url: "https://api.mistral.ai/v1/", model: "mistral-large-latest" }), {
      name: "mistral",
      key_env: "MISTRAL_API_KEY",
      profile: {
        description: "mistral (OpenAI-compatible API)",
        family: "mistral",
        backends: [{ id: "mistral-api", transport: "openai-compatible", base_url: "https://api.mistral.ai/v1", api_key_env: "MISTRAL_API_KEY", model: "mistral-large-latest", family: "mistral" }],
      },
    });
    const hosted = customProfile({ name: "together-ai", base_url: "https://api.together.xyz/v1", model: "meta-llama/Llama-4", gateway: true });
    assert.equal(hosted.key_env, "TOGETHER_AI_API_KEY");
    assert.deepEqual(hosted.profile.backends[0].operator, "together-ai");
    assert.equal(hosted.profile.backends[0].gateway, true);
    assert.equal(customProfile({ name: "cohere", base_url: "https://api.cohere.com/v1", model: "command-r" }).profile.family, "cohere");
    assert.equal(customProfile({ name: "acme", base_url: "https://api.acme.test/v1", model: "command-r", family: "Cohere" }).profile.family, "cohere");

    const configPath = join(box.home, ".config/qa-coordinator/models.json");
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ limits: { max_calls_per_run: 7 }, profiles: { mine: { family: "openai", backends: [{ id: "mine-api", base_url: "https://mine.test/v1", api_key_env: "MINE_KEY", model: "gpt-x" }] } } }));

    await assert.rejects(saveKey({ custom: { name: "acme", base_url: `${provider.baseUrl}/v1`, model: "acme-large", family: "acme" }, key: BAD }, box.options), /did not accept this key/);
    assert.equal(JSON.parse(readFileSync(configPath, "utf8")).profiles.acme, undefined, "a rejected key writes no profile");

    const saved = await saveKey({ custom: { name: "acme", base_url: `${provider.baseUrl}/v1`, model: "acme-large", family: "acme" }, key: GOOD }, box.options);
    assert.equal(saved.provider, "acme");
    assert.equal(saved.family, "acme");
    assert.equal(saved.key_env, "ACME_API_KEY");
    assert.equal(saved.config_written, configPath);
    const written = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(written.limits.max_calls_per_run, 7);
    assert.ok(written.profiles.mine, "the profile that was there stays");
    assert.equal(written.profiles.acme.backends[0].api_key_env, "ACME_API_KEY");
    assert.ok(!readFileSync(configPath, "utf8").includes(GOOD), "models.json never holds a key");

    const acme = (await status({ ...box.options, checkAuth: false })).profiles.acme;
    assert.equal(acme.ready, true);
    assert.equal(acme.family, "acme");
    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["acme"] }));
    const answer = await askProfile("acme", "ping", box.options);
    assert.equal(answer.text, "CHAT_OK");

    assert.deepEqual(forgetKey("acme", box.options), { status: "forgotten", provider: "acme", key_env: "ACME_API_KEY" });
    assert.deepEqual(forgetKey("acme", box.options), { status: "no-stored-key", provider: "acme", key_env: "ACME_API_KEY" });
    assert.equal((await status({ ...box.options, checkAuth: false })).profiles.acme.ready, false);
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("the provider's answer decides: 200 ok, 401 rejected, anything else not checked", async () => {
  const provider = await startProvider();
  try {
    const backend = (raw) => normalizeProfile("p", { backends: [raw] }).backends[0];
    const open = backend({ id: "o", transport: "openai-compatible", base_url: provider.baseUrl, api_key_env: "K", model: "m" });
    assert.deepEqual(await checkApiKey(open, GOOD), { check: "ok", note: null });
    assert.deepEqual(await checkApiKey(open, BAD), { check: "rejected", note: "the provider answered HTTP 401" });
    assert.deepEqual(await checkApiKey(backend({ id: "n", transport: "openai-compatible", base_url: `${provider.baseUrl}/nolist`, api_key_env: "K", model: "m" }), GOOD), { check: "not-checked", note: "the model list answered HTTP 404" });
    assert.deepEqual(await checkApiKey(backend({ id: "d", transport: "openai-compatible", base_url: "http://127.0.0.1:9", api_key_env: "K", model: "m" }), GOOD), { check: "not-checked", note: "the provider could not be reached" });
    assert.equal((await checkApiKey(backend({ id: "r", transport: "openai-compatible", base_url: provider.baseUrl, api_key_env: "K", model: "m", key_check: false }), BAD)).check, "not-checked");

    const google = backend({ id: "g", transport: "gemini-api", base_url: `${provider.baseUrl}/google`, api_key_env: "K", model: "m" });
    assert.equal((await checkApiKey(google, GOOD)).check, "ok");
    assert.deepEqual(await checkApiKey(google, BAD), { check: "rejected", note: "the provider answered HTTP 400" });
    assert.equal(provider.seen.at(-1).headers["x-goog-api-key"], BAD);

    const anthropic = backend({ id: "a", transport: "anthropic-api", base_url: `${provider.baseUrl}/v1`, api_key_env: "K", model: "m" });
    assert.equal((await checkApiKey(anthropic, GOOD)).check, "ok");
    const sent = provider.seen.at(-1);
    assert.equal(sent.url, "/v1/models");
    assert.equal(sent.headers["x-api-key"], GOOD);
    assert.equal(sent.headers["anthropic-version"], "2026-10-21");
  } finally {
    await provider.close();
  }
});

test("the claude profile falls back to the Anthropic Messages API with a stored key", async () => {
  const provider = await startProvider();
  const box = sandbox({ QA_ANTHROPIC_BASE_URL: provider.baseUrl, ANTHROPIC_API_KEY: "session-key-must-not-be-used", ANTHROPIC_BASE_URL: "https://proxy.example" });
  try {
    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["anthropic"] }));
    const before = (await status({ ...box.options, checkAuth: false })).profiles.claude;
    assert.equal(before.ready, false, "ANTHROPIC_API_KEY of the session is not this backend's key");
    assert.equal(before.backends[1].base_url, provider.baseUrl);

    await saveKey({ provider: "anthropic", key: GOOD }, box.options);
    const answer = await askProfile("claude", "ping", { ...box.options, system: "be brief", maxOutputTokens: 1234 });
    assert.equal(answer.backend, "anthropic-api");
    assert.equal(answer.family, "anthropic");
    assert.equal(answer.model, "claude-opus-5-5");
    assert.equal(answer.text, "PONG again");
    assert.deepEqual(answer.usage, { input: 7, output: 3 });
    assert.deepEqual(answer.fallback_errors.map((error) => error.backend), ["claude-cli"]);

    const sent = provider.seen.at(-1);
    assert.equal(sent.url, "/v1/messages");
    assert.equal(sent.headers["x-api-key"], GOOD);
    assert.equal(sent.headers["anthropic-version"], "2026-10-21");
    assert.equal(sent.headers.authorization, undefined);
    assert.deepEqual(sent.body, {
      model: "claude-opus-5-5",
      max_tokens: 1234,
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
      system: "be brief",
    });

    await assert.rejects(askProfile("claude", "refuse", box.options), /anthropic-api declined the request \(cyber\)/);
    await assert.rejects(askProfile("claude", "cut", box.options), /returned empty response \(it used all 16384 output tokens before answering; raise limits\.max_output_tokens\)/);
    storeKey("QA_ANTHROPIC_API_KEY", BAD, box.env);
    await assert.rejects(askProfile("claude", "ping", box.options), /anthropic-api returned HTTP 401: authentication_error \(check the API key\)/);
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("a stored key is redacted from a CLI's error output", async () => {
  const box = sandbox();
  try {
    storeKey("DEEPSEEK_API_KEY", GOOD, box.env);
    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["*"] }));
    const leaky = join(box.top, "leaky-cli");
    writeFileSync(leaky, `#!/usr/bin/env node\nprocess.stderr.write("boom ${GOOD} boom");\nprocess.exit(1);\n`);
    chmodSync(leaky, 0o755);
    const config = join(box.top, "models.json");
    writeFileSync(config, JSON.stringify({ replace_defaults: true, profiles: { leaky: { family: "openai", backends: [{ id: "leaky", transport: "cli", command: leaky, args: [], promptMode: "stdin" }] } } }));
    await assert.rejects(askProfile("leaky", "x", { ...box.options, configPath: config }), (err) => {
      assert.match(err.message, /boom \[redacted\] boom/);
      assert.ok(!err.message.includes(GOOD));
      return true;
    });
  } finally {
    box.cleanup();
  }
});

test("connect_model through the stdio server: paste on the page, ready with no restart, forget", async () => {
  const provider = await startProvider();
  const box = sandbox({ DEEPSEEK_BASE_URL: provider.baseUrl });
  const mcp = spawnServer(box.env);
  try {
    const before = await mcp.call("coordinator_status");
    assert.equal(before.profiles.deepseek.ready, false);

    const opened = await mcp.call("connect_model", { provider: "DeepSeek" });
    assert.equal(opened.status, "open-the-page");
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/connect\/[0-9a-f]{48}$/);
    assert.equal(opened.expires_in_seconds, 300);
    assert.match(await (await fetch(opened.url)).text(), /"preset":\{"provider":"deepseek"\}/);

    const saved = await (await postJson(opened.url, { provider: "deepseek", key: GOOD })).json();
    assert.equal(saved.ok, true);
    const after = await mcp.call("coordinator_status");
    assert.equal(after.profiles.deepseek.ready, true, "the same server process sees the key");
    assert.equal(after.profiles.deepseek.backends[0].key_source, "store");
    assert.ok(!JSON.stringify(after).includes(GOOD));

    const unknown = await mcp.call("connect_model", { provider: "mistral", base_url: "https://api.mistral.ai/v1", model: "mistral-large-latest" });
    assert.match(await (await fetch(unknown.url)).text(), /"preset":\{"provider":"custom","name":"mistral","base_url":"https:\/\/api\.mistral\.ai\/v1","model":"mistral-large-latest"\}/);

    assert.deepEqual(await mcp.call("connect_model", { provider: "deepseek", forget: true }), { status: "forgotten", provider: "deepseek", key_env: "DEEPSEEK_API_KEY" });
    assert.equal((await mcp.call("coordinator_status")).profiles.deepseek.ready, false);
    assert.match((await mcp.call("connect_model", { forget: true })).error, /provider is required with forget/);
  } finally {
    mcp.close();
    box.cleanup();
    await provider.close();
  }
});

test("connect_model waits for the user when a browser opened and returns what was saved", async () => {
  const provider = await startProvider();
  const box = sandbox({ XAI_BASE_URL: provider.baseUrl });
  try {
    let address = null;
    const waiting = connectModel({ provider: "grok" }, {
      ...box.options,
      openBrowser: async (url) => { address = url; return true; },
    });
    while (!address) await new Promise((done) => setTimeout(done, 5));
    await postJson(address, { provider: "xai", key: GOOD });
    const out = await waiting;
    assert.equal(out.status, "connected");
    assert.equal(out.provider, "xai");
    assert.match(out.next, /no restart/);
    assert.ok(!JSON.stringify(out).includes(GOOD));

    let second = null;
    const expiring = connectModel({ provider: "xai", wait_seconds: 5 }, { ...box.options, openBrowser: async (url) => { second = url; return true; } });
    while (!second) await new Promise((done) => setTimeout(done, 5));
    await postJson(second, { cancel: true });
    assert.deepEqual(await expiring, { status: "cancelled" });
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("ask_model sends nothing until the project names the vendors that may read its code", async () => {
  const provider = await startProvider();
  const box = sandbox({ DEEPSEEK_BASE_URL: provider.baseUrl, DEEPSEEK_API_KEY: GOOD });
  const mcp = spawnServer(box.env);
  try {
    const refused = await mcp.call("ask_model", { profile: "deepseek", prompt: "the code" });
    assert.match(refused.error, /has not said which model vendors may read its code, so nothing was sent/);
    assert.ok(refused.error.includes(join(box.project, "qa-coordinator.project.json")));
    assert.equal(provider.seen.length, 0);
    assert.equal((await mcp.call("coordinator_status")).calls_used, 0, "a refused call uses no budget");

    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["google"] }));
    assert.match((await mcp.call("ask_model", { profile: "deepseek", prompt: "the code" })).error, /family "deepseek" is not allowed/);
    assert.equal(provider.seen.length, 0);

    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["*"] }));
    const sent = await mcp.call("ask_model", { profile: "deepseek", prompt: "the code" });
    assert.equal(sent.text, "CHAT_OK");
    assert.equal(provider.seen.length, 1);
  } finally {
    mcp.close();
    box.cleanup();
    await provider.close();
  }
});

test("the doctor finds gate commands and says who can review, and stops for nothing but a broken config", async () => {
  const box = sandbox({ DEEPSEEK_API_KEY: GOOD });
  try {
    const config = join(box.top, "models.json");
    writeFileSync(config, JSON.stringify({ replace_defaults: true, profiles: { deepseek: { family: "deepseek", backends: [{ id: "deepseek-api", base_url: "https://api.deepseek.test", api_key_env: "DEEPSEEK_API_KEY", model: "deepseek-x" }] } } }));
    box.options.configPath = config;
    const qa = join(box.project, "qa");
    mkdirSync(qa);
    writeFileSync(join(qa, "playwright.config.ts"), "export default {};\n");
    writeFileSync(join(qa, "package.json"), JSON.stringify({ scripts: { lint: "eslint .", typecheck: "tsc --noEmit", test: "vitest run", "e2e:list": "playwright test --list", dev: "vite" } }));
    writeFileSync(join(box.project, "bun.lock"), "");

    const bare = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(bare.ok, true);
    assert.deepEqual(bare.missing_required, []);
    assert.equal(bare.test_dir, qa);
    assert.deepEqual(bare.gate_commands, {
      source: "package-scripts",
      file: join(qa, "package.json"),
      section: null,
      cwd: qa,
      package_manager: "bun",
      commands: ["bun run lint", "bun run typecheck", "bun run test", "bun run e2e:list"],
    });
    assert.match(bare.checks.find((check) => check.id === "gate-commands").detail, /the run uses the scripts of .*package\.json instead/);
    assert.equal(bare.review.state, "needs-consent");
    assert.deepEqual(bare.review.consent.options, [{ family: "deepseek", profiles: ["deepseek"] }]);
    assert.equal(bare.review.consent.question, "Which model vendors may read this project's code for review?");

    writeFileSync(join(qa, "AGENTS.md"), "# QA\n\n## Checks\n\n```\nbun run --cwd qa lint\n```\n");
    const aliased = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(aliased.gate_commands.source, "instruction-file");
    assert.equal(aliased.gate_commands.section, "Checks");
    assert.equal(aliased.gate_commands.file, join(qa, "AGENTS.md"));
    assert.equal(aliased.checks.find((check) => check.id === "gate-commands").status, "ok");

    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["deepseek"] }));
    assert.deepEqual((await runDoctor({ ...box.options, checkAuth: false })).review, { state: "ready", families: ["deepseek"], consent: null, note: null });

    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["google"] }));
    assert.equal((await runDoctor({ ...box.options, checkAuth: false })).review.state, "none-allowed");

    const alone = { ...box.options, env: { ...box.env, DEEPSEEK_API_KEY: "" } };
    const nobody = await runDoctor({ ...alone, checkAuth: false });
    assert.equal(nobody.ok, true);
    assert.equal(nobody.review.state, "none-connected");

    writeFileSync(join(box.project, "qa-coordinator.project.json"), "{ broken");
    const broken = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(broken.ok, false);
    assert.deepEqual(broken.missing_required, ["model-policy", "ready-profile"]);
    assert.equal(broken.review.state, "unknown");
  } finally {
    box.cleanup();
  }
});

test("connect.mjs from a terminal: a key from a pipe, a list without keys, forget", async () => {
  const provider = await startProvider();
  const box = sandbox({ DEEPSEEK_BASE_URL: provider.baseUrl });
  try {
    // Not spawnSync: the provider stub answers from this process's event loop.
    const run = (args, input = "") => new Promise((done) => {
      const child = spawn(process.execPath, [connectScript, ...args], { env: box.env, cwd: box.project, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("close", (code) => done({ status: code, stdout, stderr }));
      child.stdin.end(input);
    });

    const piped = await run(["deepseek", "--stdin"], `${GOOD}\n`);
    assert.equal(piped.status, 0, piped.stderr);
    assert.equal(JSON.parse(piped.stdout).status, "connected");
    assert.ok(!piped.stdout.includes(GOOD) && !piped.stderr.includes(GOOD));

    const rejected = await run(["deepseek", "--stdin"], BAD);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /connect: the provider did not accept this key/);
    assert.ok(!rejected.stderr.includes(BAD));

    const list = await run(["--list"]);
    assert.equal(list.status, 0);
    assert.match(list.stdout, /^deepseek\s+deepseek\s+DEEPSEEK_API_KEY\s+key: store$/m);
    assert.match(list.stdout, /^claude\s+anthropic\s+QA_ANTHROPIC_API_KEY\s+key: none$/m);
    assert.ok(!list.stdout.includes(GOOD));

    assert.deepEqual(readStoredKeys(box.env).keys, { DEEPSEEK_API_KEY: GOOD }, "the rejected key did not replace the stored one");
    assert.equal(JSON.parse((await run(["--forget", "deepseek"])).stdout).status, "forgotten");
    assert.equal((await run(["--bogus"])).status, 2);
  } finally {
    box.cleanup();
    await provider.close();
  }
});

// A server whose answer per path is given by the test: [status, headers, body, delayMs].
async function startStub(routes) {
  const seen = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ url: req.url, authorization: req.headers.authorization || "" });
      const [code, headers, body, delay] = routes(req) || [404, {}, "{}", 0];
      setTimeout(() => { res.writeHead(code, headers); res.end(body); }, delay || 0);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }) };
}

test("a host that serves another vendor's model must be allowed by its own name too", async () => {
  const provider = await startProvider();
  const box = sandbox();
  try {
    const custom = customProfile({ name: "acme", base_url: "https://api.acme.test/v1", model: "gpt-4o" });
    assert.equal(custom.profile.family, "openai");
    assert.equal(custom.profile.backends[0].operator, "acme");
    assert.equal(customProfile({ name: "mistral", base_url: "https://api.mistral.ai/v1", model: "mistral-large-latest" }).profile.backends[0].operator, undefined);

    const saved = await saveKey({ custom: { name: "acme", base_url: `${provider.baseUrl}/v1`, model: "gpt-4o" }, key: GOOD }, box.options);
    assert.equal(saved.family, "openai");
    assert.equal(saved.operator, "acme");

    const project = join(box.project, "qa-coordinator.project.json");
    writeFileSync(project, JSON.stringify({ allowed_families: ["openai", "anthropic"] }));
    const blocked = (await status({ ...box.options, checkAuth: false })).profiles.acme;
    assert.equal(blocked.ready, false);
    assert.equal(blocked.reason, 'gateway operator "acme" is not allowed by qa-coordinator.project.json');
    await assert.rejects(askProfile("acme", "ping", box.options), /gateway operator "acme" is not allowed/);
    assert.ok(!provider.seen.some((sent) => sent.url.endsWith("/chat/completions")), "nothing reached the host");

    writeFileSync(project, JSON.stringify({ allowed_families: ["openai", "acme"] }));
    assert.equal((await askProfile("acme", "ping", box.options)).text, "CHAT_OK");
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("no caller sends a prompt while the project has not named who may read its code", async () => {
  const provider = await startProvider();
  const box = sandbox({ DEEPSEEK_BASE_URL: provider.baseUrl, DEEPSEEK_API_KEY: GOOD });
  try {
    await assert.rejects(askProfile("deepseek", "ping", box.options), /has not said which model vendors may read its code, so nothing was sent/);

    const runs = join(box.home, "runs");
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "prompt.md"), "ping");
    const script = (await new Promise((done) => {
      const child = spawn(process.execPath, [askScript, "deepseek", join(runs, "prompt.md"), join(runs, "out.md")], { env: box.env, cwd: box.project, stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      child.stderr.on("data", (chunk) => { err += chunk; });
      child.on("close", (code) => done({ code, err }));
    }));
    assert.notEqual(script.code, 0);
    assert.match(script.err, /has not said which model vendors may read its code/);
    assert.ok(!existsSync(join(runs, "out.md")));
    assert.ok(!provider.seen.some((sent) => sent.url.endsWith("/chat/completions")), "nothing reached the provider");

    writeFileSync(join(box.project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: [] }));
    await assert.rejects(askProfile("deepseek", "ping", box.options), /family "deepseek" is not allowed/);
    const none = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(none.review.state, "none-allowed");
    assert.equal(none.review.consent, null);
    assert.match(none.review.note, /allowed_families is empty/);
  } finally {
    box.cleanup();
    await provider.close();
  }
});

test("a key is not kept when its page is cancelled while the provider is asked", async () => {
  const slow = await startStub(() => [200, { "content-type": "application/json" }, JSON.stringify({ data: [] }), 400]);
  const box = sandbox({ DEEPSEEK_BASE_URL: slow.baseUrl });
  try {
    const page = await startKeyPage({ ...box.options, waitSeconds: 30 });
    const saving = postJson(page.url, { provider: "deepseek", key: GOOD }).then((res) => res.json());
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(slow.seen.length, 1, "the provider check is in flight");
    assert.deepEqual(await (await postJson(page.url, { cancel: true })).json(), { ok: true, message: "Cancelled." });
    assert.deepEqual(await page.result, { status: "cancelled" });
    await saving.catch(() => null);
    await new Promise((done) => setTimeout(done, 500));
    assert.deepEqual(storedKeyNames(box.env), []);
    assert.equal((await status({ ...box.options, checkAuth: false })).profiles.deepseek.ready, false);
  } finally {
    box.cleanup();
    await slow.close();
  }
});

test("the key check follows no redirect, wants JSON, and can ask another path", async () => {
  const stub = await startStub((req) => {
    const good = req.headers.authorization === `Bearer ${GOOD}`;
    if (req.url === "/moved/models") return [302, { location: "/v1/models" }, "", 0];
    if (req.url === "/v1/models") return [200, { "content-type": "application/json" }, JSON.stringify({ data: [] }), 0];
    if (req.url === "/portal/models") return [200, { "content-type": "text/html" }, "<html>sign in</html>", 0];
    if (req.url === "/open/models") return [200, { "content-type": "application/json" }, JSON.stringify({ data: [] }), 0];
    if (req.url === "/open/key") return good ? [200, { "content-type": "application/json" }, JSON.stringify({ data: { label: "k" } }), 0] : [401, { "content-type": "application/json" }, "{}", 0];
    return null;
  });
  try {
    const backend = (path, extra = {}) => normalizeProfile("p", { backends: [{ id: "b", transport: "openai-compatible", base_url: `${stub.baseUrl}${path}`, api_key_env: "K", model: "m", ...extra }] }).backends[0];
    assert.deepEqual(await checkApiKey(backend("/moved"), GOOD), { check: "not-checked", note: "the provider redirected the check (HTTP 302)" });
    assert.deepEqual(stub.seen.map((sent) => sent.url), ["/moved/models"], "the key did not follow the redirect");
    assert.deepEqual(await checkApiKey(backend("/portal"), GOOD), { check: "not-checked", note: "the provider's answer to the check was not JSON" });
    assert.equal((await checkApiKey(backend("/open"), BAD)).check, "ok", "a model list that needs no key says nothing");
    assert.deepEqual(await checkApiKey(backend("/open", { key_check: "/key" }), BAD), { check: "rejected", note: "the provider answered HTTP 401" });
    assert.deepEqual(await checkApiKey(backend("/open", { key_check: "/key" }), GOOD), { check: "ok", note: null });
    assert.equal(backend("/open", { key_check: "https://elsewhere.test/key" }).keyCheck, true, "only a path is taken");

    const openrouter = normalizeProfile("openrouter", (await import("../mcp/providers.mjs")).DEFAULT_CONFIG.profiles.openrouter).backends[0];
    assert.equal(openrouter.keyCheck, "/key");
  } finally {
    await stub.close();
  }
});

test("the key store is not written through a linked folder, and only its own folder is closed", { skip: process.platform === "win32" }, () => {
  const box = sandbox();
  try {
    storeKey("DEEPSEEK_API_KEY", GOOD, box.env);
    const config = join(box.home, ".config");
    assert.equal(statSync(join(config, "qa-coordinator")).mode & 0o777, 0o700);
    assert.equal(statSync(config).mode & 0o777, 0o777 & ~process.umask(), "a parent that had to be made keeps the usual mode");

    const linked = sandbox();
    try {
      const elsewhere = join(linked.top, "elsewhere");
      mkdirSync(elsewhere);
      mkdirSync(join(linked.home, ".config"));
      symlinkSync(elsewhere, join(linked.home, ".config/qa-coordinator"));
      assert.throws(() => storeKey("DEEPSEEK_API_KEY", GOOD, linked.env), /is a link or a file, not a folder/);
      assert.ok(!existsSync(join(elsewhere, "keys.json")));
      assert.ok(lstatSync(join(linked.home, ".config/qa-coordinator")).isSymbolicLink());
    } finally {
      linked.cleanup();
    }

    chmodSync(join(config, "qa-coordinator"), 0o777);
    assert.throws(() => storeKey("XAI_API_KEY", GOOD, box.env), /can be changed by other users/);
  } finally {
    box.cleanup();
  }
});

test("a path in backticks is not a gate command, and packageManager names the runner", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.project, "playwright.config.ts"), "export default {};\n");
    writeFileSync(join(box.project, "package.json"), JSON.stringify({ packageManager: "pnpm@9.1.0", scripts: { lint: "eslint .", test: "playwright test" } }));
    writeFileSync(join(box.project, "AGENTS.md"), "# QA\n\n## Checks\n\nSee `docs/checklist.md` before a release.\n");
    const doctor = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(doctor.gate_commands.source, "package-scripts");
    assert.equal(doctor.gate_commands.package_manager, "pnpm");
    assert.deepEqual(doctor.gate_commands.commands, ["pnpm run lint", "pnpm run test"]);

    writeFileSync(join(box.project, "AGENTS.md"), "# QA\n\n## Checks\n\nRun `pnpm run lint` and `pnpm test`.\n");
    const named = await runDoctor({ ...box.options, checkAuth: false });
    assert.equal(named.gate_commands.source, "instruction-file");
    assert.equal(named.gate_commands.section, "Checks");
  } finally {
    box.cleanup();
  }
});
