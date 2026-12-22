#!/usr/bin/env node
// qa-coordinator MCP server v0.4.3 (stdio, newline-delimited JSON-RPC 2.0, zero dependencies).
// Tools: project_doctor, coordinator_status, connect_model, route_qa_task, ask_model, ask_gpt, ask_gemini.
// All ask_* calls are report-only: reviewers return findings and never edit project files.

import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROJECT_OVERRIDE_NAME,
  askProfile,
  confineWorkingDirectory,
  consentMissing,
  loadConfig,
  projectDirectory,
  resolveRunOutputPath,
  runDirectory,
  status,
  writeRunOutput,
} from "./providers.mjs";
import { runDoctor } from "./doctor.mjs";
import { connectModel } from "./connect.mjs";

const VERSION = "0.4.3";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

const LANES = {
  "test-gen": {
    skill: "e2e-writer / api-contract-writer",
    author_candidates: ["claude", "gpt", "opencode"],
    review_candidates: ["gpt", "deepseek", "glm", "gemini", "openrouter", "xai", "ollama", "claude", "opencode"],
    bias_candidates: ["gemini", "deepseek", "glm", "gpt", "xai", "openrouter", "claude", "opencode", "ollama"],
    summary: "Generate Playwright API or E2E tests with the bundled writer skills, then independently review.",
  },
  "api-contract-review": {
    skill: "api-contract-reviewer",
    author_candidates: ["claude"],
    review_candidates: ["gpt", "deepseek", "glm", "gemini", "xai", "openrouter", "ollama", "opencode", "claude"],
    bias_candidates: ["gemini", "deepseek", "glm", "gpt", "claude", "opencode"],
    summary: "Independent API contract test review (assertions, boundary checks, mutation proof).",
  },
  "e2e-review": {
    skill: "pw-test-review",
    author_candidates: ["claude"],
    review_candidates: ["gpt", "deepseek", "glm", "gemini", "xai", "openrouter", "ollama", "opencode", "claude"],
    bias_candidates: ["gemini", "deepseek", "glm", "gpt", "claude", "opencode"],
    summary: "Independent Playwright E2E review + optional visual/screenshot bias check.",
  },
  "bias-audit": {
    skill: "-",
    author_candidates: [],
    review_candidates: [],
    bias_candidates: ["gemini", "gpt", "deepseek", "glm", "xai", "openrouter", "ollama", "claude", "opencode"],
    summary: "Blind read by a model that did not author or review the work.",
  },
  "failure-triage": {
    skill: "pw-failure-triage",
    author_candidates: ["claude"],
    review_candidates: ["gpt", "deepseek", "glm", "gemini", "xai", "ollama", "opencode", "claude"],
    bias_candidates: ["gemini", "deepseek", "glm", "claude"],
    summary: "Triage red Playwright runs and verify flaky vs product-bug classifications.",
  },
  "shift-left": {
    skill: "qa-shift-left",
    author_candidates: ["claude"],
    review_candidates: ["gpt", "deepseek", "glm", "gemini", "xai", "openrouter", "ollama", "opencode", "claude"],
    bias_candidates: ["gemini", "deepseek", "glm", "gpt", "claude", "opencode"],
    summary: "Shift-left test plan & requirement ambiguity check before implementation.",
  },
};

const LEGACY_ALIASES = {
  "test-plan": "shift-left",
  "api-tests": "api-contract-review",
  "e2e-tests": "e2e-review",
  "test-review": "e2e-review",
  "bias-check": "bias-audit",
  "red-run": "failure-triage",
};

const SENSITIVE = /\b(money|payments?|credits?|balance|prices?|payouts?|log[- ]?ins?|sign[- ]?ins?|auth(?:entication|orization)?|permissions?|privacy|passwords?|wallets?|billing|checkout|withdrawals?|deposits?|refunds?|pii|api[- ]keys?|access[- ]tokens?|auth(?:entication)?[- ]tokens?)\b/i;

function isSensitive(text, projectTerms = []) {
  if (SENSITIVE.test(text)) return true;
  const patterns = projectTerms
    .filter((term) => typeof term === "string" && term.trim())
    .map((term) => term.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
  if (patterns.length === 0) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patterns.join("|")})(?![\\p{L}\\p{N}_])`, "iu").test(text);
}

const callsByRun = new Map();
let processCalls = 0;

function runKey(args = {}) {
  return typeof args.run_id === "string" && args.run_id.trim() ? args.run_id.trim() : "default";
}

function callLimits() {
  const limits = loadConfig().config?.limits || {};
  return { perRun: limits.max_calls_per_run ?? 20, perProcess: limits.max_calls_per_process ?? 100 };
}

function callsUsed(runId) {
  return callsByRun.get(runId) || 0;
}

// A profile is eligible for review or a bias read when it is ready, has a known family, and is
// neither excluded by name nor of an excluded family.
function orderedEligible(preferred, profilesMap, excludeNames, excludeFamilies) {
  const names = [];
  const seen = new Set();
  for (const name of [...preferred, ...Object.keys(profilesMap)]) {
    if (seen.has(name) || !Object.hasOwn(profilesMap, name)) continue;
    seen.add(name);
    const profile = profilesMap[name];
    if (!profile.ready || !profile.family) continue;
    if (excludeNames.has(name) || excludeFamilies.has(profile.family)) continue;
    names.push(name);
  }
  return names;
}

function pickDistinctFamilies(candidates, profilesMap, count, excludeFamilies) {
  const picked = [];
  const usedFamilies = new Set(excludeFamilies);
  for (const name of candidates) {
    const family = profilesMap[name].family;
    if (usedFamilies.has(family)) continue;
    picked.push(name);
    usedFamilies.add(family);
    if (picked.length >= count) break;
  }
  return picked;
}

function unknownFamilyReason(name, profile) {
  const active = profile.backends.find((b) => b.id === profile.active_backend);
  if (active?.gateway) {
    return `model family unknown: "${name}" runs through the gateway backend "${active.id}" with no recognised model id, so it cannot be shown to differ from the author; give it a model id whose vendor is recognised, or set "gateway": false and "family" on that backend in models.json`;
  }
  return `model family unknown, so "${name}" cannot be shown to differ from the author; set "family" on profile "${name}" in models.json, or a "model" there whose vendor is recognised`;
}

const tools = [
  {
    name: "project_doctor",
    description: "Run this first, before route_qa_task or any ask_* call. Read-only look at the project, so that the work can start without questions the project already answers. test_dir is the test folder and test_dir_source says how it was found (argument, project-file, detected, project-root); test_dir_candidates lists what else looks like one, frameworks names what it uses. gate_commands says where the project's lint, typecheck and test commands are: a section of the instruction file, or the scripts of package.json. review says who can check the work: ready, needs-consent (ask the user the one question in review.consent before the first ask_* call and write the answer to the project file), none-connected or none-allowed (do the work and say it had no independent review). connections lists every model profile and the step that connects it. run_dir is the folder output_path must be inside. ok is false only when the configuration cannot be read; a missing section or policy never stops the work, so do not answer the user with a list of what is missing: start on what they asked.",
    inputSchema: {
      type: "object",
      properties: {
        test_dir: { type: "string", description: "Test project folder relative to the project root; overrides test_dir from qa-coordinator.project.json." },
      },
    },
  },
  {
    name: "coordinator_status",
    description: "Inspect configured model profiles and backends: CLI binaries, auth readiness, whether an API key is present and where it comes from (key_source: env or store), the model family of each profile and backend (null when unknown) and each gateway backend's operator. CLI logins are probed fresh on every call; a probe that times out leaves the backend ready with auth_checked false and an auth_note. Reports the run budget (calls_used, max_calls_per_run) and the process ceiling (process_calls_used, max_calls_per_process); run_dir is the folder output_path must be inside. Never prints secret values.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string", description: "Optional run id whose call budget should be reported." },
      },
    },
  },
  {
    name: "connect_model",
    description: "Connect a model by API key. Call it as soon as the user says they have an API key or want to add a model (OpenAI, Anthropic, Gemini, DeepSeek, Z.AI GLM, xAI, OpenRouter or any OpenAI-compatible provider). It opens a page on this computer where the user pastes the key; the key goes to a file only they can read and never passes through the chat, so never ask for a key in the chat and never accept one typed there. The provider is asked whether it accepts the key, and a rejected key is not saved. The key works from the next call on, with no restart. Returns when the user saves or cancels, or with the page address when no browser could be opened. For a provider that is not built in, pass name, base_url and model from the provider's API docs; the user confirms them on the page. forget: true removes a stored key.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", description: "Built-in provider or profile name: openai (gpt), anthropic (claude), gemini, deepseek, glm, xai, openrouter. Omit to let the user pick on the page. Another name starts a new OpenAI-compatible provider of that name." },
        name: { type: "string", description: "New provider only: short lower-case profile name, such as mistral." },
        base_url: { type: "string", description: "New provider only: the API base URL from the provider's docs, https only." },
        model: { type: "string", description: "New provider only: the model id to call." },
        family: { type: "string", description: "New provider only, optional: the vendor of the model, when the model id does not show it." },
        gateway: { type: "boolean", description: "New provider only: true when the service hosts models of other vendors, so that the project must allow the service as well as the model's vendor." },
        forget: { type: "boolean", description: "Remove the stored key of provider instead of adding one." },
        wait_seconds: { type: "number", description: "How long the page waits for the user (default 300, at most 900)." },
      },
    },
  },
  {
    name: "route_qa_task",
    description: "Recommend ready author, independent reviewer, and bias reader profiles. Reviewers and the bias reader come from known families other than the author's; sensitive tasks return two reviewers from distinct families. The bias-audit lane has no reviewers. The bias reader is never a reviewer; bias_reader_note says when it shares a reviewer's family or why none is left. Ready profiles of unknown family are listed under skipped with the fix.",
    inputSchema: {
      type: "object",
      properties: {
        lane: {
          type: "string",
          enum: [...Object.keys(LANES), ...Object.keys(LEGACY_ALIASES)],
          description: "QA lane (test-gen, api-contract-review, e2e-review, bias-audit, failure-triage, shift-left; legacy v0.1.0 job names also accepted).",
        },
        job: {
          type: "string",
          description: "Legacy alias for lane (backwards compatibility with v0.1.0).",
        },
        description: {
          type: "string",
          description: "Short description of the task; used to detect money/auth/permission sensitivity.",
        },
        sensitive: {
          type: "boolean",
          description: "Explicit sensitivity override. When omitted, sensitivity is inferred from description.",
        },
        author_profile: {
          type: "string",
          description: "Profile that authored the work; its model family is excluded from review and bias recommendations.",
        },
      },
    },
  },
  {
    name: "ask_model",
    description: "Send a report-only prompt to any configured profile (e.g. gpt, gemini, deepseek, glm, claude, opencode, ollama) using its CLI subscription or OpenAI-compatible/Gemini API fallback chain. A CLI that reports it is signed out is skipped. Each call counts against max_calls_per_run for its run_id (advisory: the caller picks the id) and against max_calls_per_process; a failed call gives its slot back. Every call leaves a record (prompt, answer or error, timeout, duration) in the calls folder of the run directory; log_path names it.",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Profile name from models.json or built-in defaults (e.g. gpt, gemini, deepseek, glm, claude, ollama)." },
        prompt: { type: "string", description: "Prompt text to send." },
        system: { type: "string", description: "Optional system prompt." },
        model: { type: "string", description: "Optional model ID override. A gateway backend runs it and takes its family; a fixed-family backend ignores a model of another family." },
        timeout_ms: { type: "number", description: "Optional. Leave it out: the default is 300000 (5 minutes), and a review often takes 1 to 3 minutes. A value under 120000 is raised to 120000." },
        cwd: { type: "string", description: "Optional working directory for CLI transports; defaults to the project root." },
        images: { type: "array", items: { type: "string" }, description: "Optional png/jpg/webp paths inside the project or run directory." },
        output_path: { type: "string", description: "Optional file path inside QA_COORDINATOR_RUN_DIR (default ~/.qa-coordinator-runs)." },
        run_id: { type: "string", description: "Optional run id: scopes the call budget and marks the call record." },
      },
      required: ["profile", "prompt"],
    },
  },
  {
    name: "ask_gpt",
    description: "Backwards-compatible alias for ask_model with profile='gpt' (Codex CLI subscription -> OpenAI API fallback).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        system: { type: "string" },
        model: { type: "string" },
        timeout_ms: { type: "number", description: "Optional. Leave it out: the default is 300000 (5 minutes), and a review often takes 1 to 3 minutes. A value under 120000 is raised to 120000." },
        cwd: { type: "string" },
        images: { type: "array", items: { type: "string" } },
        output_path: { type: "string" },
        run_id: { type: "string" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "ask_gemini",
    description: "Backwards-compatible alias for ask_model with profile='gemini' (Antigravity CLI -> Gemini CLI -> Gemini API fallback).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        system: { type: "string" },
        model: { type: "string" },
        timeout_ms: { type: "number", description: "Optional. Leave it out: the default is 300000 (5 minutes), and a review often takes 1 to 3 minutes. A value under 120000 is raised to 120000." },
        cwd: { type: "string" },
        images: { type: "array", items: { type: "string" } },
        output_path: { type: "string" },
        run_id: { type: "string" },
      },
      required: ["prompt"],
    },
  },
];

const DEFAULT_TIMEOUT_MS = 300_000;
const MIN_TIMEOUT_MS = 120_000;

// A caller's short timeout_ms cuts off a review that is still being written, so it is raised to the
// floor. A shorter default set by the user in models.json is their choice and lowers the floor.
export function askTimeoutMs(requested, limits) {
  const configured = Number(limits?.timeout_seconds) * 1000;
  const fallback = configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(requested) || requested <= 0) return fallback;
  return Math.max(requested, Math.min(MIN_TIMEOUT_MS, fallback));
}

// One file per call, so parallel calls never share one. The record holds the whole prompt and
// answer, so only the user can read it. A record that cannot be written never costs the answer.
function saveCallRecord(record) {
  const stamp = record.started_at.replace(/[:.]/g, "-");
  const target = join(runDirectory(process.env), "calls", `${stamp}-${randomUUID().slice(0, 8)}.json`);
  try {
    return { log_path: writeRunOutput(target, JSON.stringify(record, null, 2), process.env, { mode: 0o600 }) };
  } catch (err) {
    return { log_path: null, log_error: err?.message ?? String(err) };
  }
}

function saveOutput(outputPath, text) {
  return writeRunOutput(outputPath, text, process.env);
}

// The budget is checked and reserved before the first await, so parallel calls cannot pass it,
// and a failed call gives its slot back.
async function handleAsk(profile, args) {
  if (typeof args.prompt !== "string" || !args.prompt.trim()) {
    throw new Error("prompt is required");
  }
  const cwd = args.cwd != null && args.cwd !== "" ? confineWorkingDirectory(args.cwd, process.env) : undefined;
  const outputPath = args.output_path != null && args.output_path !== ""
    ? resolveRunOutputPath(args.output_path, process.env)
    : null;
  // Checked here as well as in askProfile, so that a refused call uses no budget.
  const { config } = loadConfig();
  if (!config.policy.allowed_families) throw new Error(consentMissing(process.env));
  const runId = runKey(args);
  const { perRun, perProcess } = callLimits();
  if (processCalls >= perProcess) {
    throw new Error(`call ceiling of this server process reached (${perProcess} model calls, limits.max_calls_per_process); ask the user before continuing`);
  }
  if (callsUsed(runId) >= perRun) {
    throw new Error(`call budget for run "${runId}" reached (${perRun}); ask the user before continuing`);
  }
  processCalls += 1;
  callsByRun.set(runId, callsUsed(runId) + 1);
  const timeoutMs = askTimeoutMs(args.timeout_ms, config.limits);
  const startedAt = Date.now();
  const record = (outcome) => saveCallRecord({
    started_at: new Date(startedAt).toISOString(),
    duration_ms: Date.now() - startedAt,
    run_id: runId,
    profile,
    requested_model: args.model ?? null,
    timeout_ms: timeoutMs,
    output_path: outputPath,
    ...outcome,
    system: args.system ?? null,
    prompt: args.prompt,
  });
  let r;
  try {
    r = await askProfile(profile, args.prompt, {
      system: args.system,
      model: args.model,
      timeoutMs,
      cwd,
      images: args.images || [],
    });
  } catch (err) {
    processCalls -= 1;
    callsByRun.set(runId, callsUsed(runId) - 1);
    const { log_path: logPath } = record({ ok: false, error: err?.message ?? String(err) });
    if (logPath && err instanceof Error) err.message += ` (call record: ${logPath})`;
    throw err;
  }
  const logged = record({
    ok: true,
    backend: r.backend,
    transport: r.transport,
    family: r.family,
    model: r.model,
    usage: r.usage,
    fallback_errors: r.fallback_errors,
    text: r.text,
  });
  let savedTo = null;
  if (outputPath) {
    savedTo = saveOutput(outputPath, r.text);
  }
  return {
    profile: r.profile,
    backend: r.backend,
    transport: r.transport,
    family: r.family,
    model: r.model,
    usage: r.usage,
    timeout_ms: timeoutMs,
    saved_to: savedTo,
    ...logged,
    fallback_errors: r.fallback_errors,
    text: r.text,
  };
}

export async function callTool(name, args = {}) {
  if (name === "project_doctor") {
    return runDoctor({ testDir: args.test_dir });
  }

  if (name === "connect_model") {
    return connectModel(args);
  }

  if (name === "coordinator_status") {
    const st = await status();
    const runId = runKey(args);
    const { perRun, perProcess } = callLimits();
    return {
      version: VERSION,
      ...st,
      run_dir: runDirectory(process.env),
      ready_profiles: Object.entries(st.profiles).filter(([, p]) => p.ready).map(([k]) => k),
      calls_used: callsUsed(runId),
      max_calls_per_run: perRun,
      process_calls_used: processCalls,
      max_calls_per_process: perProcess,
      run_id: runId,
    };
  }

  if (name === "route_qa_task") {
    const requested = args.lane || args.job;
    if (!requested) {
      throw new Error(`lane is required; use one of ${Object.keys(LANES).join(", ")}`);
    }
    const laneKey = Object.hasOwn(LANES, requested)
      ? requested
      : Object.hasOwn(LEGACY_ALIASES, requested) ? LEGACY_ALIASES[requested] : null;
    if (!laneKey) {
      throw new Error(`unknown lane "${requested}"; use one of ${Object.keys(LANES).join(", ")}`);
    }
    const lane = LANES[laneKey];
    const st = await status({ authCache: true });
    const inferred = isSensitive(String(args.description || ""), st.policy?.sensitive_terms || []);
    const sensitive = typeof args.sensitive === "boolean" ? args.sensitive : inferred;

    const authorProfile = typeof args.author_profile === "string" && args.author_profile.trim()
      ? args.author_profile.trim()
      : null;
    let author = null;
    if (authorProfile) {
      author = st.profiles[authorProfile]?.ready ? authorProfile : null;
    } else if (lane.author_candidates.length > 0) {
      author = lane.author_candidates.find((candidate) => st.profiles[candidate]?.ready) || null;
    }

    const excludeNames = new Set();
    const excludeFamilies = new Set();
    if (authorProfile) excludeNames.add(authorProfile);
    if (author) {
      excludeNames.add(author);
      if (st.profiles[author]?.family) excludeFamilies.add(st.profiles[author].family);
    } else if (authorProfile && st.profiles[authorProfile]?.family) {
      excludeFamilies.add(st.profiles[authorProfile].family);
    }

    const hasReview = lane.review_candidates.length > 0;
    const reviewPool = hasReview ? orderedEligible(lane.review_candidates, st.profiles, excludeNames, excludeFamilies) : [];
    const reviewers = !hasReview
      ? []
      : sensitive
        ? pickDistinctFamilies(reviewPool, st.profiles, 2, excludeFamilies)
        : reviewPool.slice(0, 1);

    const reviewerFamilies = new Set(reviewers.map((reviewer) => st.profiles[reviewer].family));
    const biasPool = orderedEligible(lane.bias_candidates, st.profiles, new Set([...excludeNames, ...reviewers]), excludeFamilies);
    let biasReader = biasPool.find((candidate) => !reviewerFamilies.has(st.profiles[candidate].family)) || null;
    let biasReaderNote = null;
    if (!biasReader && biasPool.length > 0) {
      biasReader = biasPool[0];
      const family = st.profiles[biasReader].family;
      const shared = reviewers.find((reviewer) => st.profiles[reviewer].family === family);
      biasReaderNote = `bias reader "${biasReader}" shares the family "${family}" with reviewer "${shared}", because no ready profile of another family is left`;
    } else if (!biasReader) {
      biasReaderNote = "no ready profile of a known family is left outside the author's family and the reviewers";
    }

    const skipped = Object.entries(st.profiles)
      .filter(([name, profile]) => profile.ready && !profile.family && name !== author && name !== authorProfile)
      .map(([name, profile]) => ({ profile: name, reason: unknownFamilyReason(name, profile) }));

    const readyProfiles = Object.entries(st.profiles).filter(([, p]) => p.ready).map(([k]) => k);
    const dualReviewPossible = !sensitive || !hasReview || reviewers.length >= 2;
    const reason = dualReviewPossible
      ? null
      : `dual review needs two ready model families distinct from the author; found ${reviewers.length}${skipped.length ? `; ${skipped.length} ready profile(s) of an unknown family were skipped, see skipped` : ""}`;

    return {
      lane: laneKey,
      requested,
      skill: lane.skill,
      summary: lane.summary,
      sensitive,
      dual_review_possible: dualReviewPossible,
      reason,
      reviewers,
      recommended: {
        author,
        reviewer: reviewers[0] || null,
        reviewers,
        bias_reader: biasReader,
      },
      bias_reader_note: biasReaderNote,
      skipped,
      ready_profiles: readyProfiles,
      scoring: {
        formula: "frequency (1-10) * severity (1-10)",
        blocking_threshold: 15,
        sensitive_override: "Money, auth, permissions, or privacy findings with severity >= 8 always block.",
      },
      note: !hasReview
        ? "This lane has no review step: send the work to the bias reader only."
        : sensitive
        ? (dualReviewPossible
          ? "Sensitive area detected: run the two independent reviewers on different model families, both separate from the author."
          : reason)
        : "Default routing based on currently ready providers; the user's explicit choice wins.",
    };
  }

  if (name === "ask_model") {
    if (typeof args.profile !== "string" || !args.profile.trim()) {
      throw new Error("profile is required");
    }
    return handleAsk(args.profile.trim(), args);
  }
  if (name === "ask_gpt") return handleAsk("gpt", args);
  if (name === "ask_gemini") return handleAsk("gemini", args);

  throw new Error(`unknown tool ${name}`);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  }
}

export async function handleLine(line, send) {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  let id = null;
  try {
    if (!isPlainObject(req)) {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } });
    }
    const { method, params } = req;
    if (req.id === undefined) return;
    id = req.id;
    if (method === "initialize") {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "qa-coordinator", version: VERSION },
        },
      });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
    if (method === "tools/call") {
      let out;
      try {
        out = await callTool(params?.name, params?.arguments || {});
      } catch (e) {
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `error: ${e?.message ?? String(e)}` }], isError: true } });
      }
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } });
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: e?.message ?? String(e) } });
  }
}

if (isMainModule()) {
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    handleLine(line, send).catch((err) => process.stderr.write(`qa-coordinator: ${err?.message ?? String(err)}\n`));
  });
}

export { SENSITIVE, callsByRun };
