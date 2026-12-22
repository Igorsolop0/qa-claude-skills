import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askProfile } from "../mcp/providers.mjs";
import { askTimeoutMs, callTool } from "../mcp/server.mjs";

const TRANSPORTS = ["openai-compatible", "gemini-api", "anthropic-api"];
const JSON_HEADERS = { "Content-Type": "application/json" };

const ANSWERS = {
  stall: (res) => { res.writeHead(200, JSON_HEADERS); res.write("\n"); },
  drop: (res) => { res.writeHead(200, JSON_HEADERS); res.write("\n"); setTimeout(() => res.destroy(), 50); },
  html: (res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html>SECRET_PAGE</html>"); },
  blank: (res) => { res.writeHead(200, JSON_HEADERS); res.end("\n\n"); },
  empty: (res, transport) => {
    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify({
      "openai-compatible": { choices: [{ finish_reason: "stop", message: { content: "" } }], usage: { completion_tokens: 42 } },
      "gemini-api": { candidates: [{ finishReason: "SAFETY", content: { parts: [] } }], usageMetadata: { candidatesTokenCount: 42 } },
      "anthropic-api": { stop_reason: "end_turn", content: [], usage: { output_tokens: 42 } },
    }[transport]));
  },
  ok: (res) => {
    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify({ model: "m", choices: [{ message: { content: "FINE" } }], usage: { prompt_tokens: 1, completion_tokens: 2 } }));
  },
};

async function withBox(run) {
  const dir = mkdtempSync(join(tmpdir(), "qa-coord-diag-"));
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const [, transport, kind] = req.url.split("/");
      ANSWERS[kind](res, transport);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profiles = {};
  for (const transport of TRANSPORTS) {
    for (const kind of Object.keys(ANSWERS)) {
      profiles[`${transport}-${kind}`] = {
        backends: [{ id: "api", transport, base_url: `${base}/${transport}/${kind}`, api_key_env: "TEST_DIAG_KEY", model: "m", family: "openai" }],
      };
    }
  }
  const config = join(dir, "models.json");
  writeFileSync(config, JSON.stringify({ replace_defaults: true, profiles }));
  writeFileSync(join(dir, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["openai"] }));
  const runs = join(dir, "runs");
  const env = { HOME: dir, QA_COORDINATOR_CONFIG: config, QA_COORDINATOR_PROJECT_DIR: dir, QA_COORDINATOR_RUN_DIR: runs, TEST_DIAG_KEY: "SECRET_KEY" };
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    await run({ env, runs });
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    rmSync(dir, { recursive: true, force: true });
  }
}

const readLogs = (runs) => {
  const dir = join(runs, "calls");
  return existsSync(dir) ? readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8"))) : [];
};

for (const transport of TRANSPORTS) {
  test(`${transport}: a lost, unreadable or empty answer each names its own cause`, async () => {
    await withBox(async ({ env }) => {
      const failure = (kind) => askProfile(`${transport}-${kind}`, "x", { env, timeoutMs: kind === "stall" ? 300 : 5000 }).then(
        () => assert.fail(`${kind} must fail`),
        (err) => err.message,
      );
      const [stall, drop, html, blank, empty] = await Promise.all(["stall", "drop", "html", "blank", "empty"].map(failure));
      assert.match(stall, /timed out after 0\.3s/);
      assert.match(drop, /connection was dropped before the answer was complete/);
      assert.match(html, /HTTP 200 with a body that is not JSON/);
      assert.doesNotMatch(html, /SECRET_PAGE/);
      assert.match(blank, /HTTP 200 with an empty body/);
      assert.match(empty, /returned empty response \(.*reason "(stop|SAFETY|end_turn)", 42 output tokens\)/);
      for (const message of [stall, drop, html, blank]) assert.doesNotMatch(message, /returned empty response/);
    });
  });
}

test("timeout_ms below the floor is raised, but never above the configured default", () => {
  assert.equal(askTimeoutMs(undefined, {}), 300_000);
  assert.equal(askTimeoutMs(60_000, {}), 120_000);
  assert.equal(askTimeoutMs(600_000, {}), 600_000);
  assert.equal(askTimeoutMs(1_000, { timeout_seconds: 30 }), 30_000);
  for (const invalid of [0, -5, Number.NaN, "60000", null]) assert.equal(askTimeoutMs(invalid, {}), 300_000);
});

test("every model call leaves a private record, whether it answers or fails", async () => {
  await withBox(async ({ runs }) => {
    const ok = await callTool("ask_model", { profile: "openai-compatible-ok", prompt: "PROMPT_TEXT", system: "SYSTEM_TEXT", run_id: "r1", timeout_ms: 1000 });
    assert.equal(ok.text, "FINE");
    assert.equal(ok.timeout_ms, 120_000);
    assert.equal(statSync(ok.log_path).mode & 0o077, 0);
    const saved = JSON.parse(readFileSync(ok.log_path, "utf8"));
    assert.equal(saved.ok, true);
    assert.equal(saved.run_id, "r1");
    assert.equal(saved.profile, "openai-compatible-ok");
    assert.equal(saved.backend, "api");
    assert.equal(saved.timeout_ms, 120_000);
    assert.equal(typeof saved.duration_ms, "number");
    assert.equal(saved.prompt, "PROMPT_TEXT");
    assert.equal(saved.system, "SYSTEM_TEXT");
    assert.equal(saved.text, "FINE");

    const error = await callTool("ask_model", { profile: "openai-compatible-drop", prompt: "SECOND" }).catch((err) => err);
    const failed = readLogs(runs).find((entry) => entry.prompt === "SECOND");
    assert.equal(failed.ok, false);
    assert.match(failed.error, /connection was dropped/);
    assert.match(error.message, /call record: .*calls/);
    assert.equal(readLogs(runs).length, 2);
    assert.doesNotMatch(JSON.stringify(readLogs(runs)), /SECRET_KEY/);
  });
});

test("parallel calls each get their own record, and a refused call gets none", async () => {
  await withBox(async ({ runs }) => {
    const ask = (prompt) => callTool("ask_model", { profile: "openai-compatible-ok", prompt, run_id: "parallel" });
    await Promise.all(["a", "b", "c", "d"].map(ask));
    assert.deepEqual(readLogs(runs).map((entry) => entry.prompt).sort(), ["a", "b", "c", "d"]);
    await assert.rejects(ask("  "), /prompt is required/);
    assert.equal(readLogs(runs).length, 4);
  });
});

test("a record that cannot be written does not cost the answer", async () => {
  await withBox(async ({ runs }) => {
    mkdirSync(runs);
    writeFileSync(join(runs, "calls"), "a file where the folder should be");
    const r = await callTool("ask_model", { profile: "openai-compatible-ok", prompt: "x" });
    assert.equal(r.text, "FINE");
    assert.equal(r.log_path, null);
    assert.ok(r.log_error);
  });
});
