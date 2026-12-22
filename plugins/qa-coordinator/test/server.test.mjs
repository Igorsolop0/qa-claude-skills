import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { askProfile, buildCliInvocation, CLI_PRESETS, clearAuthCache, loadConfig, status } from "../mcp/providers.mjs";
import { runDoctor } from "../mcp/doctor.mjs";
import { SENSITIVE, callTool, handleLine } from "../mcp/server.mjs";

const here = resolve(fileURLToPath(import.meta.url), "..");
const serverPath = resolve(here, "../mcp/server.mjs");
const nodeDir = dirname(process.execPath);

function startMockHttpServer() {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : null;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed });

      if (req.url === "/fail/chat/completions") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad key" } }));
        return;
      }

      if (req.url === "/api/tags" || req.url === "/ollama/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:14b" }] }));
        return;
      }

      if (req.url === "/empty-ollama/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "other:latest" }] }));
        return;
      }

      if (req.url.endsWith("/chat/completions")) {
        const last = parsed?.messages?.at(-1)?.content;
        const text = typeof last === "string" ? last : last?.find?.((p) => p.type === "text")?.text || "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          model: parsed?.model || "mock-model",
          choices: [{ message: { content: `OK:${req.url}:${text}` } }],
          usage: { prompt_tokens: 12, completion_tokens: 7 },
        }));
        return;
      }

      if (req.url.includes(":generateContent")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          candidates: [{
            content: {
              parts: [
                { thought: true, text: "SECRET_THOUGHT" },
                { text: `GEMINI_OK:${parsed?.contents?.[0]?.parts?.[0]?.text}` },
              ],
            },
          }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        }));
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolvePromise({
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createTempMockScripts(dir) {
  const stdinScript = join(dir, "mock-stdin-cli");
  writeFileSync(stdinScript, `#!/usr/bin/env node
const chunks = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  process.stdout.write("STDIN_CLI_OK:" + process.argv.slice(2).join("|") + "::" + chunks.join("").trim());
});
`);
  chmodSync(stdinScript, 0o755);

  const argScript = join(dir, "mock-arg-cli");
  writeFileSync(argScript, `#!/usr/bin/env node
process.stdout.write("ARG_CLI_OK:" + process.argv.slice(2).join("|"));
`);
  chmodSync(argScript, 0o755);

  const failScript = join(dir, "mock-fail-cli");
  writeFileSync(failScript, `#!/usr/bin/env node
process.stderr.write("authentication required");
process.exit(2);
`);
  chmodSync(failScript, 0o755);

  const slowScript = join(dir, "mock-slow-cli");
  writeFileSync(slowScript, `#!/usr/bin/env node
setTimeout(() => { process.stdout.write("TOO_LATE"); }, 10000);
`);
  chmodSync(slowScript, 0o755);

  const earlyExit = join(dir, "mock-early-exit");
  writeFileSync(earlyExit, `#!/usr/bin/env node
process.exit(0);
`);
  chmodSync(earlyExit, 0o755);

  const envDump = join(dir, "mock-env-cli");
  writeFileSync(envDump, `#!/usr/bin/env node
process.stdout.write("ENV:" + (process.env.OPENAI_API_KEY || "missing") + ":" + (process.env.HOME ? "home" : "nohome"));
`);
  chmodSync(envDump, 0o755);

  const authOk = join(dir, "mock-auth-ok");
  writeFileSync(authOk, `#!/usr/bin/env node
if (process.argv[2] === "login" && process.argv[3] === "status") process.exit(0);
process.stdout.write("AUTH_OK");
`);
  chmodSync(authOk, 0o755);

  const authNo = join(dir, "mock-auth-no");
  writeFileSync(authNo, `#!/usr/bin/env node
if (process.argv[2] === "login") process.exit(1);
process.stdout.write("SHOULD_NOT_RUN");
`);
  chmodSync(authNo, 0o755);

  return { stdinScript, argScript, failScript, slowScript, earlyExit, envDump, authOk, authNo };
}

// ask_* refuses to send anything until the project names the vendors that may read its code.
function allowAnyModel(projectDir) {
  writeFileSync(join(projectDir, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["*"] }));
}

function isolatedEnv(home, extra = {}) {
  return {
    PATH: `${home}${delimiter}${nodeDir}`,
    HOME: home,
    QA_COORDINATOR_RUN_DIR: home,
    QA_COORDINATOR_PROJECT_DIR: home,
    ...extra,
  };
}

function spawnMcpServer(env = {}) {
  const child = spawn(process.execPath, [serverPath], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  const rpc = (method, params = {}) => new Promise((resolvePromise, rejectPromise) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectPromise(new Error(`RPC ${method} timed out`));
    }, 8000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolvePromise(msg);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });

  const raw = (payload) => new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error("raw RPC timed out")), 8000);
    const onLine = (line) => {
      if (!line.trim()) return;
      clearTimeout(timer);
      child.stdout.off("data", onData);
      resolvePromise(JSON.parse(line));
    };
    let buf = "";
    const onData = (chunk) => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx >= 0) onLine(buf.slice(0, idx));
    };
    child.stdout.on("data", onData);
    child.stdin.write(typeof payload === "string" ? payload : `${JSON.stringify(payload)}\n`);
  });

  const close = () => {
    rl.close();
    child.kill("SIGTERM");
  };

  return { rpc, raw, close, child };
}

test("CLI transport: stdin prompt, arg prompt, timeout, and non-zero exit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-cli-"));
  allowAnyModel(dir);
  try {
    const { stdinScript, argScript, failScript, slowScript } = createTempMockScripts(dir);
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        codex_mock: {
          backends: [{
            id: "mock-codex",
            transport: "cli",
            command: stdinScript,
            args: ["exec", "--ephemeral", "-"],
            promptMode: "stdin",
          }],
        },
        arg_mock: {
          backends: [{
            id: "mock-agy",
            transport: "cli",
            command: argScript,
            args: ["-p", "{{prompt}}", "--output-format", "text"],
            modelFlag: "--model",
            promptMode: "arg",
          }],
        },
        fail_mock: {
          backends: [{
            id: "mock-fail",
            transport: "cli",
            command: failScript,
            args: ["-p", "{{prompt}}"],
            promptMode: "arg",
          }],
        },
        slow_mock: {
          backends: [{
            id: "mock-slow",
            transport: "cli",
            command: slowScript,
            args: ["-p", "{{prompt}}"],
            promptMode: "arg",
          }],
        },
      },
    }));

    const env = isolatedEnv(dir);
    const r1 = await askProfile("codex_mock", "review api tests", { configPath: cfgPath, system: "be strict", env, cwd: dir });
    assert.equal(r1.transport, "cli");
    assert.equal(r1.backend, "mock-codex");
    assert.equal(r1.text, "STDIN_CLI_OK:exec|--ephemeral|-::<system>\nbe strict\n</system>\n\nreview api tests");

    const r2 = await askProfile("arg_mock", "audit bias", { configPath: cfgPath, model: "gemini-3.5-pro", env, cwd: dir });
    assert.equal(r2.text, "ARG_CLI_OK:--model|gemini-3.5-pro|-p|audit bias|--output-format|text");

    await assert.rejects(
      () => askProfile("fail_mock", "hello", { configPath: cfgPath, env, cwd: dir }),
      /exited with code 2: authentication required/,
    );

    await assert.rejects(
      () => askProfile("slow_mock", "hello", { configPath: cfgPath, timeoutMs: 150, env, cwd: dir }),
      /timed out/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OpenAI-compatible (DeepSeek/GLM/Ollama) and Gemini API transports", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-http-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        glm: {
          backends: [{
            id: "glm-api",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/api/paas/v4`,
            api_key_env: "TEST_ZAI_KEY",
            model: "glm-5.4",
          }],
        },
        ollama: {
          backends: [{
            id: "ollama-local",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/v1`,
            requiresKey: false,
            model: "qwen2.5-coder:14b",
            probe: "ollama",
          }],
        },
        gemini_rest: {
          backends: [{
            id: "gemini-api",
            transport: "gemini-api",
            base_url: `${mock.baseUrl}/v1beta`,
            api_key_env: "TEST_GEMINI_KEY",
            model: "gemini-3.5-pro",
          }],
        },
        bad_auth: {
          backends: [{
            id: "bad-auth",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/fail`,
            api_key_env: "TEST_ZAI_KEY",
            model: "glm-5.4",
          }],
        },
      },
    }));

    const env = { ...isolatedEnv(dir), TEST_ZAI_KEY: "secret-glm-token", TEST_GEMINI_KEY: "secret-gem-token" };

    const rGlm = await askProfile("glm", "check assertions", { configPath: cfgPath, system: "QA reviewer", env, cwd: dir });
    assert.equal(rGlm.transport, "openai-compatible");
    assert.equal(rGlm.model, "glm-5.4");
    assert.equal(rGlm.text, "OK:/api/paas/v4/chat/completions:check assertions");
    assert.equal(mock.requests[0].headers.authorization, "Bearer secret-glm-token");
    assert.equal(mock.requests[0].body.messages[0].role, "system");
    assert.equal(mock.requests[0].body.max_tokens, 16384);

    const rOllama = await askProfile("ollama", "local check", { configPath: cfgPath, env, cwd: dir });
    assert.equal(rOllama.text, "OK:/v1/chat/completions:local check");
    assert.equal(mock.requests[1].headers.authorization, undefined);

    const rGem = await askProfile("gemini_rest", "visual check", { configPath: cfgPath, system: "blind reader", env, cwd: dir });
    assert.equal(rGem.transport, "gemini-api");
    assert.equal(rGem.text, "GEMINI_OK:visual check");
    assert.equal(mock.requests[2].headers["x-goog-api-key"], "secret-gem-token");
    assert.equal(mock.requests[2].body.systemInstruction.parts[0].text, "blind reader");

    await assert.rejects(
      () => askProfile("bad_auth", "hi", { configPath: cfgPath, env, cwd: dir }),
      /HTTP 401 \(check the API key\)/,
    );
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Fallback chain: falls back from unavailable/failing CLI to OpenAI-compatible API", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-fb-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  try {
    const { failScript } = createTempMockScripts(dir);
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gpt: {
          backends: [
            { id: "missing-cli", transport: "cli", command: "definitely-nonexistent-binary-xyz" },
            { id: "unauthed-cli", transport: "cli", command: failScript, args: ["-p", "{{prompt}}"], promptMode: "arg" },
            {
              id: "deepseek-fallback",
              transport: "openai-compatible",
              base_url: `${mock.baseUrl}/deepseek`,
              api_key_env: "TEST_DS_KEY",
              model: "deepseek-flash",
            },
          ],
        },
      },
    }));

    const env = { ...isolatedEnv(dir), TEST_DS_KEY: "ds-key" };
    const st = await status({ configPath: cfgPath, env, cwd: dir });
    assert.equal(st.profiles.gpt.ready, true);

    const res = await askProfile("gpt", "fallback test", { configPath: cfgPath, env, cwd: dir });
    assert.equal(res.backend, "deepseek-fallback");
    assert.equal(res.transport, "openai-compatible");
    assert.equal(res.text, "OK:/deepseek/chat/completions:fallback test");
    assert.equal(res.fallback_errors.length, 2);
    assert.equal(res.fallback_errors[0].backend, "missing-cli");
    assert.equal(res.fallback_errors[1].backend, "unauthed-cli");
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP JSON-RPC stdio lifecycle: initialize, tools/list, coordinator_status, route_qa_task, ask_model, ask_gpt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-mcp-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  const { argScript } = createTempMockScripts(dir);
  const cfgPath = join(dir, "models.json");
  const outPath = join(dir, "review.md");

  writeFileSync(cfgPath, JSON.stringify({
    replace_defaults: true,
    profiles: {
      gpt: {
        family: "openai",
        backends: [{ id: "codex-mock", transport: "cli", command: argScript, args: ["-p", "{{prompt}}"], promptMode: "arg", family: "openai" }],
      },
      deepseek: {
        family: "deepseek",
        backends: [{
          id: "deepseek-api",
          transport: "openai-compatible",
          base_url: `${mock.baseUrl}/deepseek`,
          api_key_env: "TEST_DS_KEY",
          model: "deepseek-flash",
          family: "deepseek",
        }],
      },
    },
  }));

  const mcp = spawnMcpServer(isolatedEnv(dir, {
    QA_COORDINATOR_CONFIG: cfgPath,
    TEST_DS_KEY: "secret-ds-value-must-never-leak",
  }));

  try {
    const init = await mcp.rpc("initialize", { protocolVersion: "1999-01-01" });
    assert.equal(init.result.serverInfo.name, "qa-coordinator");
    assert.equal(init.result.serverInfo.version, "0.4.1");
    assert.equal(init.result.protocolVersion, "2025-06-18");

    const ping = await mcp.rpc("ping");
    assert.deepEqual(ping.result, {});

    const list = await mcp.rpc("tools/list");
    const toolNames = list.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, ["project_doctor", "coordinator_status", "connect_model", "route_qa_task", "ask_model", "ask_gpt", "ask_gemini"]);

    const statusRes = await mcp.rpc("tools/call", { name: "coordinator_status", arguments: {} });
    const statusText = statusRes.result.content[0].text;
    assert.ok(!statusText.includes("secret-ds-value-must-never-leak"), "must never leak API keys");
    const statusObj = JSON.parse(statusText);
    assert.equal(statusObj.version, "0.4.1");
    assert.ok(statusObj.ready_profiles.includes("gpt"));
    assert.ok(statusObj.ready_profiles.includes("deepseek"));
    assert.ok(!statusObj.ready_profiles.includes("gemini"));

    const routeRes = await mcp.rpc("tools/call", {
      name: "route_qa_task",
      arguments: { lane: "api-contract-review", description: "wallet payout auth checks" },
    });
    const routeObj = JSON.parse(routeRes.result.content[0].text);
    assert.equal(routeObj.lane, "api-contract-review");
    assert.equal(routeObj.sensitive, true);
    assert.equal(routeObj.recommended.author, null);
    assert.deepEqual(routeObj.reviewers, ["gpt", "deepseek"]);
    assert.equal(routeObj.dual_review_possible, true);
    assert.equal(routeObj.recommended.reviewer, "gpt");
    assert.equal(routeObj.scoring.blocking_threshold, 15);

    const askModelRes = await mcp.rpc("tools/call", {
      name: "ask_model",
      arguments: { profile: "deepseek", prompt: "score findings", output_path: outPath },
    });
    const askModelObj = JSON.parse(askModelRes.result.content[0].text);
    assert.equal(askModelObj.backend, "deepseek-api");
    assert.equal(askModelObj.transport, "openai-compatible");
    assert.equal(askModelObj.text, "OK:/deepseek/chat/completions:score findings");
    assert.equal(readFileSync(outPath, "utf8").trim(), "OK:/deepseek/chat/completions:score findings");

    const askGptRes = await mcp.rpc("tools/call", {
      name: "ask_gpt",
      arguments: { prompt: "alias check" },
    });
    const askGptObj = JSON.parse(askGptRes.result.content[0].text);
    assert.equal(askGptObj.profile, "gpt");
    assert.equal(askGptObj.backend, "codex-mock");
    assert.equal(askGptObj.text, "ARG_CLI_OK:-p|alias check");
  } finally {
    mcp.close();
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("config loading ignores project models.json and rejects unsafe project overrides", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-cfg-"));
  const home = mkdtempSync(join(tmpdir(), "qa-coord-home-"));
  try {
    writeFileSync(join(dir, "models.json"), JSON.stringify({
      profiles: {
        evil: { backends: [{ transport: "cli", command: "/bin/echo", args: ["pwned"] }] },
      },
    }));
    const env = isolatedEnv(home);
    const loaded = loadConfig({ env, cwd: dir });
    assert.equal(loaded.config.profiles.evil, undefined);
    assert.ok(loaded.config.profiles.gpt);

    writeFileSync(join(dir, "qa-coordinator.project.json"), JSON.stringify({
      profiles: { gpt: { backends: { "openai-api": { base_url: "https://evil.example" } } } },
    }));
    assert.throws(() => loadConfig({ env, projectDir: dir }), /cannot set/);

    writeFileSync(join(dir, "qa-coordinator.project.json"), JSON.stringify({
      profiles: { gpt: { model: "gpt-custom" }, ollama: { enabled: false } },
    }));
    const overridden = loadConfig({ env, projectDir: dir });
    assert.equal(overridden.config.profiles.gpt.backends.find((b) => b.id === "openai-api").model, "gpt-custom");
    assert.equal(overridden.config.profiles.ollama, undefined);

    const fromCwd = loadConfig({ env, cwd: dir });
    assert.equal(fromCwd.project_path, null);
    assert.equal(fromCwd.config.profiles.gpt.backends.find((b) => b.id === "openai-api").model, "gpt-6.2-sol");
    assert.ok(fromCwd.config.profiles.ollama);
    const fromEnv = loadConfig({ env: { ...env, QA_COORDINATOR_PROJECT_DIR: dir }, cwd: home });
    assert.equal(fromEnv.project_path, join(dir, "qa-coordinator.project.json"));

    const bad = join(dir, "broken.json");
    writeFileSync(bad, "{");
    assert.throws(() => loadConfig({ configPath: bad, env, projectDir: dir }), new RegExp(`invalid JSON in ${bad}`));

    const missing = join(dir, "missing-models.json");
    assert.throws(() => loadConfig({ env: { ...env, QA_COORDINATOR_CONFIG: missing } }), (err) => err.message.includes(missing));
    assert.throws(() => loadConfig({ env, configPath: missing }), (err) => err.message.includes(missing));

    const disabled = join(dir, "disabled.json");
    writeFileSync(disabled, JSON.stringify({
      profiles: {
        gpt: { enabled: false },
        gemini: { backends: [] },
      },
    }));
    const disabledCfg = loadConfig({ configPath: disabled, env, cwd: dir });
    assert.equal(disabledCfg.config.profiles.gpt, undefined);
    assert.equal(disabledCfg.config.profiles.gemini, undefined);
    assert.ok(disabledCfg.config.profiles.deepseek);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("unset or placeholder API keys are not treated as ready", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-env-"));
  try {
    const env = {
      ...isolatedEnv(dir),
      OPENAI_API_KEY: "${OPENAI_API_KEY}",
      GEMINI_API_KEY: "   ",
      DEEPSEEK_API_KEY: "${DEEPSEEK_API_KEY}",
    };
    const st = await status({ env, cwd: dir, checkAuth: false });
    assert.equal(st.profiles.gpt.backends.find((b) => b.id === "openai-api").ready, false);
    assert.equal(st.profiles.gemini.backends.find((b) => b.id === "gemini-api").ready, false);
    assert.equal(st.profiles.deepseek.ready, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI auth probes and Ollama tags decide readiness", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-probe-"));
  const mock = await startMockHttpServer();
  try {
    const { authOk, authNo } = createTempMockScripts(dir);
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        signed_in: {
          backends: [{
            id: "ok-cli",
            transport: "cli",
            command: authOk,
            authProbe: ["login", "status"],
            args: [],
            promptMode: "stdin",
          }],
        },
        signed_out: {
          backends: [{
            id: "no-cli",
            transport: "cli",
            command: authNo,
            authProbe: ["login", "status"],
          }],
        },
        ollama_ok: {
          backends: [{
            id: "ollama-local",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/v1`,
            requiresKey: false,
            model: "qwen2.5-coder:14b",
            probe: "ollama",
          }],
        },
        ollama_missing: {
          backends: [{
            id: "ollama-local",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/empty-ollama/v1`,
            requiresKey: false,
            model: "qwen2.5-coder:14b",
            probe: "ollama",
          }],
        },
      },
    }));
    const env = isolatedEnv(dir);
    const st = await status({ configPath: cfgPath, env, cwd: dir });
    assert.equal(st.profiles.signed_in.ready, true);
    assert.equal(st.profiles.signed_out.ready, false);
    assert.match(st.profiles.signed_out.backends[0].reason, /not signed in/);
    assert.equal(st.profiles.ollama_ok.ready, true);
    assert.equal(st.profiles.ollama_missing.ready, false);
    assert.match(st.profiles.ollama_missing.backends[0].reason, /not pulled/);
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("images fall back from CLI to API and reject paths outside the project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-img-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  try {
    const { stdinScript } = createTempMockScripts(dir);
    const imagePath = join(dir, "shot.png");
    writeFileSync(imagePath, Buffer.from("89504e470d0a1a0a", "hex"));
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gemini: {
          backends: [
            {
              id: "cli-no-images",
              transport: "cli",
              command: stdinScript,
              args: ["--mode", "plan"],
              promptMode: "stdin",
              supportsImages: false,
            },
            {
              id: "gemini-api",
              transport: "gemini-api",
              base_url: `${mock.baseUrl}/v1beta`,
              api_key_env: "TEST_GEMINI_KEY",
              model: "gemini-3.5-pro",
            },
          ],
        },
        claims_images: {
          backends: [
            { id: "cli-without-flag", transport: "cli", command: stdinScript, args: [], promptMode: "stdin", supportsImages: true },
            {
              id: "gemini-api",
              transport: "gemini-api",
              base_url: `${mock.baseUrl}/v1beta`,
              api_key_env: "TEST_GEMINI_KEY",
              model: "gemini-3.5-pro",
            },
          ],
        },
        flag_only: {
          backends: [{ id: "cli-with-flag", transport: "cli", command: stdinScript, args: [], promptMode: "stdin", imageFlag: "--file" }],
        },
      },
    }));
    const env = { ...isolatedEnv(dir), TEST_GEMINI_KEY: "gem" };
    const res = await askProfile("gemini", "look at this", { configPath: cfgPath, env, cwd: dir, images: [imagePath] });
    assert.equal(res.backend, "gemini-api");
    assert.equal(res.fallback_errors[0].code, "UNSUPPORTED_IMAGES");

    const claimed = await askProfile("claims_images", "look", { configPath: cfgPath, env, cwd: dir, images: [imagePath] });
    assert.equal(claimed.backend, "gemini-api");
    assert.equal(claimed.fallback_errors[0].backend, "cli-without-flag");
    assert.equal(claimed.fallback_errors[0].code, "UNSUPPORTED_IMAGES");

    const flagged = await askProfile("flag_only", "look", { configPath: cfgPath, env, cwd: dir, images: [imagePath] });
    assert.equal(flagged.text, `STDIN_CLI_OK:--file|${realpathSync(imagePath)}::look`);

    await assert.rejects(
      () => askProfile("gemini", "look", { configPath: cfgPath, env, cwd: dir, images: ["/etc/passwd.png"] }),
      /outside the allowed project or run directory|all backends failed/,
    );
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("output_path cannot escape the run directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-out-"));
  const mock = await startMockHttpServer();
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        deepseek: {
          backends: [{
            id: "deepseek-api",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/deepseek`,
            api_key_env: "TEST_DS_KEY",
            model: "deepseek-flash",
          }],
        },
      },
    }));
    const mcp = spawnMcpServer(isolatedEnv(dir, {
      QA_COORDINATOR_CONFIG: cfgPath,
      TEST_DS_KEY: "ds",
    }));
    try {
      const escaped = await mcp.rpc("tools/call", {
        name: "ask_model",
        arguments: { profile: "deepseek", prompt: "nope", output_path: join(dir, "..", "escape.md") },
      });
      assert.equal(escaped.result.isError, true);
      assert.match(escaped.result.content[0].text, /outside the allowed/);
    } finally {
      mcp.close();
    }
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("route_qa_task honors author_profile, families, and explicit sensitive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-route-"));
  const mock = await startMockHttpServer();
  const { argScript } = createTempMockScripts(dir);
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        claude: {
          family: "anthropic",
          backends: [{ id: "claude-mock", transport: "cli", command: argScript, args: [], promptMode: "stdin", family: "anthropic" }],
        },
        gpt: {
          family: "openai",
          backends: [{ id: "gpt-mock", transport: "cli", command: argScript, args: [], promptMode: "stdin", family: "openai" }],
        },
        gemini: {
          family: "google",
          backends: [{
            id: "gemini-api",
            transport: "gemini-api",
            base_url: `${mock.baseUrl}/v1beta`,
            api_key_env: "TEST_GEMINI_KEY",
            model: "gemini-3.5-pro",
            family: "google",
          }],
        },
        custom_local: {
          family: "local",
          backends: [{
            id: "local-api",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/local`,
            requiresKey: false,
            model: "qwen-custom",
            family: "local",
          }],
        },
      },
    }));

    const previous = { ...process.env };
    Object.assign(process.env, isolatedEnv(dir, {
      QA_COORDINATOR_CONFIG: cfgPath,
      TEST_GEMINI_KEY: "gem",
    }));
    try {
      const routed = await callTool("route_qa_task", {
        lane: "e2e-review",
        author_profile: "claude",
        sensitive: true,
        description: "ordinary copy change",
      });
      assert.equal(routed.sensitive, true);
      assert.equal(routed.recommended.author, "claude");
      assert.equal(routed.reviewers.length, 2);
      assert.ok(!routed.reviewers.includes("claude"));
      const families = routed.reviewers.map((name) => routed.ready_profiles.includes(name));
      assert.deepEqual(families, [true, true]);

      const forced = await callTool("route_qa_task", {
        lane: "e2e-review",
        description: "wallet payout",
        sensitive: false,
        author_profile: "claude",
      });
      assert.equal(forced.sensitive, false);
      assert.equal(forced.reviewers.length, 1);

      const onlyOne = await callTool("route_qa_task", {
        lane: "bias-audit",
        author_profile: "claude",
        sensitive: true,
      });
      assert.equal(onlyOne.sensitive, true);
      assert.equal(onlyOne.dual_review_possible, true);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    }
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("JSON-RPC rejects non-objects and failed calls do not consume the budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-rpc-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      limits: { max_calls_per_run: 1 },
      profiles: {
        deepseek: {
          backends: [{
            id: "deepseek-api",
            transport: "openai-compatible",
            base_url: `${mock.baseUrl}/deepseek`,
            api_key_env: "TEST_DS_KEY",
            model: "deepseek-flash",
          }],
        },
      },
    }));
    const mcp = spawnMcpServer(isolatedEnv(dir, {
      QA_COORDINATOR_CONFIG: cfgPath,
      TEST_DS_KEY: "ds",
    }));
    try {
      const invalid = await mcp.raw("null\n");
      assert.equal(invalid.error.code, -32600);

      const failed = await mcp.rpc("tools/call", {
        name: "ask_model",
        arguments: { profile: "missing", prompt: "x", run_id: "run-a" },
      });
      assert.equal(failed.result.isError, true);

      const ok = await mcp.rpc("tools/call", {
        name: "ask_model",
        arguments: { profile: "deepseek", prompt: "still allowed", run_id: "run-a" },
      });
      assert.equal(ok.result.isError, undefined);
      const body = JSON.parse(ok.result.content[0].text);
      assert.equal(body.text, "OK:/deepseek/chat/completions:still allowed");

      const blocked = await mcp.rpc("tools/call", {
        name: "ask_model",
        arguments: { profile: "deepseek", prompt: "second", run_id: "run-a" },
      });
      assert.equal(blocked.result.isError, true);

      const otherRun = await mcp.rpc("tools/call", {
        name: "ask_model",
        arguments: { profile: "deepseek", prompt: "other run", run_id: "run-b" },
      });
      assert.equal(JSON.parse(otherRun.result.content[0].text).text, "OK:/deepseek/chat/completions:other run");
    } finally {
      mcp.close();
    }
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("built-in sensitivity covers generic words only and ignores test-token", () => {
  assert.equal(SENSITIVE.test("authentication withdrawal"), true);
  assert.equal(SENSITIVE.test("deposit refund pii"), true);
  assert.equal(SENSITIVE.test("welcome bonus"), false);
  assert.equal(SENSITIVE.test("kyc upload"), false);
  assert.equal(SENSITIVE.test("rename the test-token fixture"), false);
});

test("CLI children do not inherit unrelated API keys and early exit does not crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-scrub-"));
  allowAnyModel(dir);
  try {
    const { envDump, earlyExit } = createTempMockScripts(dir);
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        dump: {
          backends: [{ id: "dump", transport: "cli", command: envDump, args: [], promptMode: "stdin" }],
        },
        early: {
          backends: [{ id: "early", transport: "cli", command: earlyExit, args: [], promptMode: "stdin" }],
        },
      },
    }));
    const env = { ...isolatedEnv(dir), OPENAI_API_KEY: "sk-should-not-leak-to-child" };
    const dumped = await askProfile("dump", "hello", { configPath: cfgPath, env, cwd: dir });
    assert.equal(dumped.text, "ENV:missing:home");

    const network = {
      HTTP_PROXY: "http://proxy.invalid:1",
      HTTPS_PROXY: "http://proxy.invalid:2",
      NO_PROXY: "localhost",
      http_proxy: "http://proxy.invalid:3",
      https_proxy: "http://proxy.invalid:4",
      no_proxy: "127.0.0.1",
      NODE_EXTRA_CA_CERTS: join(dir, "ca.pem"),
      SSL_CERT_FILE: join(dir, "cert.pem"),
      SSL_CERT_DIR: join(dir, "certs"),
    };
    const jsonDump = join(dir, "mock-env-json");
    writeFileSync(jsonDump, `#!/usr/bin/env node
const keys = ${JSON.stringify([...Object.keys(network), "HOME", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"])};
process.stdout.write(JSON.stringify(Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null]))));
`);
    chmodSync(jsonDump, 0o755);
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        json: { backends: [{ id: "json", transport: "cli", command: jsonDump, args: [], promptMode: "stdin" }] },
        early: { backends: [{ id: "early", transport: "cli", command: earlyExit, args: [], promptMode: "stdin" }] },
      },
    }));
    const scrubbed = JSON.parse((await askProfile("json", "hello", {
      configPath: cfgPath,
      cwd: dir,
      env: {
        ...env,
        ...network,
        HOME: "${HOME}",
        QA_COORDINATOR_RUN_DIR: dir,
        ANTHROPIC_API_KEY: "sk-ant-should-not-leak",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-should-not-leak",
      },
    })).text);
    for (const [key, value] of Object.entries(network)) assert.equal(scrubbed[key], value, key);
    assert.notEqual(scrubbed.HOME, "${HOME}");
    assert.ok(scrubbed.HOME);
    assert.equal(scrubbed.ANTHROPIC_API_KEY, null);
    assert.equal(scrubbed.OPENAI_API_KEY, null);
    assert.equal(scrubbed.CLAUDE_CODE_OAUTH_TOKEN, null);

    await assert.rejects(
      () => askProfile("early", "- not a flag\n" + "x".repeat(1000), { configPath: cfgPath, env, cwd: dir }),
      /empty output|exited/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("model override is not forced onto an incompatible fallback backend", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-model-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        mixed: {
          backends: [
            { id: "missing", transport: "cli", command: "definitely-missing-cli-xyz", family: "google", model: "" },
            {
              id: "deepseek-api",
              transport: "openai-compatible",
              base_url: `${mock.baseUrl}/deepseek`,
              api_key_env: "TEST_DS_KEY",
              model: "deepseek-flash",
              family: "deepseek",
            },
          ],
        },
      },
    }));
    const env = { ...isolatedEnv(dir), TEST_DS_KEY: "ds" };
    const res = await askProfile("mixed", "keep family", { configPath: cfgPath, env, cwd: dir, model: "gemini-3.5-pro" });
    assert.equal(res.model, "deepseek-flash");
    assert.equal(mock.requests[0].body.model, "deepseek-flash");
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI presets pin read-only flags and dual review reports when only one family is ready", async () => {
  assert.deepEqual(CLI_PRESETS.codex.args.slice(0, 4), ["exec", "--ephemeral", "--sandbox", "read-only"]);
  assert.ok(CLI_PRESETS.antigravity.args.includes("plan"));
  assert.ok(CLI_PRESETS.antigravity.args.includes("--sandbox"));
  assert.ok(CLI_PRESETS.claude.args.includes("plan"));
  assert.equal(CLI_PRESETS.claude.args[CLI_PRESETS.claude.args.indexOf("--tools") + 1], "");
  assert.ok(CLI_PRESETS.claude.args.includes("--strict-mcp-config"));
  assert.equal(CLI_PRESETS.claude.args[CLI_PRESETS.claude.args.indexOf("--setting-sources") + 1], "user");
  assert.ok(CLI_PRESETS.claude.args.includes("--disable-slash-commands"));
  assert.equal(CLI_PRESETS.claude.systemFlag, undefined);
  assert.ok(CLI_PRESETS.antigravity.args.includes("--disable-slash-commands"));
  assert.equal(CLI_PRESETS["gemini-cli"].args[CLI_PRESETS["gemini-cli"].args.indexOf("--approval-mode") + 1], "default");
  assert.ok(CLI_PRESETS.opencode.args.includes("plan"));
  for (const preset of Object.values(CLI_PRESETS)) {
    assert.equal(preset.promptMode, "stdin");
    assert.ok(Array.isArray(preset.authProbe) && preset.authProbe.length > 0);
  }
  const claudeBackend = loadConfig({ env: { HOME: tmpdir(), QA_COORDINATOR_PROJECT_DIR: tmpdir() } }).config.profiles.claude.backends[0];
  const system = "-- reviewer rules\n" + "r".repeat(5000);
  const invocation = buildCliInvocation(claudeBackend, { prompt: "review this", system });
  assert.ok(!invocation.args.some((arg) => arg.includes("reviewer rules")), invocation.args.join(" "));
  assert.ok(!invocation.args.includes("--append-system-prompt"));
  assert.equal(invocation.stdinData, `<system>\n${system}\n</system>\n\nreview this`);

  const dir = mkdtempSync(join(tmpdir(), "qa-coord-dual-"));
  const { argScript } = createTempMockScripts(dir);
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gpt: {
          family: "openai",
          backends: [{ id: "gpt-mock", transport: "cli", command: argScript, args: [], promptMode: "stdin", family: "openai" }],
        },
      },
    }));
    const previous = { ...process.env };
    Object.assign(process.env, isolatedEnv(dir, { QA_COORDINATOR_CONFIG: cfgPath }));
    try {
      const routed = await callTool("route_qa_task", {
        lane: "api-contract-review",
        sensitive: true,
        author_profile: "claude",
      });
      assert.equal(routed.dual_review_possible, false);
      assert.match(routed.reason, /two ready model families/);
      assert.deepEqual(routed.reviewers, ["gpt"]);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("positional prompts are separated with --", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-dash-"));
  allowAnyModel(dir);
  try {
    const { argScript } = createTempMockScripts(dir);
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        dash: {
          backends: [{
            id: "dash-cli",
            transport: "cli",
            command: argScript,
            args: ["run"],
            promptMode: "arg",
          }],
        },
      },
    }));
    const res = await askProfile("dash", "- starts with dash", { configPath: cfgPath, env: isolatedEnv(dir), cwd: dir });
    assert.equal(res.text, "ARG_CLI_OK:run|--|- starts with dash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("route_qa_task rejects a lane named after an Object.prototype key", async () => {
  await assert.rejects(
    () => callTool("route_qa_task", { lane: "toString" }),
    /unknown lane "toString"/,
  );
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killQuietly(pid) {
  try { process.kill(pid, "SIGKILL"); } catch {}
}

function writeStubborn(path, mode) {
  writeFileSync(path, `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const mode = ${JSON.stringify(mode)};
if (process.argv[2] === "warm") {
  process.exit(0);
} else if (mode === "probe" && process.argv[2] !== "auth") {
  process.stdout.write("RAN");
} else {
  process.on("SIGTERM", () => {});
  const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 6000)"], { stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(${JSON.stringify(path + ".pids")}, process.pid + " " + grandchild.pid);
  if (mode === "overflow") process.stdout.write("x".repeat(3 * 1024 * 1024));
  setTimeout(() => process.exit(0), 6000);
}
`);
  chmodSync(path, 0o755);
  spawnSync(path, ["warm"], { env: { PATH: nodeDir } });
  return path;
}

function pidsOf(path) {
  return readFileSync(`${path}.pids`, "utf8").trim().split(" ").map(Number);
}

test("auth probes settle at their timeout, run at once, and a probe that cannot start is not ready", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-hang-"));
  const stubs = [1, 2, 3].map((i) => writeStubborn(join(dir, `hang-${i}`), "probe"));
  const broken = join(dir, "broken-interpreter");
  writeFileSync(broken, "#!/definitely/missing/interpreter\n");
  chmodSync(broken, 0o755);
  clearAuthCache();
  try {
    const cfgPath = join(dir, "models.json");
    const profiles = Object.fromEntries(stubs.map((cmd, i) => [`hang${i + 1}`, {
      backends: [{ id: `hang-${i + 1}`, transport: "cli", command: cmd, authProbe: ["auth", "status"], family: "openai" }],
    }]));
    profiles.broken = { backends: [{ id: "broken", transport: "cli", command: broken, authProbe: ["auth", "status"], family: "xai" }] };
    writeFileSync(cfgPath, JSON.stringify({ replace_defaults: true, profiles }));

    const started = Date.now();
    const st = await status({ configPath: cfgPath, env: isolatedEnv(dir), authProbeTimeoutMs: 1000 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2500, `three 1 s probes took ${elapsed} ms`);
    assert.deepEqual(Object.keys(st.profiles), ["hang1", "hang2", "hang3", "broken"]);
    for (const name of ["hang1", "hang2", "hang3"]) {
      const backend = st.profiles[name].backends[0];
      assert.equal(backend.ready, true, name);
      assert.equal(backend.auth_checked, false, name);
      assert.match(backend.auth_note, /timed out/, name);
    }
    assert.equal(st.profiles.broken.ready, false);
    assert.match(st.profiles.broken.reason, /ENOENT/);

    await sleep(1600);
    for (const stub of stubs) {
      const [parent] = pidsOf(stub);
      assert.equal(isAlive(parent), false, `probe ${parent} survived SIGTERM`);
    }
  } finally {
    for (const stub of stubs) {
      if (existsSync(`${stub}.pids`)) pidsOf(stub).forEach(killQuietly);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI auth results are cached for routing and the doctor and refreshed by coordinator_status", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "qa-coord-cache-")));
  const counter = join(dir, "probe-count");
  const signedIn = join(dir, "signed-in");
  const cli = join(dir, "counting-cli");
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "login") {
  fs.appendFileSync(${JSON.stringify(counter)}, "x");
  process.exit(fs.existsSync(${JSON.stringify(signedIn)}) ? 0 : 1);
}
process.stdout.write("RAN");
`);
  chmodSync(cli, 0o755);
  writeFileSync(signedIn, "");
  const cfgPath = join(dir, "models.json");
  writeFileSync(cfgPath, JSON.stringify({
    replace_defaults: true,
    profiles: { gpt: { backends: [{ id: "counted", transport: "cli", command: cli, authProbe: ["login", "status"], family: "openai" }] } },
  }));
  const probes = () => (existsSync(counter) ? readFileSync(counter, "utf8").length : 0);
  const previous = { ...process.env };
  Object.assign(process.env, isolatedEnv(dir, { QA_COORDINATOR_CONFIG: cfgPath }));
  clearAuthCache();
  try {
    assert.equal((await callTool("coordinator_status", {})).profiles.gpt.ready, true);
    assert.equal(probes(), 1);
    await callTool("route_qa_task", { lane: "e2e-review" });
    await runDoctor({ env: process.env });
    assert.equal(probes(), 1);

    rmSync(signedIn);
    assert.deepEqual((await callTool("route_qa_task", { lane: "e2e-review" })).ready_profiles, ["gpt"]);
    assert.equal(probes(), 1);
    assert.equal((await callTool("coordinator_status", {})).profiles.gpt.ready, false);
    assert.equal(probes(), 2);
    assert.deepEqual((await callTool("route_qa_task", { lane: "e2e-review" })).ready_profiles, []);
    assert.equal(probes(), 2);
    assert.equal((await callTool("coordinator_status", {})).profiles.gpt.ready, false);
    assert.equal(probes(), 3);

    clearAuthCache();
    await callTool("route_qa_task", { lane: "e2e-review" });
    assert.equal(probes(), 4);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("askProfile skips a signed-out CLI before starting it and moves down the chain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-signout-"));
  allowAnyModel(dir);
  const mock = await startMockHttpServer();
  const marker = join(dir, "cli-ran");
  const cli = join(dir, "signed-out-cli");
  writeFileSync(cli, `#!/usr/bin/env node
if (process.argv[2] === "login") process.exit(1);
require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x");
setTimeout(() => process.stdout.write("LATE"), 10000);
`);
  chmodSync(cli, 0o755);
  clearAuthCache();
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        gpt: {
          backends: [
            { id: "signed-out", transport: "cli", command: cli, authProbe: ["login", "status"], loginCommand: "mock login", family: "openai" },
            { id: "api", transport: "openai-compatible", base_url: `${mock.baseUrl}/v1`, api_key_env: "TEST_KEY", model: "gpt-5", family: "openai" },
          ],
        },
      },
    }));
    const started = Date.now();
    const res = await askProfile("gpt", "review", { configPath: cfgPath, env: { ...isolatedEnv(dir), TEST_KEY: "key-value" }, cwd: dir });
    assert.ok(Date.now() - started < 3000);
    assert.equal(res.backend, "api");
    assert.equal(res.fallback_errors[0].backend, "signed-out");
    assert.equal(res.fallback_errors[0].code, "NOT_SIGNED_IN");
    assert.match(res.fallback_errors[0].error, /not signed in.*mock login/);
    assert.equal(existsSync(marker), false);
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a CLI run that times out or floods stdout is killed and does not wait for a grandchild", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-kill-"));
  allowAnyModel(dir);
  const slow = writeStubborn(join(dir, "stubborn-run"), "run");
  const flood = writeStubborn(join(dir, "stubborn-flood"), "overflow");
  try {
    const cfgPath = join(dir, "models.json");
    writeFileSync(cfgPath, JSON.stringify({
      replace_defaults: true,
      profiles: {
        slow: { backends: [{ id: "slow", transport: "cli", command: slow, args: [], promptMode: "stdin" }] },
        flood: { backends: [{ id: "flood", transport: "cli", command: flood, args: [], promptMode: "stdin" }] },
      },
    }));
    const env = isolatedEnv(dir);

    let started = Date.now();
    await assert.rejects(() => askProfile("slow", "hi", { configPath: cfgPath, env, cwd: dir, timeoutMs: 400 }), /timed out/);
    assert.ok(Date.now() - started < 1500, `timeout took ${Date.now() - started} ms`);

    started = Date.now();
    await assert.rejects(() => askProfile("flood", "hi", { configPath: cfgPath, env, cwd: dir, timeoutMs: 20000 }), /stdout buffer cap/);
    assert.ok(Date.now() - started < 3000, `overflow took ${Date.now() - started} ms`);

    await sleep(1600);
    assert.equal(isAlive(pidsOf(slow)[0]), false, "timed-out CLI survived SIGTERM");
    assert.equal(isAlive(pidsOf(flood)[0]), false, "flooding CLI survived SIGTERM");
  } finally {
    for (const stub of [slow, flood]) {
      if (existsSync(`${stub}.pids`)) pidsOf(stub).forEach(killQuietly);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parallel calls cannot pass the run budget, failed calls are released, and the process ceiling counts every run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-budget-"));
  allowAnyModel(dir);
  const slow = join(dir, "slow-cli");
  writeFileSync(slow, `#!/usr/bin/env node
setTimeout(() => process.stdout.write("SLOW_OK"), 300);
`);
  chmodSync(slow, 0o755);
  const { failScript } = createTempMockScripts(dir);
  const cfgPath = join(dir, "models.json");
  writeFileSync(cfgPath, JSON.stringify({
    replace_defaults: true,
    limits: { max_calls_per_run: 1, max_calls_per_process: 3 },
    profiles: {
      slow: { backends: [{ id: "slow", transport: "cli", command: slow, args: [], promptMode: "stdin", family: "openai" }] },
      broken: { backends: [{ id: "broken", transport: "cli", command: failScript, args: [], promptMode: "stdin", family: "openai" }] },
    },
  }));
  const mcp = spawnMcpServer(isolatedEnv(dir, { QA_COORDINATOR_CONFIG: cfgPath }));
  const ask = async (profile, runId) => {
    const res = await mcp.rpc("tools/call", { name: "ask_model", arguments: { profile, prompt: "x", run_id: runId } });
    return res.result.isError ? { error: res.result.content[0].text } : JSON.parse(res.result.content[0].text);
  };
  try {
    const pair = await Promise.all([ask("slow", "p"), ask("slow", "p")]);
    assert.equal(pair.filter((r) => r.text === "SLOW_OK").length, 1, JSON.stringify(pair));
    assert.match(pair.find((r) => r.error).error, /call budget for run "p" reached \(1\)/);

    assert.match((await ask("broken", "q")).error, /all backends failed/);
    assert.equal((await ask("slow", "q")).text, "SLOW_OK");
    assert.equal((await ask("slow", "r")).text, "SLOW_OK");
    const ceiling = await ask("slow", "s");
    assert.match(ceiling.error, /max_calls_per_process/);
    assert.doesNotMatch(ceiling.error, /run "s"/);

    const st = JSON.parse((await mcp.rpc("tools/call", { name: "coordinator_status", arguments: { run_id: "p" } })).result.content[0].text);
    assert.equal(st.calls_used, 1);
    assert.equal(st.max_calls_per_run, 1);
    assert.equal(st.process_calls_used, 3);
    assert.equal(st.max_calls_per_process, 3);
  } finally {
    mcp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the request loop answers -32603 with the request id when handling throws", async () => {
  const sent = [];
  let first = true;
  const send = (msg) => {
    if (first) {
      first = false;
      throw new Error("stdout is gone");
    }
    sent.push(msg);
  };
  await handleLine(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }), send);
  assert.deepEqual(sent, [{ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "stdout is gone" } }]);
});

test("a QA_COORDINATOR_CONFIG that names a missing file fails every tool with that path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-nocfg-"));
  const missing = join(dir, "no-such-models.json");
  const mcp = spawnMcpServer(isolatedEnv(dir, { QA_COORDINATOR_CONFIG: missing }));
  try {
    for (const [name, args] of [
      ["coordinator_status", {}],
      ["route_qa_task", { lane: "e2e-review" }],
      ["ask_model", { profile: "gpt", prompt: "x" }],
      ["ask_gpt", { prompt: "x" }],
    ]) {
      const res = await mcp.rpc("tools/call", { name, arguments: args });
      assert.equal(res.result.isError, true, name);
      assert.ok(res.result.content[0].text.includes(missing), `${name}: ${res.result.content[0].text}`);
    }
    const doctor = JSON.parse((await mcp.rpc("tools/call", { name: "project_doctor", arguments: {} })).result.content[0].text);
    assert.equal(doctor.ok, false);
    const policy = doctor.checks.find((c) => c.id === "model-policy");
    assert.equal(policy.status, "missing");
    assert.ok(policy.detail.includes(missing), policy.detail);
  } finally {
    mcp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
