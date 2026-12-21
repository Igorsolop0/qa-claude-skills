// Connects a model by API key without the key passing through the chat (zero dependencies).
// connect_model opens a page served from this machine only. The user pastes the key there, the
// provider is asked whether it accepts it, and the key goes to the key store (keys.mjs). Nothing
// here returns or logs a key.

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_CONFIG,
  backendFamily,
  checkApiKey,
  deriveFamily,
  envValue,
  isLoopbackUrl,
  loadConfig,
  normalizeFamily,
  normalizeProfile,
  resolveBaseUrl,
  userConfigPath,
} from "./providers.mjs";
import { checkKeyValue, keyStorePath, removeKey, resolveKey, storeKey } from "./keys.mjs";

const DEFAULT_WAIT_SECONDS = 300;
const MAX_WAIT_SECONDS = 900;
const MAX_BODY_BYTES = 16 * 1024;
const BROWSER_START_MS = 3000;

const ALIASES = {
  openai: "gpt",
  chatgpt: "gpt",
  anthropic: "claude",
  google: "gemini",
  zai: "glm",
  "z.ai": "glm",
  zhipu: "glm",
  grok: "xai",
};

const LABELS = {
  gpt: "OpenAI",
  gemini: "Google Gemini",
  claude: "Anthropic Claude",
  deepseek: "DeepSeek",
  glm: "Z.AI GLM",
  openrouter: "OpenRouter",
  xai: "xAI Grok",
};

const RESERVED_NAMES = new Set(["limits", "profiles", "replace_defaults", "replaceDefaults", "allowed_families", "sensitive_terms", "test_dir", "custom", "__proto__", "constructor", "prototype"]);
const PROFILE_NAME = /^[a-z][a-z0-9-]{1,30}$/;
const FAMILY_NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/;

const fail = (message, code) => Object.assign(new Error(message), { code });

function keyBackend(profile) {
  return profile.backends.find((backend) => backend.transport !== "cli" && backend.requiresKey !== false && backend.apiKeyEnv) || null;
}

// Every profile that takes an API key, with where its key is now. Never the key itself.
export function connectTargets(options = {}) {
  const env = options.env || process.env;
  const { config } = loadConfig({ env, configPath: options.configPath, projectDir: options.projectDir });
  const targets = [];
  for (const [name, profile] of Object.entries(config.profiles)) {
    const backend = keyBackend(profile);
    if (!backend) continue;
    const { family, operator } = backendFamily(backend, backend.model || null, env);
    targets.push({
      provider: name,
      label: LABELS[name] || name,
      backend: backend.id,
      key_env: backend.apiKeyEnv,
      key_source: resolveKey(env, backend.apiKeyEnv).source,
      host: hostOf(resolveBaseUrl(backend, env)),
      model: backend.model || null,
      family: family || null,
      operator: operator || null,
    });
  }
  return targets;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

// The profile a user means by a name such as "openai", "DeepSeek" or "gpt". null when no profile
// that takes a key matches.
export function resolveProvider(name, targets) {
  const wanted = String(name || "").trim().toLowerCase();
  if (!wanted) return null;
  const direct = targets.find((target) => target.provider.toLowerCase() === wanted);
  if (direct) return direct.provider;
  const alias = Object.hasOwn(ALIASES, wanted) ? ALIASES[wanted] : null;
  if (alias && targets.some((target) => target.provider === alias)) return alias;
  const byLabel = targets.find((target) => target.label.toLowerCase() === wanted);
  return byLabel ? byLabel.provider : null;
}

// Checks a custom OpenAI-compatible provider and returns the profile to write to models.json.
export function customProfile(input = {}) {
  const name = String(input.name || "").trim().toLowerCase();
  if (!PROFILE_NAME.test(name) || RESERVED_NAMES.has(name)) {
    throw fail("the name is 2 to 31 lower-case letters, digits or hyphens and starts with a letter, such as mistral", "BAD_INPUT");
  }
  if (Object.hasOwn(DEFAULT_CONFIG.profiles, name)) {
    throw fail(`"${name}" is a built-in provider; pick it from the list instead of adding it as a new one`, "BAD_INPUT");
  }
  const baseUrl = String(input.base_url || "").trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw fail("the base URL is not a URL; it looks like https://api.example.com/v1", "BAD_INPUT");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw fail("the base URL must not carry a login, a query or a fragment", "BAD_INPUT");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackUrl(baseUrl))) {
    throw fail("the base URL must start with https:// (http:// only for this machine), so the key is not sent in the clear", "BAD_INPUT");
  }
  const model = String(input.model || "").trim();
  if (!model || model.length > 200 || /[\s\u0000-\u001f\u007f]/.test(model)) {
    throw fail("the model id is missing or has a space in it", "BAD_INPUT");
  }
  const gateway = input.gateway === true;
  const givenFamily = normalizeFamily(input.family);
  if (givenFamily && !FAMILY_NAME.test(givenFamily)) {
    throw fail("the family is the vendor of the model in lower case, such as mistral", "BAD_INPUT");
  }
  const keyEnv = `${name.toUpperCase().replace(/-/g, "_")}_API_KEY`;
  const backend = { id: `${name}-api`, transport: "openai-compatible", base_url: baseUrl, api_key_env: keyEnv, model };
  if (gateway) {
    // A gateway hosts other vendors' models: the family follows the model id, and the project
    // must allow the gateway's operator as well.
    return { name, key_env: keyEnv, profile: { description: `${name} (OpenAI-compatible gateway)`, backends: [{ ...backend, gateway: true, operator: name }] } };
  }
  const family = givenFamily || deriveFamily(model, { loopback: isLoopbackUrl(baseUrl) }) || name;
  // A host that serves another vendor's model is not that vendor: the provider's own name becomes
  // the operator, and the project has to allow it next to the model's family.
  const own = family === name || family === "local" ? {} : { operator: name };
  return { name, key_env: keyEnv, profile: { description: `${name} (OpenAI-compatible API)`, family, backends: [{ ...backend, family, ...own }] } };
}

function configFileFor(env, configPath) {
  const configured = configPath || envValue(env, "QA_COORDINATOR_CONFIG");
  if (!configured) return userConfigPath(env);
  const home = envValue(env, "HOME");
  return resolve(configured === "~" || configured.startsWith("~/") ? configured.replace(/^~/, home || "~") : configured);
}

// Adds or replaces one profile in the user's models.json and leaves the rest of the file alone.
function writeCustomProfile(custom, env, configPath) {
  const path = configFileFor(env, configPath);
  let current = {};
  if (existsSync(path)) {
    if (!statSync(path).isFile()) throw fail(`${path} is not a regular file`, "CONFIG_ERROR");
    try {
      current = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw fail(`${path} is not valid JSON; fix it before adding a provider`, "CONFIG_ERROR");
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) throw fail(`${path} must hold a JSON object`, "CONFIG_ERROR");
  }
  const nested = current.profiles && typeof current.profiles === "object" && !Array.isArray(current.profiles);
  const flat = !nested && Object.keys(current).some((key) => !RESERVED_NAMES.has(key) && !key.startsWith("$") && !key.startsWith("_"));
  const next = flat
    ? { ...current, [custom.name]: custom.profile }
    : { ...current, profiles: { ...(nested ? current.profiles : {}), [custom.name]: custom.profile } };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = resolve(dirname(path), `.models-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch (err) {
    try { unlinkSync(temp); } catch {}
    throw fail(`cannot write ${path}: ${err.code || err.message}`, "CONFIG_ERROR");
  }
  return path;
}

// Stores a key for a provider. input: { provider, key } for a profile that exists, or
// { custom: { name, base_url, model, family?, gateway? }, key } for a new one. A key the provider
// rejects is not stored. The result never holds the key.
// options.stillWanted, when given, is asked after the provider check and before anything is written.
export async function saveKey(input = {}, options = {}) {
  const env = options.env || process.env;
  const key = (() => {
    try {
      return checkKeyValue(input.key);
    } catch (err) {
      throw fail(err.message, "BAD_INPUT");
    }
  })();

  let name;
  let backend;
  let custom = null;
  if (input.custom) {
    custom = customProfile(input.custom);
    name = custom.name;
    backend = keyBackend(normalizeProfile(name, custom.profile));
  } else {
    const { config } = loadConfig({ env, configPath: options.configPath, projectDir: options.projectDir });
    const targets = connectTargets(options);
    name = resolveProvider(input.provider, targets);
    if (!name) {
      throw fail(`no provider "${input.provider}" takes an API key; known: ${targets.map((target) => target.provider).join(", ")}`, "UNKNOWN_PROVIDER");
    }
    backend = keyBackend(config.profiles[name]);
  }

  const verdict = options.check === false
    ? { check: "not-checked", note: "the check was turned off" }
    : await checkApiKey(backend, key, { env, timeoutMs: options.checkTimeoutMs });
  if (verdict.check === "rejected") {
    throw fail(`the provider did not accept this key (${verdict.note}); nothing was saved`, "KEY_REJECTED");
  }
  // The page can be cancelled, replaced or expire while the provider is asked. Then nobody is
  // waiting for this key any more, and it is not kept.
  if (typeof options.stillWanted === "function" && !options.stillWanted()) {
    throw fail("the page was closed before the key was checked; nothing was saved", "PAGE_CLOSED");
  }

  const configWritten = custom ? writeCustomProfile(custom, env, options.configPath) : null;
  storeKey(backend.apiKeyEnv, key, env);
  const { family, operator } = backendFamily(backend, backend.model || null, env);
  const shadowed = Boolean(envValue(env, backend.apiKeyEnv));
  return {
    status: "connected",
    provider: name,
    backend: backend.id,
    family: family || null,
    operator: operator || null,
    model: backend.model || null,
    key_env: backend.apiKeyEnv,
    key_stored_in: keyStorePath(env),
    key_check: verdict.check,
    key_check_note: verdict.note,
    config_written: configWritten,
    note: shadowed
      ? `${backend.apiKeyEnv} is also set in the environment of this process, and the environment wins over the stored key`
      : null,
  };
}

// Removes the stored key of a provider. The environment and models.json stay as they are.
export function forgetKey(provider, options = {}) {
  const env = options.env || process.env;
  const targets = connectTargets(options);
  const name = resolveProvider(provider, targets);
  if (!name) throw fail(`no provider "${provider}" takes an API key; known: ${targets.map((target) => target.provider).join(", ")}`, "UNKNOWN_PROVIDER");
  const target = targets.find((entry) => entry.provider === name);
  const removed = removeKey(target.key_env, env);
  return { status: removed ? "forgotten" : "no-stored-key", provider: name, key_env: target.key_env };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function pageHtml({ targets, preset, nonce, postPath }) {
  const data = JSON.stringify({ targets, preset, postPath }).replace(/</g, "\\u003c");
  const options = targets
    .map((target) => `<option value="${escapeHtml(target.provider)}">${escapeHtml(target.label)}${target.host ? ` (${escapeHtml(target.host)})` : ""}${target.key_source ? " · key already set" : ""}</option>`)
    .join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Connect a model · qa-coordinator</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; --line: #8884; --accent: #2563eb; --bad: #c2410c; --good: #15803d; }
* { box-sizing: border-box; }
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 40px 16px; }
main { max-width: 460px; margin: 0 auto; }
h1 { font-size: 20px; margin: 0 0 4px; }
p { margin: 0 0 16px; opacity: .8; }
label { display: block; font-weight: 600; margin: 14px 0 4px; }
small { display: block; font-weight: 400; opacity: .7; }
input, select { width: 100%; font: inherit; padding: 9px 10px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; }
input[type=checkbox] { width: auto; margin-right: 6px; }
.row { display: flex; gap: 8px; margin-top: 20px; }
button { font: inherit; font-weight: 600; padding: 9px 16px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
#msg { margin-top: 16px; min-height: 1.5em; }
#msg.bad { color: var(--bad); }
#msg.good { color: var(--good); font-weight: 600; }
[hidden] { display: none !important; }
</style>
</head>
<body>
<main>
<h1>Connect a model</h1>
<p>Paste the API key here. It goes straight to a file on this computer that only you can read. It is never shown in the chat.</p>
<form id="form" autocomplete="off">
<label for="provider">Provider</label>
<select id="provider">${options}<option value="custom">Another OpenAI-compatible provider</option></select>
<div id="custom" hidden>
<label for="name">Name <small>A short name you will see in the coordinator, such as mistral.</small></label>
<input id="name" spellcheck="false" autocapitalize="off">
<label for="base_url">Base URL <small>From the provider's API docs, such as https://api.example.com/v1.</small></label>
<input id="base_url" spellcheck="false" autocapitalize="off" inputmode="url">
<label for="model">Model id</label>
<input id="model" spellcheck="false" autocapitalize="off">
<label for="family">Vendor of the model <small>Optional. Reviews must come from a vendor other than the author's.</small></label>
<input id="family" spellcheck="false" autocapitalize="off">
<label><input type="checkbox" id="gateway">This service hosts models of other vendors</label>
</div>
<label for="key">API key</label>
<input id="key" type="password" spellcheck="false" autocapitalize="off" autocomplete="off" required>
<div class="row">
<button class="primary" id="save" type="submit">Save key</button>
<button id="cancel" type="button">Cancel</button>
</div>
<div id="msg" role="status"></div>
</form>
</main>
<script nonce="${nonce}">
const data = ${data};
const $ = (id) => document.getElementById(id);
const provider = $("provider");
const preset = data.preset || {};
if (preset.provider) provider.value = preset.provider;
for (const field of ["name", "base_url", "model", "family"]) if (preset[field]) $(field).value = preset[field];
if (preset.gateway) $("gateway").checked = true;
const sync = () => { $("custom").hidden = provider.value !== "custom"; };
provider.addEventListener("change", sync);
sync();
$("key").focus();
const say = (text, kind) => { $("msg").textContent = text; $("msg").className = kind || ""; };
const send = async (body) => {
  const res = await fetch(data.postPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return res.json();
};
const finish = (text) => { $("form").querySelectorAll("input, select, button").forEach((el) => { el.disabled = true; }); $("key").value = ""; say(text, "good"); };
$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("save").disabled = true;
  say("Checking the key with the provider...");
  const body = { key: $("key").value };
  if (provider.value === "custom") {
    body.custom = { name: $("name").value, base_url: $("base_url").value, model: $("model").value, family: $("family").value, gateway: $("gateway").checked };
  } else {
    body.provider = provider.value;
  }
  try {
    const out = await send(body);
    if (out.ok) return finish(out.message + " You can close this tab and go back to your chat.");
    say(out.error, "bad");
  } catch {
    say("This page has expired. Ask for a new one in your chat.", "bad");
  }
  $("save").disabled = false;
});
$("cancel").addEventListener("click", async () => {
  try { await send({ cancel: true }); } catch {}
  finish("Cancelled. Nothing was saved.");
});
</script>
</body>
</html>
`;
}

function sameToken(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(fail("request too large", "TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolvePromise(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

let openPage = null;

// Serves the key page on 127.0.0.1 only, for one use. Resolves { url, result, close }: result
// settles when the user saves a key, cancels, or the page expires. The address holds a one-time
// token; a request with another Host or Origin, or without the token, gets nothing.
export async function startKeyPage(options = {}) {
  const env = options.env || process.env;
  const targets = connectTargets(options);
  const waitSeconds = Math.min(Math.max(Number(options.waitSeconds) || DEFAULT_WAIT_SECONDS, 5), MAX_WAIT_SECONDS);
  const token = randomBytes(24).toString("hex");
  const pagePath = `/connect/${token}`;
  if (openPage) openPage.close({ status: "replaced" });

  let settle;
  const result = new Promise((resolvePromise) => { settle = resolvePromise; });
  let done = false;
  const server = createServer();
  let timer = null;
  const close = (outcome) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (openPage?.server === server) openPage = null;
    server.close();
    server.closeAllConnections?.();
    settle(outcome);
  };

  const headers = (type, nonce) => ({
    "Content-Type": type,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": nonce
      ? `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`
      : "default-src 'none'; frame-ancestors 'none'",
  });
  const reply = (res, code, body) => {
    res.writeHead(code, headers("application/json; charset=utf-8"));
    res.end(JSON.stringify(body));
  };

  server.on("request", async (req, res) => {
    try {
      const port = server.address()?.port;
      const origin = `http://127.0.0.1:${port}`;
      const host = req.headers.host || "";
      const path = (req.url || "").split("?")[0];
      const given = path.startsWith("/connect/") ? path.slice("/connect/".length) : "";
      if (host !== `127.0.0.1:${port}` || !sameToken(given, token) || (req.headers.origin && req.headers.origin !== origin)) {
        res.writeHead(404, headers("text/plain; charset=utf-8"));
        res.end("not found");
        return;
      }
      if (req.method === "GET") {
        const nonce = randomBytes(16).toString("base64");
        res.writeHead(200, headers("text/html; charset=utf-8", nonce));
        res.end(pageHtml({ targets, preset: options.preset || {}, nonce, postPath: pagePath }));
        return;
      }
      if (req.method !== "POST" || !/^application\/json\b/i.test(req.headers["content-type"] || "")) {
        reply(res, 405, { ok: false, error: "unsupported request" });
        return;
      }
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        reply(res, 400, { ok: false, error: "The page sent something this server could not read. Reload it and try again." });
        return;
      }
      if (body?.cancel === true) {
        reply(res, 200, { ok: true, message: "Cancelled." });
        close({ status: "cancelled" });
        return;
      }
      try {
        const saved = await saveKey({ provider: body?.provider, custom: body?.custom, key: body?.key }, { ...options, stillWanted: () => !done });
        const checked = saved.key_check === "ok" ? "The provider accepted the key." : "The key was saved; the provider could not be asked about it just now.";
        reply(res, 200, { ok: true, message: `Connected ${saved.provider}. ${checked}` });
        close(saved);
      } catch (err) {
        reply(res, 200, { ok: false, error: `${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.` });
      }
    } catch {
      try { reply(res, 500, { ok: false, error: "Something went wrong on this page. Ask for a new one in your chat." }); } catch {}
    }
  });

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  // Inside the MCP server the page must not keep a finished process alive; a command-line caller
  // passes keepAlive so that waiting for the user does.
  timer = setTimeout(() => close({ status: "timeout", waited_seconds: waitSeconds }), waitSeconds * 1000);
  if (!options.keepAlive) {
    server.unref();
    timer.unref();
  }
  openPage = { server, close };
  return {
    url: `http://127.0.0.1:${server.address().port}${pagePath}`,
    expires_in_seconds: waitSeconds,
    result,
    close: () => close({ status: "cancelled" }),
    env,
  };
}

// Opens the address in the default browser. false when no browser could be started.
export function openBrowser(url, env = process.env) {
  if (envValue(env, "QA_COORDINATOR_NO_BROWSER")) return Promise.resolve(false);
  const [command, args] = process.platform === "darwin"
    ? ["open", [url]]
    : process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(command, args, { stdio: "ignore", detached: true });
    } catch {
      resolvePromise(false);
      return;
    }
    const timer = setTimeout(() => resolvePromise(true), BROWSER_START_MS);
    child.once("error", () => { clearTimeout(timer); resolvePromise(false); });
    child.once("exit", (code) => { clearTimeout(timer); resolvePromise(code === 0); });
    child.unref();
  });
}

// The connect_model tool. Opens the key page and waits for the user. When no browser can be
// opened it returns at once with the address, and the page stays up until it expires.
export async function connectModel(args = {}, options = {}) {
  const env = options.env || process.env;
  if (args.forget === true) {
    if (typeof args.provider !== "string" || !args.provider.trim()) throw fail("provider is required with forget", "BAD_INPUT");
    return forgetKey(args.provider, options);
  }
  const targets = connectTargets(options);
  const preset = {};
  const asked = typeof args.provider === "string" ? args.provider.trim() : "";
  const known = asked ? resolveProvider(asked, targets) : null;
  if (known) {
    preset.provider = known;
  } else if (asked || args.base_url || args.model || args.name) {
    preset.provider = "custom";
    preset.name = String(args.name || asked || "").trim().toLowerCase();
    for (const field of ["base_url", "model", "family"]) {
      if (typeof args[field] === "string" && args[field].trim()) preset[field] = args[field].trim();
    }
    if (args.gateway === true) preset.gateway = true;
  }

  const page = await startKeyPage({ ...options, env, preset, waitSeconds: args.wait_seconds });
  const opened = await (options.openBrowser || openBrowser)(page.url, env);
  if (!opened) {
    return {
      status: "open-the-page",
      url: page.url,
      expires_in_seconds: page.expires_in_seconds,
      next: "no browser could be opened from here: show the user this address to open on this computer, and call coordinator_status after they say the key is saved",
    };
  }
  const outcome = await page.result;
  if (outcome.status === "connected") {
    return { ...outcome, next: "the key works from the next call on, with no restart: call project_doctor or coordinator_status to see the profile" };
  }
  if (outcome.status === "timeout") {
    return { ...outcome, next: "the page expired before a key was saved; call connect_model again when the user is ready" };
  }
  return outcome;
}
