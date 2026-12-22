// Hybrid multi-model provider router for qa-coordinator v0.4.3 (zero external dependencies).
// Transports:
//   1. "cli"               — invokes official local CLI binaries in a read-only / plan mode
//   2. "openai-compatible" — standard /chat/completions HTTP adapter
//   3. "gemini-api"        — native Google AI Studio REST endpoint (:generateContent)
//   4. "anthropic-api"     — native Anthropic Messages endpoint (/v1/messages)
// An API key comes from the environment or, failing that, from the key store (keys.mjs).

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeSync, fstatSync, ftruncateSync, lstatSync, openSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { basename, parse, sep } from "node:path";
import { readStoredKeys, resolveKey } from "./keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..");

const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const AUTH_PROBE_TIMEOUT_MS = 2500;
const AUTH_CACHE_TTL_MS = 30_000;
const KILL_GRACE_MS = 1000;
const OLLAMA_PROBE_TIMEOUT_MS = 2000;
const KEY_CHECK_TIMEOUT_MS = 8000;
const ANTHROPIC_VERSION = "2026-10-21";
const PROJECT_OVERRIDE_NAME = "qa-coordinator.project.json";

const FORBIDDEN_PROJECT_KEYS = new Set([
  "command",
  "args",
  "authProbe",
  "auth_probe",
  "base_url",
  "baseUrl",
  "base_url_env",
  "baseUrlEnv",
  "api_key_env",
  "apiKeyEnv",
  "transport",
  "backend",
  "preset",
  "headers",
  "promptMode",
  "prompt_mode",
]);

const BASE_CHILD_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

const WINDOWS_CHILD_ENV = ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "COMSPEC", "PATHEXT"];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export const CLI_PRESETS = {
  codex: {
    command: "codex",
    args: ["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "-"],
    modelFlag: "-m",
    promptMode: "stdin",
    loginCommand: "codex login",
    authProbe: ["login", "status"],
    family: "openai",
    supportsImages: false,
    notes: "ChatGPT Plus / Pro subscription via official OpenAI Codex CLI in a read-only sandbox",
  },
  antigravity: {
    command: "agy",
    // No -p: when stdin is not a TTY, agy reads the prompt from stdin. Keep --mode plan although agy
    // warns it "has no effect while slash command expansion is disabled": without it headless agy runs
    // shell commands and writes files; with it every such tool is denied (checked with agy 1.6.1), so
    // the reviewer answers only from the prompt.
    args: ["--mode", "plan", "--sandbox", "--disable-slash-commands", "--output-format", "text"],
    modelFlag: "--model",
    promptMode: "stdin",
    loginCommand: "agy login",
    authProbe: ["login", "--status"],
    gateway: true,
    operator: "google",
    defaultFamily: "google",
    supportsImages: false,
    notes: "Google account subscription via Antigravity CLI in plan mode with the sandbox enabled; it can run models of several vendors",
  },
  "gemini-cli": {
    command: "gemini",
    // Headless --approval-mode plan auto-exits plan mode into YOLO, so default
    // (deny tools that need approval) is the read-only choice for reviewers.
    args: ["--approval-mode", "default"],
    modelFlag: "--model",
    promptMode: "stdin",
    loginCommand: "gemini auth login",
    authProbe: ["auth", "status"],
    family: "google",
    supportsImages: false,
    notes: "Gemini CLI fallback. Headless plan mode is not read-only; default approval denies mutating tools.",
  },
  claude: {
    command: "claude",
    // Do not pass --bare: it disables subscription login. Empty --tools disables built-in tools;
    // the other flags keep the project's MCP servers, hooks, settings and commands out of the reviewer.
    args: [
      "-p",
      "--permission-mode",
      "plan",
      "--tools",
      "",
      "--strict-mcp-config",
      "--setting-sources",
      "user",
      "--disable-slash-commands",
      "--output-format",
      "text",
    ],
    modelFlag: "--model",
    promptMode: "stdin",
    loginCommand: "claude auth login",
    authProbe: ["auth", "status"],
    family: "anthropic",
    supportsImages: false,
    notes: "Claude Pro / Max subscription via Claude Code CLI in plan mode with tools disabled",
  },
  opencode: {
    command: "opencode",
    args: ["run", "--archived", "--agent", "plan"],
    modelFlag: "--model",
    promptMode: "stdin",
    imageFlag: "--file",
    loginCommand: "opencode auth login",
    authProbe: ["auth", "list", "--format", "json"],
    authProbeKind: "opencode-list",
    gateway: true,
    supportsImages: true,
    notes: "OpenCode CLI plan agent; it calls the providers it is signed in to. File edits are denied; images attach with --file.",
  },
};

export const DEFAULT_CONFIG = {
  limits: {
    max_output_tokens: 16384,
    timeout_seconds: 300,
    max_calls_per_run: 20,
    max_calls_per_process: 100,
  },
  profiles: {
    gpt: {
      description: "Primary independent reviewer (ChatGPT subscription via Codex CLI, fallback to OpenAI API)",
      family: "openai",
      backends: [
        { id: "codex-cli", transport: "cli", preset: "codex", model_env: "QA_CODEX_MODEL", model: "", family: "openai" },
        {
          id: "openai-api",
          transport: "openai-compatible",
          base_url: "https://api.openai.com/v1",
          base_url_env: "OPENAI_BASE_URL",
          api_key_env: "OPENAI_API_KEY",
          model_env: "QA_GPT_MODEL",
          model: "gpt-6.2-sol",
          max_tokens_param: "max_completion_tokens",
          family: "openai",
        },
      ],
    },
    gemini: {
      description: "Independent bias reader & visual checker (Antigravity CLI subscription -> Gemini CLI -> Gemini API)",
      family: "google",
      backends: [
        { id: "antigravity-cli", transport: "cli", preset: "antigravity", model_env: "QA_ANTIGRAVITY_MODEL", model: "" },
        { id: "gemini-cli", transport: "cli", preset: "gemini-cli", model_env: "QA_GEMINI_CLI_MODEL", model: "", family: "google" },
        {
          id: "gemini-api",
          transport: "gemini-api",
          base_url: "https://generativelanguage.googleapis.com/v1beta",
          base_url_env: "GEMINI_BASE_URL",
          api_key_env: "GEMINI_API_KEY",
          model_env: "QA_GEMINI_MODEL",
          model: "gemini-3.5-pro",
          family: "google",
        },
      ],
    },
    claude: {
      description: "Claude Pro/Max subscription via official Claude Code CLI, fallback to the Anthropic API",
      family: "anthropic",
      backends: [
        { id: "claude-cli", transport: "cli", preset: "claude", model_env: "QA_CLAUDE_MODEL", model: "", family: "anthropic" },
        // Not ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL: Claude Code users point those at proxies and
        // at other vendors' Anthropic-compatible endpoints, and this backend must reach Anthropic.
        {
          id: "anthropic-api",
          transport: "anthropic-api",
          base_url: "https://api.anthropic.com",
          base_url_env: "QA_ANTHROPIC_BASE_URL",
          api_key_env: "QA_ANTHROPIC_API_KEY",
          model_env: "QA_CLAUDE_API_MODEL",
          model: "claude-opus-5-5",
          family: "anthropic",
        },
      ],
    },
    deepseek: {
      description: "DeepSeek OpenAI-compatible API (DeepSeek-V4.1-Flash / V4-Pro)",
      family: "deepseek",
      backends: [
        {
          id: "deepseek-api",
          transport: "openai-compatible",
          base_url: "https://api.deepseek.com",
          base_url_env: "DEEPSEEK_BASE_URL",
          api_key_env: "DEEPSEEK_API_KEY",
          model_env: "QA_DEEPSEEK_MODEL",
          model: "deepseek-flash",
          family: "deepseek",
        },
      ],
    },
    glm: {
      description: "Z.AI / Zhipu GLM OpenAI-compatible API",
      family: "zhipu",
      backends: [
        {
          id: "glm-api",
          transport: "openai-compatible",
          base_url: "https://api.z.ai/api/paas/v4",
          base_url_env: "ZAI_BASE_URL",
          api_key_env: "ZAI_API_KEY",
          model_env: "QA_GLM_MODEL",
          model: "glm-5.4",
          family: "zhipu",
        },
      ],
    },
    openrouter: {
      description: "OpenRouter OpenAI-compatible gateway",
      backends: [
        {
          id: "openrouter-api",
          transport: "openai-compatible",
          base_url: "https://openrouter.ai/api/v1",
          base_url_env: "OPENROUTER_BASE_URL",
          api_key_env: "OPENROUTER_API_KEY",
          model_env: "QA_OPENROUTER_MODEL",
          model: "",
          gateway: true,
          operator: "openrouter",
          // Its model list answers without a key, so the check asks for the key's own record.
          key_check: "/key",
        },
      ],
    },
    xai: {
      description: "xAI Grok OpenAI-compatible API",
      family: "xai",
      backends: [
        {
          id: "xai-api",
          transport: "openai-compatible",
          base_url: "https://api.x.ai/v1",
          base_url_env: "XAI_BASE_URL",
          api_key_env: "XAI_API_KEY",
          model_env: "QA_XAI_MODEL",
          model: "grok-4.7",
          family: "xai",
        },
      ],
    },
    opencode: {
      description: "OpenCode CLI (multi-provider local auth)",
      backends: [
        { id: "opencode-cli", transport: "cli", preset: "opencode", model_env: "QA_OPENCODE_MODEL", model: "" },
      ],
    },
    ollama: {
      description: "Local Ollama server (OpenAI-compatible, no API key required)",
      family: "local",
      backends: [
        {
          id: "ollama-local",
          transport: "openai-compatible",
          base_url: "http://127.0.0.1:11434/v1",
          base_url_env: "OLLAMA_BASE_URL",
          requiresKey: false,
          model_env: "QA_OLLAMA_MODEL",
          model: "qwen2.5-coder:14b",
          family: "local",
          probe: "ollama",
        },
      ],
    },
  },
};

export function envValue(env, name) {
  if (!name) return "";
  const raw = env?.[name];
  if (raw == null) return "";
  const value = String(raw).trim();
  if (!value || /^\$\{.+\}$/.test(value)) return "";
  return value;
}

export function normalizeFamily(value) {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
}

// Maps a model id to the vendor family of the model. Open-weight models count as "local" only when
// they are served from this machine (options.loopback); elsewhere they map to their vendor.
export function deriveFamily(model, options = {}) {
  const id = String(model || "").trim().toLowerCase();
  if (!id) return null;
  if (/(^|[/_:.-])(gpt|o[1-9]|openai|codex)/.test(id)) return "openai";
  if (/(^|[/_:.-])(claude|anthropic)/.test(id)) return "anthropic";
  if (/(^|[/_:.-])(gemini|google)/.test(id)) return "google";
  if (id.includes("deepseek")) return "deepseek";
  if (/(^|[/_:.-])(glm|zhipu|zai)/.test(id)) return "zhipu";
  if (/(^|[/_:.-])(grok|xai)/.test(id)) return "xai";
  if (options.loopback && /(^|[/_:.-])(qwen|llama|mistral|ollama)/.test(id)) return "local";
  if (/(^|[/_:.-])llama/.test(id)) return "meta";
  if (/(^|[/_:.-])qwen/.test(id)) return "alibaba";
  if (/(^|[/_:.-])mistral/.test(id)) return "mistral";
  return null;
}

function urlHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isLoopbackUrl(url) {
  return LOOPBACK_HOSTS.has(urlHost(url));
}

function isExecutable(filePath) {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findBinary(cmd, env = process.env) {
  if (!cmd || typeof cmd !== "string") return null;
  if (cmd.includes("/") || cmd.includes("\\")) {
    return isExecutable(cmd) ? cmd : null;
  }
  const pathEnv = envValue(env, "PATH") || env.PATH || "";
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, cmd + ext);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

function readJsonFile(path) {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`${path} is not a regular file`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${err.message}`);
  }
}

function assertSafeProjectOverride(value, path, trail = "") {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertSafeProjectOverride(item, path, `${trail}[${i}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_PROJECT_KEYS.has(key)) {
      throw new Error(`${path} cannot set ${trail ? `${trail}.` : ""}${key}; project overrides may only select profiles and model IDs`);
    }
    assertSafeProjectOverride(child, path, trail ? `${trail}.${key}` : key);
  }
}

function normalizeBackend(raw, fallbackId = "default", profileFamily = "") {
  if (!raw || typeof raw !== "object") return null;
  let transport = raw.transport || raw.backend;
  if (transport === "gemini") transport = "gemini-api";
  if (!transport) {
    transport = raw.preset || raw.command ? "cli" : "openai-compatible";
  }

  const preset = raw.preset && CLI_PRESETS[raw.preset] ? CLI_PRESETS[raw.preset] : null;
  const baseUrl = raw.base_url || raw.baseUrl || raw.default_base_url || "";
  const apiKeyEnv = raw.api_key_env || raw.apiKeyEnv || "";
  const baseUrlEnv = raw.base_url_env || raw.baseUrlEnv || "";
  const modelEnv = raw.model_env || raw.modelEnv || "";
  const requiresKey = raw.requiresKey !== undefined
    ? Boolean(raw.requiresKey)
    : raw.requires_key !== undefined
      ? Boolean(raw.requires_key)
      : transport !== "cli";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const gateway = typeof raw.gateway === "boolean" ? raw.gateway : Boolean(preset?.gateway);
  const imageFlag = raw.imageFlag || raw.image_flag || preset?.imageFlag || null;

  return {
    id: raw.id || raw.preset || fallbackId,
    transport,
    preset: raw.preset || null,
    gateway,
    // A gateway always has an operator. Another backend has one when its host is not the vendor
    // of its model: the project must then allow both.
    operator: normalizeFamily(raw.operator) || (gateway ? normalizeFamily(preset?.operator) : null),
    configFamily: normalizeFamily(raw.family),
    presetFamily: normalizeFamily(preset?.family),
    defaultFamily: gateway ? normalizeFamily(preset?.defaultFamily) : null,
    profileFamily: normalizeFamily(profileFamily),
    configModel: model,
    command: raw.command || preset?.command || null,
    args: Array.isArray(raw.args) ? raw.args : preset?.args ? [...preset.args] : null,
    modelFlag: raw.modelFlag || raw.model_flag || preset?.modelFlag || null,
    systemFlag: raw.systemFlag || raw.system_flag || preset?.systemFlag || null,
    promptMode: raw.promptMode || raw.prompt_mode || preset?.promptMode || "stdin",
    loginCommand: raw.loginCommand || raw.login_command || preset?.loginCommand || null,
    authProbe: raw.authProbe || raw.auth_probe || preset?.authProbe || null,
    authProbeKind: raw.authProbeKind || raw.auth_probe_kind || preset?.authProbeKind || "exit",
    imageFlag,
    supportsImages: raw.supportsImages ?? raw.supports_images ?? preset?.supportsImages ?? (transport !== "cli" || Boolean(imageFlag)),
    baseUrl,
    baseUrlEnv,
    apiKeyEnv,
    requiresKey,
    modelEnv,
    model,
    probe: raw.probe || (raw.id === "ollama-local" || /11434/.test(baseUrl) ? "ollama" : null),
    maxTokensParam: raw.max_tokens_param || raw.maxTokensParam || null,
    keyCheck: typeof raw.key_check === "string" && /^\/[A-Za-z0-9/_.-]{1,80}$/.test(raw.key_check)
      ? raw.key_check
      : raw.key_check !== false && raw.keyCheck !== false,
    headers: raw.headers && typeof raw.headers === "object" ? raw.headers : {},
  };
}

export function normalizeProfile(name, raw) {
  if (!raw || typeof raw !== "object") return null;
  const family = normalizeFamily(raw.family);
  if (raw.enabled === false) {
    return { name, description: raw.description || "", family, enabled: false, backends: [] };
  }
  const rawList = Array.isArray(raw.backends) ? raw.backends : [raw];
  const backends = rawList
    .map((b, i) => normalizeBackend(b, `${name}-${i + 1}`, family))
    .filter(Boolean);
  return {
    name,
    description: raw.description || "",
    family,
    enabled: backends.length > 0,
    backends,
  };
}

function applyProjectOverride(profiles, override) {
  if (!override || typeof override !== "object") return;
  const source = override.profiles && typeof override.profiles === "object" ? override.profiles : override;
  const reserved = new Set(["limits", "profiles", "allowed_families", "policy_mode", "sensitive_terms", "test_dir"]);
  for (const [name, spec] of Object.entries(source)) {
    if (reserved.has(name) || name.startsWith("$") || name.startsWith("_")) continue;
    if (!spec || typeof spec !== "object" || !Object.hasOwn(profiles, name)) continue;
    if (spec.enabled === false) {
      profiles[name] = { ...profiles[name], enabled: false, backends: [] };
      continue;
    }
    if (typeof spec.model === "string" && spec.model.trim()) {
      profiles[name] = {
        ...profiles[name],
        backends: profiles[name].backends.map((b) => ({ ...b, model: spec.model.trim() })),
      };
    }
    if (spec.backends && typeof spec.backends === "object" && !Array.isArray(spec.backends)) {
      profiles[name] = {
        ...profiles[name],
        backends: profiles[name].backends.map((b) => {
          const next = Object.hasOwn(spec.backends, b.id) ? spec.backends[b.id] : null;
          if (!next || typeof next !== "object" || typeof next.model !== "string" || !next.model.trim()) return b;
          return { ...b, model: next.model.trim() };
        }),
      };
    }
  }
}

export function userConfigPath(env = process.env) {
  const home = envValue(env, "HOME") || homedir();
  return resolve(home, ".config/qa-coordinator/models.json");
}

export function runDirectory(env = process.env) {
  const configured = envValue(env, "QA_COORDINATOR_RUN_DIR");
  if (configured) return resolve(expandHome(configured, env));
  const home = envValue(env, "HOME") || homedir();
  return resolve(home, ".qa-coordinator-runs");
}

const START_CWD = process.cwd();

// The project root comes from QA_COORDINATOR_PROJECT_DIR or the directory the process started in.
// Never pass a tool argument as startCwd.
export function projectDirectory(env = process.env, startCwd = START_CWD) {
  const configured = envValue(env, "QA_COORDINATOR_PROJECT_DIR");
  return resolve(startCwd || START_CWD, expandHome(configured || ".", env));
}

const MAX_SYMLINK_HOPS = 40;
const SEPARATORS = process.platform === "win32" ? /[\\/]+/ : /\/+/;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;

function pathComponents(path) {
  return path.split(SEPARATORS).filter(Boolean);
}

// Resolves every symlink in the path, dangling ones included; components that do not exist yet
// are kept as they are.
function existingRealpath(target) {
  const start = resolve(target);
  let current = parse(start).root;
  const pending = pathComponents(start.slice(current.length));
  let hops = 0;
  while (pending.length) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, name);
    let info = null;
    try {
      info = lstatSync(next);
    } catch (err) {
      if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") throw err;
    }
    if (!info?.isSymbolicLink()) {
      current = next;
      continue;
    }
    if (++hops > MAX_SYMLINK_HOPS) throw new Error(`too many symbolic links in ${target}`);
    const link = readlinkSync(next);
    const linkRoot = parse(link).root;
    if (linkRoot) current = linkRoot;
    pending.unshift(...pathComponents(link.slice(linkRoot.length)));
  }
  return current;
}

function expandHome(target, env) {
  if (target !== "~" && !target.startsWith("~/") && !(process.platform === "win32" && target.startsWith("~\\"))) {
    return target;
  }
  const home = envValue(env, "HOME") || homedir();
  return target === "~" ? home : join(home, target.slice(2));
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function assertSingleLink(info, label, target) {
  if (info?.isFile() && info.nlink > 1) {
    throw new Error(`${label} is a hard link (${info.nlink} names for one file), refused: ${target}`);
  }
}

// Returns the real path of target when it lies inside one of the roots. Relative targets resolve
// against options.base (default: the first root); a leading ~/ is the home directory. With
// options.noFollowLeaf an existing symlink as the last component is rejected, and with
// options.refuseHardLinks an existing file with more than one link is rejected.
export function confinePath(target, roots, options = {}) {
  const label = options.label || "path";
  if (typeof target !== "string" || !target.trim()) {
    throw new Error(`${label} is required`);
  }
  const env = options.env || process.env;
  const allowed = (roots || []).filter(Boolean);
  const base = options.base || allowed[0] || START_CWD;
  const absolute = resolve(base, expandHome(target, env));
  const resolved = existingRealpath(absolute);
  if (!allowed.some((root) => isInside(existingRealpath(root), resolved))) {
    throw new Error(`${label} is outside the allowed ${options.scope || "project or run directory"}: ${target}`);
  }
  if (options.noFollowLeaf) {
    const leaf = join(existingRealpath(dirname(absolute)), basename(absolute));
    let leafInfo = null;
    try {
      leafInfo = lstatSync(leaf);
    } catch {}
    if (leafInfo?.isSymbolicLink()) throw new Error(`${label} is a symbolic link: ${target}`);
  }
  if (options.refuseHardLinks) {
    let info = null;
    try {
      info = lstatSync(resolved);
    } catch {}
    assertSingleLink(info, label, target);
  }
  return resolved;
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

// Reads a regular file inside the roots without following a final symlink and refuses hard links.
// A FIFO, device or directory is refused before it is opened, and the open never blocks.
export function readConfinedFile(target, roots, options = {}) {
  const label = options.label || "path";
  const confined = confinePath(target, roots, options);
  const before = lstatOrNull(confined);
  if (before && !before.isFile()) throw new Error(`${label} is not a regular file: ${target}`);
  const fd = openSync(confined, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`${label} is not a regular file: ${target}`);
    assertSingleLink(info, label, target);
    return { path: confined, data: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}

export function confineWorkingDirectory(cwd, env = process.env) {
  const root = projectDirectory(env);
  const resolved = confinePath(cwd, [root, runDirectory(env)], { base: root, env, label: "cwd" });
  let info = null;
  try {
    info = statSync(resolved);
  } catch {}
  if (!info?.isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
  return resolved;
}

const OUTPUT_SCOPE = { label: "output path", scope: "run directory", noFollowLeaf: true, refuseHardLinks: true };

// Also refuses a target that cannot be written as a file, so callers can check before the model runs.
export function resolveRunOutputPath(target, env = process.env) {
  const runDir = runDirectory(env);
  const resolved = confinePath(target, [runDir], { ...OUTPUT_SCOPE, base: runDir, env });
  if (resolved === existingRealpath(runDir)) {
    throw new Error(`output path is the run directory itself; name a file inside it: ${target}`);
  }
  const leaf = lstatOrNull(resolved);
  if (leaf?.isDirectory()) throw new Error(`output path is a directory: ${target}`);
  if (leaf && !leaf.isFile()) throw new Error(`output path is not a regular file: ${target}`);
  for (let dir = dirname(resolved); ; dir = dirname(dir)) {
    const info = lstatOrNull(dir);
    if (info) {
      if (!info.isDirectory()) throw new Error(`output path has a parent that is not a directory: ${target}`);
      break;
    }
    if (dir === dirname(dir)) break;
  }
  return resolved;
}

// Opens without truncating, then checks that the open file is still the confined path before the
// first byte is written. options.afterOpen runs between the two steps.
export function writeRunOutput(target, text, env = process.env, options = {}) {
  const runDir = runDirectory(env);
  const first = resolveRunOutputPath(target, env);
  mkdirSync(dirname(first), { recursive: true });
  const confined = confinePath(first, [runDir], { ...OUTPUT_SCOPE, env });
  const fd = openSync(confined, constants.O_WRONLY | constants.O_CREAT | O_NOFOLLOW | O_NONBLOCK, options.mode ?? 0o666);
  try {
    options.afterOpen?.(confined);
    const opened = fstatSync(fd);
    let current = null;
    try {
      const again = confinePath(first, [runDir], { ...OUTPUT_SCOPE, env });
      current = again === confined ? lstatSync(again) : null;
    } catch (err) {
      throw new Error(`output path changed while it was opened, nothing written: ${target} (${err.message})`);
    }
    if (!current || current.dev !== opened.dev || current.ino !== opened.ino) {
      throw new Error(`output path changed while it was opened, nothing written: ${target}`);
    }
    if (!opened.isFile()) throw new Error(`output path is not a regular file: ${target}`);
    assertSingleLink(opened, OUTPUT_SCOPE.label, target);
    ftruncateSync(fd, 0);
    writeFileSync(fd, text.endsWith("\n") ? text : `${text}\n`);
  } finally {
    closeSync(fd);
  }
  return confined;
}

export function loadConfig(options = {}) {
  const env = options.env || process.env;
  const projectDir = resolve(options.projectDir || projectDirectory(env));
  const configured = options.configPath || envValue(env, "QA_COORDINATOR_CONFIG");
  const explicit = configured ? expandHome(configured, env) : null;
  const homeConfig = userConfigPath(env);

  let loadedPath = null;
  let userConfig = null;
  if (explicit) {
    if (!existsSync(explicit)) {
      const source = options.configPath ? "configPath" : "QA_COORDINATOR_CONFIG";
      throw new Error(`configuration file not found: ${explicit} (from ${source}); fix the path or unset it`);
    }
    loadedPath = explicit;
    userConfig = readJsonFile(explicit);
  } else if (existsSync(homeConfig)) {
    loadedPath = homeConfig;
    userConfig = readJsonFile(homeConfig);
  }

  const limits = {
    ...DEFAULT_CONFIG.limits,
    ...(userConfig?.limits || {}),
  };

  const replaceDefaults = Boolean(userConfig?.replace_defaults || userConfig?.replaceDefaults);
  const mergedProfiles = {};
  if (!replaceDefaults) {
    for (const [name, def] of Object.entries(DEFAULT_CONFIG.profiles)) {
      mergedProfiles[name] = normalizeProfile(name, def);
    }
  }

  if (userConfig && typeof userConfig === "object") {
    const profileSource = userConfig.profiles && typeof userConfig.profiles === "object"
      ? userConfig.profiles
      : userConfig;
    const reserved = new Set(["limits", "profiles", "replace_defaults", "replaceDefaults", "allowed_families", "policy_mode", "sensitive_terms", "test_dir", "__proto__"]);
    for (const [name, def] of Object.entries(profileSource)) {
      if (reserved.has(name) || name.startsWith("$") || name.startsWith("_")) continue;
      const norm = normalizeProfile(name, def);
      if (!norm) continue;
      if (!norm.enabled) {
        delete mergedProfiles[name];
        continue;
      }
      mergedProfiles[name] = norm;
    }
  }

  const projectPath = resolve(projectDir, PROJECT_OVERRIDE_NAME);
  const policy = { allowed_families: null, sensitive_terms: null, test_dir: null };
  let projectReal = null;
  try {
    lstatSync(projectPath);
    projectReal = confinePath(projectPath, [projectDir]);
  } catch (err) {
    if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") {
      throw new Error(`${projectPath} points outside the project root; ${PROJECT_OVERRIDE_NAME} must be a file inside the project`);
    }
  }
  if (projectReal && !existsSync(projectReal)) projectReal = null;
  if (projectReal) {
    const project = readJsonFile(projectReal);
    if (!project || typeof project !== "object" || Array.isArray(project)) {
      throw new Error(`${projectPath} must contain a JSON object`);
    }
    assertSafeProjectOverride(project, projectPath);
    const stringList = (key) => {
      if (!Object.hasOwn(project, key)) return null;
      const value = project[key];
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
        throw new Error(`${projectPath}: "${key}" must be an array of non-empty strings`);
      }
      return value.map((item) => item.trim());
    };
    policy.allowed_families = stringList("allowed_families")?.map((family) => family.toLowerCase()) ?? null;
    // "unrestricted" is the user's word that any model they connect, now or later, may read the
    // code: the same as allowed_families ["*"]. "restricted" leaves the named list in charge.
    if (Object.hasOwn(project, "policy_mode")) {
      if (project.policy_mode !== "unrestricted" && project.policy_mode !== "restricted") {
        throw new Error(`${projectPath}: "policy_mode" must be "unrestricted" or "restricted"`);
      }
      if (project.policy_mode === "unrestricted") policy.allowed_families = ["*"];
    }
    policy.sensitive_terms = stringList("sensitive_terms");
    if (Object.hasOwn(project, "test_dir")) {
      const value = project.test_dir;
      const message = `${projectPath}: "test_dir" must be a relative path inside the project root`;
      if (typeof value !== "string" || isAbsolute(value.trim())) throw new Error(message);
      try {
        confinePath(resolve(projectDir, value.trim()), [projectDir]);
      } catch {
        throw new Error(message);
      }
      policy.test_dir = value.trim();
    }
    applyProjectOverride(mergedProfiles, project);
    for (const [name, profile] of Object.entries(mergedProfiles)) {
      if (!profile.enabled || profile.backends.length === 0) delete mergedProfiles[name];
    }
  }

  return {
    path: loadedPath,
    source: loadedPath ? "file" : "built-in-defaults",
    project_path: projectReal ? projectPath : null,
    config: { limits, profiles: mergedProfiles, policy },
  };
}

export function resolveBaseUrl(backend, env = process.env) {
  const raw = (backend.baseUrlEnv && envValue(env, backend.baseUrlEnv)) || backend.baseUrl || "";
  return raw.replace(/\/+$/, "");
}

// The family of the model that answers on this backend, and for a gateway the operator that also
// receives the prompt. A fixed backend's family comes from its configuration only; a gateway's
// follows the model it will run.
function servesFromThisMachine(backend, env) {
  const url = backend.transport === "cli" ? "" : resolveBaseUrl(backend, env);
  return { url, loopback: Boolean(url) && isLoopbackUrl(url) };
}

export function backendFamily(backend, model, env = process.env) {
  const { url, loopback } = servesFromThisMachine(backend, env);
  if (backend.gateway) {
    const family = model ? deriveFamily(model, { loopback }) : backend.defaultFamily;
    return { family: family || null, operator: backend.operator || null, error: null };
  }
  const declared = backend.configFamily || backend.profileFamily;
  const family = backend.configFamily
    || backend.presetFamily
    || deriveFamily(backend.configModel, { loopback })
    || backend.profileFamily
    || (url ? urlHost(url) || null : null);
  if ((family === "local" || declared === "local") && url && !loopback) {
    return {
      family: null,
      operator: null,
      error: `family "local" needs a base URL on this machine (localhost, 127.0.0.1 or ::1), but "${backend.id}" sends to ${url}`,
    };
  }
  return { family: family || null, operator: backend.operator || null, error: null };
}

function resolveModel(backend, overrideModel, env = process.env) {
  const fromEnv = backend.modelEnv ? envValue(env, backend.modelEnv) : "";
  const configured = fromEnv || backend.model || "";
  const override = typeof overrideModel === "string" ? overrideModel.trim() : "";
  if (!override) return configured;
  if (backend.gateway) return override;
  const overrideFamily = deriveFamily(override, { loopback: servesFromThisMachine(backend, env).loopback });
  const fixed = backendFamily(backend, configured, env).family;
  if (overrideFamily && fixed && overrideFamily !== fixed) return configured;
  return override;
}

// Returns null when the policy allows the backend, else the reason and the families that are missing.
// "*" in allowed_families is the user's word that any model they connect may read the code, so it
// also covers a model whose family nobody can name. route_qa_task still never picks such a model
// as a reviewer, because its independence from the author cannot be shown.
function policyDenial(allowed, { family, operator }, subject) {
  if (!allowed || allowed.includes("*")) return null;
  const missing = [];
  if (family && !allowed.includes(family)) missing.push(family);
  if (operator && operator !== family && !allowed.includes(operator)) missing.push(operator);
  if (!family) {
    return { reason: `${subject} has no model family, so ${PROJECT_OVERRIDE_NAME} cannot allow it`, missing };
  }
  if (missing.length === 0) return null;
  const parts = [];
  if (missing.includes(family)) parts.push(`family "${family}"`);
  if (operator && operator !== family && missing.includes(operator)) parts.push(`gateway operator "${operator}"`);
  return { reason: `${parts.join(" and ")} ${parts.length > 1 ? "are" : "is"} not allowed by ${PROJECT_OVERRIDE_NAME}`, missing };
}

function scrubbedEnv(env, backend) {
  const out = {};
  const keys = process.platform === "win32" ? [...BASE_CHILD_ENV, ...WINDOWS_CHILD_ENV] : BASE_CHILD_ENV;
  for (const key of keys) {
    const value = envValue(env, key);
    if (value) out[key] = value;
  }
  for (const key of Object.keys(env || {})) {
    if (!key.startsWith("LC_")) continue;
    const value = envValue(env, key);
    if (value) out[key] = value;
  }
  if (backend?.preset === "gemini-cli" || backend?.command === "gemini") {
    for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_GENAI_USE_VERTEXAI"]) {
      const value = envValue(env, key);
      if (value) out[key] = value;
    }
  }
  if (!out.HOME) out.HOME = homedir();
  return out;
}

function redactSecrets(text, env = process.env) {
  let out = String(text || "");
  const secrets = [];
  for (const [key, value] of Object.entries(env || {})) {
    if (!value || String(value).length < 8) continue;
    if (/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)) secrets.push(String(value));
  }
  for (const value of Object.values(readStoredKeys(env).keys)) {
    if (value.length >= 8) secrets.push(value);
  }
  secrets.sort((a, b) => b.length - a.length);
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  out = out.replace(/\b(sk|rk|xai|ghp|github_pat)-[A-Za-z0-9_\-]{8,}\b/g, "[redacted]");
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-+=\/]{8,}/gi, "Bearer [redacted]");
  return out;
}

// SIGTERM now, SIGKILL after a grace period, and the pipes closed at once so that a grandchild
// holding them cannot keep the caller waiting.
function terminate(child) {
  try { child.kill("SIGTERM"); } catch {}
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); } catch {}
    }
  }, KILL_GRACE_MS);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    try { stream?.destroy(); } catch {}
  }
}

function spawnCaptured(commandPath, args, { env, timeoutMs }) {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ error: null, status: null, timedOut: false, stdout, stderr, ...result });
    };
    let child;
    try {
      child = spawn(commandPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      finish({ error: err });
      return;
    }
    timer = setTimeout(() => {
      terminate(child);
      finish({ timedOut: true });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout = capAppend(stdout, chunk, MAX_STDERR_BYTES); });
    child.stderr.on("data", (chunk) => { stderr = capAppend(stderr, chunk, MAX_STDERR_BYTES); });
    child.stdout.on("error", () => {});
    child.stderr.on("error", () => {});
    child.on("error", (err) => finish({ error: err }));
    child.on("close", (code) => finish({ status: code }));
  });
}

function capAppend(current, chunk, max) {
  if (current.length >= max) return current;
  const next = current + chunk;
  return next.length > max ? next.slice(0, max) : next;
}

function opencodeLoggedIn(stdout) {
  const text = String(stdout || "").trim();
  if (!text) return false;
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.length > 0;
    if (parsed && typeof parsed === "object") {
      const lists = [parsed.credentials, parsed.integrations, parsed.accounts, parsed.providers].filter(Array.isArray);
      if (lists.length) return lists.some((list) => list.length > 0);
      if (typeof parsed.count === "number") return parsed.count > 0;
    }
  } catch {
    // Fall through to text heuristics.
  }
  if (/\b0 credentials\b/i.test(text) || /no authenticated/i.test(text)) return false;
  return /\b(stored|environment|oauth|api key)\b/i.test(text);
}

const authCache = new Map();

export function clearAuthCache() {
  authCache.clear();
}

async function runAuthProbe(commandPath, backend, env, timeoutMs) {
  const result = await spawnCaptured(commandPath, backend.authProbe, { env: scrubbedEnv(env, backend), timeoutMs });
  if (result.error) return { state: "spawn-error", code: result.error.code || result.error.message };
  if (result.timedOut) return { state: "timeout", timeoutMs };
  const loggedIn = backend.authProbeKind === "opencode-list"
    ? result.status === 0 && opencodeLoggedIn(result.stdout)
    : result.status === 0;
  return { state: loggedIn ? "signed-in" : "signed-out" };
}

// Auth results live for AUTH_CACHE_TTL_MS, keyed by binary and probe. useCache: false probes again
// and refills the entry.
function checkCliAuth(commandPath, backend, env, { useCache = false, timeoutMs = AUTH_PROBE_TIMEOUT_MS } = {}) {
  const key = JSON.stringify([commandPath, backend.authProbe, backend.authProbeKind]);
  const hit = authCache.get(key);
  if (useCache && hit && (hit.expires === null || hit.expires > Date.now())) return hit.promise;
  const entry = { expires: null, promise: null };
  entry.promise = runAuthProbe(commandPath, backend, env, timeoutMs).then((result) => {
    entry.expires = Date.now() + AUTH_CACHE_TTL_MS;
    return result;
  });
  authCache.set(key, entry);
  return entry.promise;
}

function authProbeFailure(backend, auth) {
  if (auth?.state === "signed-out") {
    return {
      code: "NOT_SIGNED_IN",
      reason: `CLI "${backend.command}" installed but not signed in`,
      setup: backend.loginCommand || `sign in to ${backend.command}`,
    };
  }
  if (auth?.state === "spawn-error") {
    return {
      code: "AUTH_PROBE_FAILED",
      reason: `auth probe of CLI "${backend.command}" could not start (${auth.code})`,
      setup: `check that "${backend.command}" runs from a shell, then ${backend.loginCommand || "sign in"}`,
    };
  }
  return null;
}

function ollamaTagsUrl(baseUrl) {
  const trimmed = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${trimmed}/api/tags`;
}

async function probeOllama(backend, env, model) {
  const baseUrl = resolveBaseUrl(backend, env);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), OLLAMA_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(ollamaTagsUrl(baseUrl), { signal: ctl.signal });
    if (!res.ok) {
      return { ready: false, reason: `Ollama probe returned HTTP ${res.status}` };
    }
    const body = await res.json().catch(() => null);
    const names = (body?.models || []).map((m) => m.name || m.model).filter(Boolean);
    const pulled = names.some((name) => name === model || name.startsWith(`${model}:`));
    if (!pulled) {
      return { ready: false, reason: `Ollama model "${model}" is not pulled`, models: names };
    }
    return { ready: true, models: names };
  } catch (err) {
    const reason = err?.name === "AbortError" ? "Ollama probe timed out" : "Ollama server is not reachable";
    return { ready: false, reason };
  } finally {
    clearTimeout(timer);
  }
}

// The step that gives an API backend its key. The key is pasted into a page on this machine and
// never typed into the chat.
function keySetup(backend, profile) {
  const target = profile ? `provider "${profile}"` : `the provider that uses ${backend.apiKeyEnv}`;
  return `call connect_model with ${target} and paste the key in the page it opens (or export ${backend.apiKeyEnv}=... before Claude Code starts)`;
}

// options.authCache: reuse a CLI auth result younger than AUTH_CACHE_TTL_MS (default: probe again).
// options.profile: the profile the backend belongs to, named in the setup step.
// options.authProbeTimeoutMs: how long an auth probe may take before its result counts as unknown.
export async function probeBackend(backend, options = {}) {
  const env = options.env || process.env;
  const checkAuth = options.checkAuth !== false;
  const model = resolveModel(backend, null, env) || null;
  const { family, operator, error: familyError } = backendFamily(backend, model, env);
  const identity = { id: backend.id, transport: backend.transport, family, gateway: Boolean(backend.gateway) };
  if (operator) identity.operator = operator;

  if (familyError) {
    return {
      ...identity,
      ...(backend.transport === "cli" ? { preset: backend.preset, command: backend.command } : { base_url: resolveBaseUrl(backend, env) }),
      ready: false,
      config_error: true,
      reason: `configuration error: ${familyError}`,
      setup: `set "family" to the model's vendor on "${backend.id}" in models.json, or point ${backend.baseUrlEnv || "base_url"} at this machine`,
      model,
    };
  }

  if (backend.transport === "cli") {
    const cliIdentity = { ...identity, preset: backend.preset, command: backend.command };
    const binPath = findBinary(backend.command, env);
    if (!binPath) {
      return {
        ...cliIdentity,
        ready: false,
        reason: `binary "${backend.command}" not found in PATH`,
        setup: backend.loginCommand || `install "${backend.command}" and sign in`,
        model,
      };
    }
    const auth = checkAuth && backend.authProbe?.length
      ? await checkCliAuth(binPath, backend, env, {
        useCache: options.authCache === true,
        timeoutMs: options.authProbeTimeoutMs || AUTH_PROBE_TIMEOUT_MS,
      })
      : null;
    const failure = authProbeFailure(backend, auth);
    if (failure) {
      return {
        ...cliIdentity,
        binary: binPath,
        ready: false,
        auth_checked: auth.state === "signed-out",
        reason: failure.reason,
        setup: failure.setup,
        model,
      };
    }
    const ready = {
      ...cliIdentity,
      binary: binPath,
      ready: true,
      auth_checked: auth?.state === "signed-in",
      setup: backend.loginCommand || null,
      model,
    };
    if (auth?.state === "timeout") {
      ready.auth_note = `auth probe timed out after ${auth.timeoutMs / 1000}s, so the sign-in state is unknown`;
    }
    return ready;
  }

  const baseUrl = resolveBaseUrl(backend, env);
  const key = resolveKey(env, backend.apiKeyEnv);
  const keyPresent = Boolean(key.value);
  const needsKey = backend.requiresKey !== false;

  if (!baseUrl) {
    return {
      ...identity,
      ready: false,
      reason: "base_url is not configured",
      setup: `set base_url or ${backend.baseUrlEnv || "config base_url"}`,
      model,
    };
  }
  const apiIdentity = {
    ...identity,
    base_url: baseUrl,
    api_key_env: backend.apiKeyEnv || null,
    key_present: keyPresent,
    key_source: key.source,
  };
  if (needsKey && !keyPresent) {
    return {
      ...apiIdentity,
      ready: false,
      reason: `${backend.apiKeyEnv || "API key"} is not set${key.error ? ` (key store not used: ${key.error})` : ""}`,
      setup: backend.apiKeyEnv ? keySetup(backend, options.profile) : "set api_key_env in models.json",
      model,
    };
  }
  if (!model) {
    return {
      ...apiIdentity,
      requires_key: needsKey,
      ready: false,
      reason: `no model configured (set "model" or ${backend.modelEnv || "model"})`,
      setup: backend.modelEnv ? `export ${backend.modelEnv}=<model-id>` : `set "model" in models.json`,
      model: null,
    };
  }

  if (backend.probe === "ollama" && checkAuth) {
    const probe = await probeOllama(backend, env, model);
    if (!probe.ready) {
      return {
        ...apiIdentity,
        requires_key: needsKey,
        ready: false,
        reason: probe.reason,
        setup: `start Ollama and run: ollama pull ${model}`,
        model,
      };
    }
  }

  return { ...apiIdentity, requires_key: needsKey, ready: true, model };
}

function applyPolicy(probe, allowed, name) {
  if (!allowed || probe.config_error) return probe;
  const denial = policyDenial(allowed, probe, `profile "${name}"`);
  if (!denial) return probe;
  const missing = denial.missing.map((family) => `"${family}"`).join(" and ");
  return {
    ...probe,
    ready: false,
    family_allowed: false,
    ready_if_allowed: probe.ready,
    missing_families: denial.missing,
    reason: denial.reason,
    setup: probe.family
      ? `add ${missing} to allowed_families in ${PROJECT_OVERRIDE_NAME}`
      : probe.gateway
        ? `give "${probe.id}" a model id whose vendor is recognised, or set "gateway": false and "family" on it in models.json`
        : `set "family" on profile "${name}" in models.json`,
  };
}

export async function status(options = {}) {
  const { path, source, project_path, config } = loadConfig(options);
  const allowed = config.policy.allowed_families;
  const entries = await Promise.all(Object.entries(config.profiles).map(async ([name, profile]) => {
    const backends = await Promise.all(profile.backends.map(async (backend) => applyPolicy(await probeBackend(backend, { ...options, profile: name }), allowed, name)));
    const active = backends.find((b) => b.ready) || null;
    let reason = null;
    if (!active) {
      const blocked = backends.find((b) => b.family_allowed === false && b.ready_if_allowed)
        || (backends.length > 0 && backends.every((b) => b.family_allowed === false) ? backends[0] : null);
      reason = blocked ? blocked.reason : backends.find((b) => b.reason)?.reason || null;
    }
    return [name, {
      ready: Boolean(active),
      active_backend: active ? active.id : null,
      active_transport: active ? active.transport : null,
      family: active ? active.family : profile.family || backends.find((b) => b.family)?.family || null,
      description: profile.description,
      reason,
      backends,
    }];
  }));
  return {
    config_path: path,
    config_source: source,
    project_path,
    policy: config.policy,
    profiles: Object.fromEntries(entries),
  };
}

const MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function allowedImageRoots(options = {}) {
  const env = options.env || process.env;
  return [projectDirectory(env), runDirectory(env)];
}

function loadImages(images = [], options = {}) {
  if (!images.length) return [];
  const env = options.env || process.env;
  const roots = allowedImageRoots({ env });
  const base = options.cwd ? confineWorkingDirectory(options.cwd, env) : projectDirectory(env);
  return images.map((p) => {
    const confined = confinePath(p, roots, { base, env, label: "image path" });
    const type = MIME_TYPES[extname(confined).toLowerCase()];
    if (!type) throw new Error(`unsupported image type: ${p}`);
    const { data } = readConfinedFile(confined, roots, { env, label: "image path" });
    return { path: confined, type, data: data.toString("base64") };
  });
}

export function buildCliInvocation(backend, { prompt, system, model, images = [] }) {
  let effectivePrompt = prompt;
  const usesSystemFlag = Boolean(system && backend.systemFlag);
  if (system && !usesSystemFlag && !(backend.args || []).some((a) => a.includes("{{system}}"))) {
    effectivePrompt = `<system>\n${system}\n</system>\n\n${prompt}`;
  }

  const templateArgs = backend.args ? [...backend.args] : [];
  let substitutedPrompt = false;
  const expandedArgs = [];

  for (const rawArg of templateArgs) {
    if (rawArg === "{{model}}") {
      if (model) expandedArgs.push(model);
      continue;
    }
    if (rawArg.includes("{{prompt}}")) {
      substitutedPrompt = true;
      expandedArgs.push(rawArg.replaceAll("{{prompt}}", effectivePrompt));
      continue;
    }
    if (rawArg.includes("{{system}}")) {
      if (system) expandedArgs.push(rawArg.replaceAll("{{system}}", system));
      continue;
    }
    expandedArgs.push(rawArg.replaceAll("{{model}}", model || ""));
  }

  const prefixArgs = [];
  if (model && backend.modelFlag && !templateArgs.some((a) => a.includes("{{model}}"))) {
    prefixArgs.push(backend.modelFlag, model);
  }
  if (usesSystemFlag) {
    prefixArgs.push(backend.systemFlag, system);
  }
  if (images.length && backend.imageFlag) {
    for (const image of images) prefixArgs.push(backend.imageFlag, image);
  }

  let finalArgs;
  if (backend.preset === "codex" || backend.preset === "opencode" || expandedArgs[0] === "exec" || expandedArgs[0] === "run") {
    finalArgs = expandedArgs.length ? [expandedArgs[0], ...prefixArgs, ...expandedArgs.slice(1)] : [...prefixArgs];
  } else {
    finalArgs = [...prefixArgs, ...expandedArgs];
  }

  let stdinData = null;
  if (backend.promptMode === "stdin") {
    stdinData = effectivePrompt;
  } else if (!substitutedPrompt) {
    finalArgs.push("--", effectivePrompt);
  }

  return { command: backend.command, args: finalArgs, stdinData };
}

function runCliBackend(backend, { prompt, system, model, timeoutMs, cwd, env, images = [] }) {
  const binPath = findBinary(backend.command, env);
  if (!binPath) {
    throw new Error(`CLI binary "${backend.command}" not found in PATH (setup: ${backend.loginCommand || "install CLI"})`);
  }

  const { args, stdinData } = buildCliInvocation(backend, { prompt, system, model, images });
  const childEnv = scrubbedEnv(env, backend);

  return new Promise((resolvePromise, rejectPromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    let child;
    try {
      child = spawn(binPath, args, {
        cwd: cwd || projectDirectory(env),
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      rejectPromise(new Error(`failed to spawn "${backend.command}": ${err.message}`));
      return;
    }

    timer = setTimeout(() => {
      terminate(child);
      settle(rejectPromise, new Error(`CLI "${backend.command}" timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      if (stdout.length + chunk.length > MAX_STDOUT_BYTES) {
        terminate(child);
        settle(rejectPromise, new Error(`CLI "${backend.command}" exceeded the stdout buffer cap`));
        return;
      }
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr = capAppend(stderr, chunk, MAX_STDERR_BYTES);
    });
    child.stdout.on("error", () => {});
    child.stderr.on("error", () => {});
    child.stdin.on("error", () => {});

    child.on("error", (err) => {
      settle(rejectPromise, new Error(`failed to spawn "${backend.command}": ${err.message}`));
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      if (code !== 0) {
        const snippet = redactSecrets((stderr || stdout).trim(), env).slice(0, 400);
        return settle(
          rejectPromise,
          new Error(`CLI "${backend.command}" exited with code ${code}${signal ? ` (signal ${signal})` : ""}${snippet ? `: ${snippet}` : ""}`),
        );
      }
      const text = stdout.trim();
      if (!text) {
        const snippet = redactSecrets(stderr.trim(), env).slice(0, 400);
        return settle(rejectPromise, new Error(`CLI "${backend.command}" returned empty output${snippet ? `: ${snippet}` : ""}`));
      }
      settle(resolvePromise, {
        text,
        model: model || `${backend.preset || backend.command}-default`,
        usage: {},
      });
    });

    if (stdinData !== null) {
      child.stdin.end(stdinData);
    } else {
      child.stdin.end();
    }
  });
}

// A slow provider sends the status line first and the answer much later, so the body can still time
// out or be cut off after a 200. Each of those is its own error, never an "empty response".
async function readAnswer(res, id) {
  if (!res.ok) return res.json().catch(() => null);
  let raw;
  try {
    raw = await res.text();
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error(`${id} connection was dropped before the answer was complete`);
  }
  if (!raw.trim()) throw new Error(`${id} answered HTTP ${res.status} with an empty body`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${id} answered HTTP ${res.status} with a body that is not JSON (${raw.length} characters)`);
  }
}

function emptyResponse(id, reasonField, reason, outputTokens) {
  const tokens = Number.isFinite(outputTokens) ? outputTokens : "unknown";
  return new Error(`${id} returned empty response (${reasonField} "${reason ?? "none"}", ${tokens} output tokens)`);
}

async function runOpenAiCompatibleBackend(backend, { prompt, system, model, images, maxOut, timeoutMs, env, cwd }) {
  const baseUrl = resolveBaseUrl(backend, env);
  if (!baseUrl) throw new Error(`backend "${backend.id}" has no base_url`);
  const key = resolveKey(env, backend.apiKeyEnv).value;
  if (backend.requiresKey !== false && !key) {
    throw new Error(`${backend.apiKeyEnv || "API key"} is not set`);
  }
  if (!model) {
    throw new Error(`no model configured for "${backend.id}" (set "model" or ${backend.modelEnv || "model"})`);
  }

  const pics = loadImages(images, { env, cwd });
  const messages = [];
  if (system) messages.push({ role: "system", content: system });
  if (pics.length > 0) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: prompt },
        ...pics.map((i) => ({ type: "image_url", image_url: { url: `data:${i.type};base64,${i.data}` } })),
      ],
    });
  } else {
    messages.push({ role: "user", content: prompt });
  }

  const maxTokensParam = backend.maxTokensParam || (baseUrl.includes("api.openai.com") ? "max_completion_tokens" : "max_tokens");
  const payload = { model, messages, [maxTokensParam]: maxOut };

  const headers = {
    "Content-Type": "application/json",
    ...backend.headers,
  };
  if (key) headers.Authorization = `Bearer ${key}`;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const url = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const body = await readAnswer(res, backend.id);
    if (!res.ok) {
      const authHint = [401, 403].includes(res.status) ? " (check the API key)" : "";
      throw new Error(`${backend.id} returned HTTP ${res.status}${authHint}`);
    }
    const rawContent = body?.choices?.[0]?.message?.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map((c) => (typeof c === "string" ? c : c?.text || "")).join("")
      : rawContent;
    if (typeof text !== "string" || !text.trim()) {
      if (body?.choices?.[0]?.finish_reason === "length") {
        throw new Error(`${backend.id} used all ${payload[maxTokensParam] ?? "its"} output tokens before answering (finish_reason "length"; reasoning models can spend the budget on thinking); raise limits.max_output_tokens`);
      }
      throw emptyResponse(backend.id, "finish_reason", body?.choices?.[0]?.finish_reason, body?.usage?.completion_tokens);
    }
    const u = body?.usage || {};
    return {
      text: text.trim(),
      model: body?.model || model,
      usage: { input: u.prompt_tokens, output: u.completion_tokens },
    };
  } catch (e) {
    if (e?.name === "AbortError") throw new Error(`${backend.id} timed out after ${timeoutMs / 1000}s`);
    if (e instanceof TypeError) throw new Error(`${backend.id} request failed (network)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function runGeminiApiBackend(backend, { prompt, system, model, images, maxOut, timeoutMs, env, cwd }) {
  const baseUrl = resolveBaseUrl(backend, env);
  if (!baseUrl) throw new Error(`backend "${backend.id}" has no base_url`);
  const key = resolveKey(env, backend.apiKeyEnv).value;
  if (!key) throw new Error(`${backend.apiKeyEnv || "GEMINI_API_KEY"} is not set`);
  if (!model) throw new Error(`no model configured for "${backend.id}"`);

  const pics = loadImages(images, { env, cwd });
  const parts = [{ text: prompt }, ...pics.map((i) => ({ inline_data: { mime_type: i.type, data: i.data } }))];
  const payload = {
    contents: [{ role: "user", parts }],
    generationConfig: { maxOutputTokens: maxOut },
  };
  if (system) {
    payload.systemInstruction = { parts: [{ text: system }] };
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const body = await readAnswer(res, backend.id);
    if (!res.ok) {
      const authHint = [401, 403].includes(res.status) ? " (check the API key)" : "";
      throw new Error(`${backend.id} returned HTTP ${res.status}${authHint}`);
    }
    const text = (body?.candidates?.[0]?.content?.parts || [])
      .filter((p) => !p.thought)
      .map((p) => p.text || "")
      .join("")
      .trim();
    if (!text) {
      const reason = body?.promptFeedback?.blockReason || body?.candidates?.[0]?.finishReason;
      throw emptyResponse(backend.id, "finish reason", reason, body?.usageMetadata?.candidatesTokenCount);
    }
    const u = body?.usageMetadata || {};
    return {
      text,
      model,
      usage: { input: u.promptTokenCount, output: u.candidatesTokenCount },
    };
  } catch (e) {
    if (e?.name === "AbortError") throw new Error(`${backend.id} timed out after ${timeoutMs / 1000}s`);
    if (e instanceof TypeError) throw new Error(`${backend.id} request failed (network)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function anthropicMessagesUrl(baseUrl) {
  return `${baseUrl.replace(/\/v1$/, "")}/v1/messages`;
}

async function runAnthropicApiBackend(backend, { prompt, system, model, images, maxOut, timeoutMs, env, cwd }) {
  const baseUrl = resolveBaseUrl(backend, env);
  if (!baseUrl) throw new Error(`backend "${backend.id}" has no base_url`);
  const key = resolveKey(env, backend.apiKeyEnv).value;
  if (!key) throw new Error(`${backend.apiKeyEnv || "API key"} is not set`);
  if (!model) throw new Error(`no model configured for "${backend.id}"`);

  const pics = loadImages(images, { env, cwd });
  const content = [
    ...pics.map((i) => ({ type: "image", source: { type: "base64", media_type: i.type, data: i.data } })),
    { type: "text", text: prompt },
  ];
  const payload = { model, max_tokens: maxOut, messages: [{ role: "user", content }] };
  if (system) payload.system = system;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(anthropicMessagesUrl(baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": ANTHROPIC_VERSION,
        ...backend.headers,
      },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const body = await readAnswer(res, backend.id);
    if (!res.ok) {
      const authHint = [401, 403].includes(res.status) ? " (check the API key)" : "";
      const kind = typeof body?.error?.type === "string" ? `: ${body.error.type}` : "";
      throw new Error(`${backend.id} returned HTTP ${res.status}${kind}${authHint}`);
    }
    if (body?.stop_reason === "refusal") {
      const category = body?.stop_details?.category ? ` (${body.stop_details.category})` : "";
      throw new Error(`${backend.id} declined the request${category}`);
    }
    const text = (Array.isArray(body?.content) ? body.content : [])
      .filter((block) => block?.type === "text")
      .map((block) => block.text || "")
      .join("")
      .trim();
    if (!text) {
      if (body?.stop_reason === "max_tokens") {
        throw new Error(`${backend.id} returned empty response (it used all ${maxOut} output tokens before answering; raise limits.max_output_tokens)`);
      }
      throw emptyResponse(backend.id, "stop_reason", body?.stop_reason, body?.usage?.output_tokens);
    }
    const u = body?.usage || {};
    return {
      text,
      model: body?.model || model,
      usage: { input: u.input_tokens, output: u.output_tokens },
    };
  } catch (e) {
    if (e?.name === "AbortError") throw new Error(`${backend.id} timed out after ${timeoutMs / 1000}s`);
    if (e instanceof TypeError) throw new Error(`${backend.id} request failed (network)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Asks the provider whether it accepts the key, with a request that sends no project data.
// "ok": it answered 200 with JSON. "rejected": it answered 401 or 403. "not-checked": anything
// else, with the reason in note. A redirect is not followed: the key goes to the one host the
// user saw.
// key_check on a backend: false turns the check off, a path such as "/key" replaces "/models"
// (for a provider whose model list answers without a key).
export async function checkApiKey(backend, key, options = {}) {
  const env = options.env || process.env;
  const baseUrl = resolveBaseUrl(backend, env);
  if (!baseUrl) return { check: "not-checked", note: "no base URL" };
  if (backend.keyCheck === false) return { check: "not-checked", note: "the key check is turned off for this provider" };
  let url = `${baseUrl}${typeof backend.keyCheck === "string" ? backend.keyCheck : "/models"}`;
  const headers = { ...backend.headers };
  if (backend.transport === "gemini-api") {
    headers["x-goog-api-key"] = key;
  } else if (backend.transport === "anthropic-api") {
    url = `${baseUrl.replace(/\/v1$/, "")}/v1/models`;
    headers["x-api-key"] = key;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
  } else if (backend.transport === "openai-compatible") {
    headers.Authorization = `Bearer ${key}`;
  } else {
    return { check: "not-checked", note: `no key check for transport "${backend.transport}"` };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), options.timeoutMs || KEY_CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: ctl.signal, redirect: "manual" });
    const text = await res.text().catch(() => "");
    if (res.status >= 300 && res.status < 400) return { check: "not-checked", note: `the provider redirected the check (HTTP ${res.status})` };
    if (res.ok) {
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return json && typeof json === "object"
        ? { check: "ok", note: null }
        : { check: "not-checked", note: "the provider's answer to the check was not JSON" };
    }
    // Google answers a bad key with HTTP 400 and the reason API_KEY_INVALID.
    const badGoogleKey = backend.transport === "gemini-api" && res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(text);
    if (res.status === 401 || res.status === 403 || badGoogleKey) return { check: "rejected", note: `the provider answered HTTP ${res.status}` };
    return { check: "not-checked", note: `the model list answered HTTP ${res.status}` };
  } catch (e) {
    return { check: "not-checked", note: e?.name === "AbortError" ? "the provider did not answer in time" : "the provider could not be reached" };
  } finally {
    clearTimeout(timer);
  }
}

// Sending a prompt hands project code to another vendor, and that is the project's call: while
// the project file has no allowed_families, nothing is sent, whoever asks.
export function consentMissing(env = process.env, projectDir) {
  const file = resolve(projectDir || projectDirectory(env), PROJECT_OVERRIDE_NAME);
  return `this project has not said which model vendors may read its code, so nothing was sent. Ask the user once (project_doctor returns the question in review.consent), write their answer as "allowed_families" in ${file}, then call again`;
}

export async function askProfile(profileName, prompt, options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd ? confineWorkingDirectory(options.cwd, env) : undefined;
  const { config } = loadConfig({ configPath: options.configPath, env, projectDir: options.projectDir || projectDirectory(env) });
  const configured = Object.hasOwn(config.profiles, profileName) ? config.profiles[profileName] : null;
  if (!configured || configured.backends.length === 0) {
    const known = Object.keys(config.profiles).join(", ");
    throw new Error(`unknown profile "${profileName}"; available profiles: ${known}`);
  }

  const allowed = config.policy.allowed_families;
  if (!allowed) throw new Error(consentMissing(env, options.projectDir));
  const blocked = [];
  {
    for (const backend of configured.backends) {
      const routed = backendFamily(backend, resolveModel(backend, null, env), env);
      const called = backendFamily(backend, resolveModel(backend, options.model, env), env);
      if (routed.error || called.error) continue;
      const subject = `backend "${backend.id}"`;
      const denial = policyDenial(allowed, routed, subject) || policyDenial(allowed, called, subject);
      if (denial) blocked.push({ backend, reason: denial.reason });
    }
    if (blocked.length === configured.backends.length) {
      throw new Error(`profile "${profileName}" is not ready: ${blocked[0].reason}`);
    }
  }
  const profile = { ...configured, backends: configured.backends.filter((b) => !blocked.some((x) => x.backend === b)) };

  const limits = config.limits || {};
  const timeoutMs = options.timeoutMs || (limits.timeout_seconds || 300) * 1000;
  const maxOut = options.maxOutputTokens || limits.max_output_tokens || 16384;
  const images = Array.isArray(options.images) ? options.images : [];
  const errors = blocked.map(({ backend, reason }) => ({
    backend: backend.id,
    transport: backend.transport,
    error: reason,
    code: "FAMILY_NOT_ALLOWED",
  }));

  const fail = (message, code) => Object.assign(new Error(message), { code });
  for (const backend of profile.backends) {
    const model = resolveModel(backend, options.model, env);
    try {
      const { family, error: familyError } = backendFamily(backend, model, env);
      if (familyError) throw fail(`configuration error: ${familyError}`, "CONFIG_ERROR");
      let result;
      if (backend.transport === "cli") {
        if (images.length > 0 && (!backend.supportsImages || !backend.imageFlag)) {
          throw fail(`CLI backend "${backend.id}" does not accept image attachments`, "UNSUPPORTED_IMAGES");
        }
        const binPath = findBinary(backend.command, env);
        if (binPath && backend.authProbe?.length) {
          const failure = authProbeFailure(backend, await checkCliAuth(binPath, backend, env, { useCache: true }));
          if (failure) throw fail(`${failure.reason}; skipped without starting it (setup: ${failure.setup})`, failure.code);
        }
        const confinedImages = images.length ? loadImages(images, { env, cwd }).map((i) => i.path) : [];
        result = await runCliBackend(backend, {
          prompt,
          system: options.system,
          model,
          timeoutMs,
          cwd,
          env,
          images: confinedImages,
        });
      } else if (backend.transport === "openai-compatible") {
        result = await runOpenAiCompatibleBackend(backend, {
          prompt,
          system: options.system,
          model,
          images,
          maxOut,
          timeoutMs,
          env,
          cwd,
        });
      } else if (backend.transport === "gemini-api") {
        result = await runGeminiApiBackend(backend, {
          prompt,
          system: options.system,
          model,
          images,
          maxOut,
          timeoutMs,
          env,
          cwd,
        });
      } else if (backend.transport === "anthropic-api") {
        result = await runAnthropicApiBackend(backend, {
          prompt,
          system: options.system,
          model,
          images,
          maxOut,
          timeoutMs,
          env,
          cwd,
        });
      } else {
        throw new Error(`unsupported transport "${backend.transport}"`);
      }

      return {
        profile: profileName,
        backend: backend.id,
        transport: backend.transport,
        family,
        model: result.model,
        usage: result.usage,
        text: result.text,
        fallback_errors: errors,
      };
    } catch (err) {
      errors.push({ backend: backend.id, transport: backend.transport, error: err.message, code: err.code || null });
    }
  }

  const summary = errors.map((e) => `[${e.backend}/${e.transport}] ${e.error}`).join("; ");
  throw new Error(`all backends failed for profile "${profileName}": ${summary}`);
}

export { pluginRoot, PROJECT_OVERRIDE_NAME };
