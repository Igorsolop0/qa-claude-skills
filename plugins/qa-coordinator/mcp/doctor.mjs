// Read-only project readiness check behind the project_doctor tool.

import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  PROJECT_OVERRIDE_NAME,
  confinePath,
  envValue,
  loadConfig,
  projectDirectory,
  runDirectory,
  status,
} from "./providers.mjs";

const PLAYWRIGHT_CONFIGS = ["ts", "mts", "js", "mjs", "cjs"].map((ext) => `playwright.config.${ext}`);

const SECTIONS = [
  { id: "project-profile", title: "Project profile section", severity: "required", heading: "Project profile", hint: "what is tested, environments, auth, test users and the API description" },
  { id: "gate-commands", title: "Gate commands section", severity: "required", heading: "Gate commands", hint: "the lint, typecheck and test commands in backticks or a fenced block" },
  { id: "test-conventions", title: "Test conventions section", severity: "recommended", heading: "Test conventions", hint: "layout, naming, fixtures, tags and test data rules" },
  { id: "skills-table", title: "Skills section", severity: "recommended", heading: "Skills", hint: "a table of which qa-skills:* skill handles which task" },
  { id: "boundaries", title: "Boundaries section", severity: "recommended", heading: "Boundaries", hint: "what agents must not edit, run or send" },
];

const CHECK_ORDER = [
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

const INLINE_CODE = /`[^`\n]*[^`\s][^`\n]*`/;

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readText(path) {
  if (!isFile(path)) return null;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function realOrResolved(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const CODE_SPAN = /(`+)[^`]*?\1/g;

// Returns the part of line outside HTML comments; state.comment carries an open comment to the
// next line. A <!-- inside an inline code span does not open a comment.
function outsideComments(line, state) {
  let visible = "";
  let rest = line;
  for (;;) {
    if (state.comment) {
      const end = rest.indexOf("-->");
      if (end < 0) return visible;
      state.comment = false;
      rest = rest.slice(end + 3);
      continue;
    }
    const start = rest.replace(CODE_SPAN, (span) => " ".repeat(span.length)).indexOf("<!--");
    if (start < 0) return visible + rest;
    visible += rest.slice(0, start);
    rest = rest.slice(start + 4);
    state.comment = true;
  }
}

function scanMarkdown(text) {
  const entries = [];
  let fence = null;
  const comments = { comment: false };
  for (const raw of String(text).split(/\r?\n/)) {
    if (fence) {
      const close = raw.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
        entries.push({ kind: "fence", text: raw });
      } else {
        entries.push({ kind: "code", text: raw });
      }
      continue;
    }
    const inComment = comments.comment;
    const line = outsideComments(raw, comments);
    if ((inComment || line !== raw) && !line.trim()) {
      entries.push({ kind: "comment" });
      continue;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = { char: open[1][0], length: open[1].length };
      entries.push({ kind: "fence", text: line });
      continue;
    }
    const heading = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/);
    if (heading) {
      const title = (heading[2] || "").replace(/(?:^|[ \t]+)#+$/, "").trim();
      entries.push({ kind: "heading", level: heading[1].length, title });
      continue;
    }
    entries.push({ kind: "text", text: line });
  }
  return entries;
}

function titleMatches(title, target) {
  const normalized = title
    .toLowerCase()
    .replace(/[*_`]/g, "")
    .replace(/^\d+(?:\.\d+)*[.)]?\s+/, "")
    .replace(/\s+/g, " ")
    .replace(/[\s\p{P}]+$/u, "")
    .trim();
  return normalized === target.toLowerCase();
}

function findSections(entries, target) {
  const sections = [];
  entries.forEach((entry, index) => {
    if (entry.kind !== "heading" || entry.level > 3 || !titleMatches(entry.title, target)) return;
    let hasCode = false;
    for (const next of entries.slice(index + 1)) {
      if (next.kind === "heading" && next.level <= entry.level) break;
      if ((next.kind === "code" && next.text.trim()) || (next.kind === "text" && INLINE_CODE.test(next.text))) hasCode = true;
    }
    sections.push({ level: entry.level, title: entry.title, hasCode });
  });
  return sections;
}

function importsOf(text, fromFile, root) {
  const found = [];
  for (const entry of scanMarkdown(text)) {
    if (entry.kind !== "text") continue;
    const line = entry.text.replace(/(`+)[^`]*?\1/g, " ");
    for (const match of line.matchAll(/(?:^|\s)@(\S+)/g)) {
      const ref = match[1].replace(/[.,;:!?)\]]+$/, "");
      if (!ref || ref.startsWith("~")) continue;
      try {
        const target = confinePath(resolve(dirname(fromFile), ref), [root]);
        if (isFile(target)) found.push(target);
      } catch {
        // Imports outside the project root do not count.
      }
    }
  }
  return found;
}

// The real path of an instruction file inside the project root, or null. A file whose link leaves
// the root is listed in outside.
function confinedFile(path, root, outside) {
  try {
    lstatSync(path);
  } catch {
    return null;
  }
  try {
    const real = confinePath(path, [root]);
    return isFile(real) ? real : null;
  } catch {
    outside.push(path);
    return null;
  }
}

function instructionSources(testDir, projectDir) {
  const outside = [];
  const files = (dir) => ({
    agents: confinedFile(join(dir, "AGENTS.md"), projectDir, outside),
    claude: confinedFile(join(dir, "CLAUDE.md"), projectDir, outside),
  });
  const inTest = files(testDir);
  const inRoot = testDir === projectDir ? inTest : files(projectDir);
  const [dir, found] = inTest.agents || inTest.claude ? [testDir, inTest] : inRoot.agents || inRoot.claude ? [projectDir, inRoot] : [null, null];
  const sources = [];
  if (!dir) return { sources, outside: [...new Set(outside)] };
  const seen = new Set();
  const add = (path, real) => {
    if (seen.has(real)) return null;
    seen.add(real);
    const text = readText(real) ?? "";
    const source = { path, text, entries: scanMarkdown(text) };
    sources.push(source);
    return source;
  };
  if (found.agents) add(join(dir, "AGENTS.md"), found.agents);
  const claudePath = join(dir, "CLAUDE.md");
  if (found.claude) {
    const claude = add(claudePath, found.claude);
    if (claude) {
      for (const imported of importsOf(claude.text, claudePath, projectDir)) add(imported, realOrResolved(imported));
    }
  }
  return { sources, outside: [...new Set(outside)] };
}

function confineTestDir(value, root) {
  if (isAbsolute(value)) throw new Error(`test_dir must be a relative path inside the project root: ${value}`);
  try {
    return confinePath(resolve(root, value), [root]);
  } catch {
    throw new Error(`test_dir is outside the project root: ${value}`);
  }
}

function rawTestDir(projectFile, projectDir) {
  try {
    const value = JSON.parse(readText(confinePath(projectFile, [projectDir])))?.test_dir;
    return typeof value === "string" && value.trim() && !isAbsolute(value.trim()) ? value.trim() : null;
  } catch {
    return null;
  }
}

function qaSkillsState(env) {
  const claudeDir = resolve(envValue(env, "CLAUDE_CONFIG_DIR") || join(envValue(env, "HOME") || homedir(), ".claude"));
  const file = join(claudeDir, "plugins", "installed_plugins.json");
  try {
    const plugins = JSON.parse(readText(file))?.plugins;
    if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return { file, installed: null };
    const key = Object.keys(plugins).find((name) => {
      if (name !== "qa-skills" && !name.startsWith("qa-skills@")) return false;
      const entry = plugins[name];
      return Array.isArray(entry) ? entry.length > 0 : Boolean(entry);
    });
    return { file, installed: Boolean(key), key: key || null };
  } catch {
    return { file, installed: null };
  }
}

const CANDIDATE_DEPTH = 3;
const CANDIDATE_LIMIT = 10;
const CANDIDATE_SCAN_LIMIT = 2000;
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "build", "coverage", "playwright-report", "test-results"]);

// Folders below the project root that hold a Playwright config, for a project that has not set test_dir.
function testDirCandidates(projectDir) {
  const found = [];
  let scanned = 0;
  const walk = (dir, depth) => {
    if (found.length >= CANDIDATE_LIMIT || scanned >= CANDIDATE_SCAN_LIMIT) return;
    scanned += 1;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (depth > 0 && entries.some((entry) => entry.isFile() && PLAYWRIGHT_CONFIGS.includes(entry.name))) {
      found.push({
        path: relative(projectDir, dir).split(sep).join("/"),
        instruction_file: entries.some((entry) => entry.isFile() && (entry.name === "AGENTS.md" || entry.name === "CLAUDE.md")),
      });
    }
    if (depth >= CANDIDATE_DEPTH) return;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIPPED_FOLDERS.has(entry.name)) continue;
      walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(projectDir, 0);
  return found;
}

// One row per profile: is it signed in or keyed, may the project use it, and what connects it.
function connectionRows(profiles, policy) {
  return profiles.map(([name, profile]) => {
    const active = profile.backends.find((backend) => backend.id === profile.active_backend);
    const held = profile.backends.find((backend) => backend.family_allowed === false && backend.ready_if_allowed);
    const connected = Boolean(profile.ready || held);
    const blocked = profile.backends.some((backend) => backend.family_allowed === false);
    const steps = connected ? [] : profile.backends
      .filter((backend) => backend.setup)
      .map((backend) => (/^binary "/.test(backend.reason || "") ? `install ${backend.command}, then ${backend.setup}` : backend.setup));
    return {
      profile: name,
      family: profile.family || null,
      connected,
      allowed: policy?.allowed_families ? !blocked : null,
      via: (active || held)?.id || null,
      reason: profile.ready ? null : profile.reason || null,
      how_to_connect: [...new Set(steps)],
    };
  });
}

function check(id, title, severity, state, detail, fix = null) {
  return { id, title, severity, status: state, detail, fix: state === "ok" ? null : fix };
}

export async function runDoctor(options = {}) {
  const env = options.env || process.env;
  if (options.testDir !== undefined && options.testDir !== null && typeof options.testDir !== "string") {
    throw new Error("test_dir must be a string");
  }
  const projectDir = realOrResolved(options.projectDir || projectDirectory(env));
  const projectFile = join(projectDir, PROJECT_OVERRIDE_NAME);
  const projectFileExists = isFile(projectFile);

  let policy = null;
  let configError = null;
  try {
    policy = loadConfig({ env, configPath: options.configPath, projectDir }).config.policy;
  } catch (err) {
    configError = err.message;
  }

  const requested = typeof options.testDir === "string" && options.testDir.trim() ? options.testDir.trim() : null;
  let testDir = projectDir;
  let testDirValue = null;
  if (requested) {
    testDir = confineTestDir(requested, projectDir);
    testDirValue = requested;
  } else {
    const fromFile = policy ? policy.test_dir : rawTestDir(projectFile, projectDir);
    if (fromFile) {
      try {
        testDir = confineTestDir(fromFile, projectDir);
        testDirValue = fromFile;
      } catch {
        testDir = projectDir;
      }
    }
  }
  const testDirExists = isDirectory(testDir);

  let st = null;
  let statusError = configError;
  if (!configError) {
    try {
      st = await status({ env, configPath: options.configPath, projectDir, checkAuth: options.checkAuth, authCache: true });
    } catch (err) {
      statusError = err.message;
    }
  }
  const profiles = st ? Object.entries(st.profiles) : [];
  const ready = profiles.filter(([, profile]) => profile.ready);
  const readyFamilies = [...new Set(ready.map(([, profile]) => profile.family).filter(Boolean))];
  const readyOperators = ready
    .map(([, profile]) => profile.backends.find((backend) => backend.id === profile.active_backend)?.operator)
    .filter(Boolean);
  const blockedFamilies = [...new Set(profiles.flatMap(([, profile]) => profile.backends
    .filter((backend) => backend.family_allowed === false && backend.ready_if_allowed)
    .flatMap((backend) => backend.missing_families || [])))];
  const familyless = profiles
    .filter(([, profile]) => profile.backends.some((backend) => backend.family_allowed === false && backend.ready_if_allowed && !backend.family))
    .map(([name]) => name);
  const suggestedFamilies = [...new Set([...readyFamilies, ...readyOperators, ...blockedFamilies])].sort();

  const checks = {};
  const { sources, outside } = instructionSources(testDir, projectDir);
  const outsideNote = outside.length ? `; ${outside.join(", ")} points outside the project root and does not count` : "";
  const testDirNote = testDir !== projectDir && !testDirExists
    ? `; test_dir "${testDirValue}" does not exist or is not a directory, so the project root was used`
    : "";
  const instructionFile = sources[0]?.path || null;
  const targetFile = instructionFile || join(testDir, "AGENTS.md");
  const sourceList = sources.map((source) => source.path).join(", ");

  checks.instructions = sources.length
    ? check("instructions", "Instruction file", "required", "ok", `found ${sourceList}${outsideNote}${testDirNote}`)
    : check(
      "instructions",
      "Instruction file",
      "required",
      "missing",
      `no AGENTS.md or CLAUDE.md in ${testDir}${testDir === projectDir ? "" : ` or ${projectDir}`}${outsideNote}${testDirNote}`,
      `run the qa-skills:pw-project-bootstrap skill, or write AGENTS.md in ${testDir} with the sections Project profile, Gate commands, Test conventions, Skills, Boundaries`,
    );

  for (const section of SECTIONS) {
    const hits = sources.flatMap((source) => findSections(source.entries, section.heading).map((hit) => ({ ...hit, path: source.path })));
    const absent = sources.length ? `no "${section.heading}" heading (# to ###) in ${sourceList}` : "no instruction file";
    const addFix = `add a "## ${section.heading}" section to ${targetFile} with ${section.hint}`;
    if (hits.length === 0) {
      checks[section.id] = check(section.id, section.title, section.severity, "missing", absent, addFix);
    } else if (section.id === "gate-commands" && !hits.some((hit) => hit.hasCode)) {
      const hit = hits[0];
      checks[section.id] = check(
        section.id,
        section.title,
        section.severity,
        "missing",
        `"${hit.title}" in ${hit.path} has no inline code or fenced block`,
        `put the gate commands in backticks or a fenced block under "${hit.title}" in ${hit.path}`,
      );
    } else {
      const hit = hits.find((h) => h.hasCode) || hits[0];
      const detail = `found "${"#".repeat(hit.level)} ${hit.title}" in ${hit.path}${section.id === "gate-commands" ? " with commands" : ""}`;
      checks[section.id] = check(section.id, section.title, section.severity, "ok", detail);
    }
  }

  const connectedNote = suggestedFamilies.length
    ? `connected now: ${suggestedFamilies.join(", ")} (connected does not mean allowed)`
    : "no model is connected yet (connections lists the steps)";
  const askFamilies = `ask the user which model families may receive this project's code, then write their answer as "allowed_families" in ${projectFile}; ${connectedNote}`;
  if (configError) {
    checks["model-policy"] = check("model-policy", "Allowed model families", "required", "missing", configError, "fix the configuration error named in detail, then run project_doctor again");
  } else if (policy.allowed_families === null) {
    checks["model-policy"] = check(
      "model-policy",
      "Allowed model families",
      "required",
      "missing",
      projectFileExists ? `allowed_families is not set in ${projectFile}` : `${projectFile} does not exist`,
      askFamilies,
    );
  } else if (policy.allowed_families.length === 0) {
    checks["model-policy"] = check(
      "model-policy",
      "Allowed model families",
      "required",
      "missing",
      `allowed_families in ${projectFile} is empty, so no profile can be used`,
      askFamilies,
    );
  } else {
    checks["model-policy"] = check("model-policy", "Allowed model families", "required", "ok", `allowed: ${policy.allowed_families.join(", ")}`);
  }

  if (statusError) {
    checks["ready-profile"] = check("ready-profile", "Ready model profile", "required", "missing", `configuration failed to load: ${statusError}`, "fix the configuration error, then run project_doctor again");
  } else if (ready.length) {
    checks["ready-profile"] = check("ready-profile", "Ready model profile", "required", "ok", `ready: ${ready.map(([name, profile]) => `${name} (${profile.family || "unknown family"})`).join(", ")}`);
  } else if (blockedFamilies.length || familyless.length) {
    const details = [];
    const fixes = [];
    if (blockedFamilies.length) {
      details.push(`ready backends of ${blockedFamilies.join(", ")} are not in allowed_families`);
      fixes.push(`add ${blockedFamilies.map((family) => `"${family}"`).join(" or ")} to allowed_families in ${projectFile}`);
    }
    if (familyless.length) {
      details.push(`profile ${familyless.map((name) => `"${name}"`).join(", ")} has no model family`);
      fixes.push(`set "family" on profile ${familyless.map((name) => `"${name}"`).join(", ")} in models.json and list that family in allowed_families`);
    }
    checks["ready-profile"] = check(
      "ready-profile",
      "Ready model profile",
      "required",
      "missing",
      `no ready profile; ${details.join("; ")}`,
      `${fixes.join("; ")}; or make a profile of an allowed family ready (coordinator_status lists the setup steps)`,
    );
  } else {
    checks["ready-profile"] = check(
      "ready-profile",
      "Ready model profile",
      "required",
      "missing",
      profiles.length ? `no ready profile among ${profiles.map(([name]) => name).join(", ")}` : "no model profile is configured",
      "sign in to one model CLI or export one API key; coordinator_status lists the setup step for each backend",
    );
  }

  if (configError) {
    checks["sensitive-terms"] = check("sensitive-terms", "Project sensitive terms", "recommended", "unknown", `cannot read the project policy: ${configError}`, "fix the configuration error named in model-policy, then run project_doctor again");
  } else if (policy.sensitive_terms === null) {
    checks["sensitive-terms"] = check(
      "sensitive-terms",
      "Project sensitive terms",
      "recommended",
      "missing",
      projectFileExists ? `sensitive_terms is not set in ${projectFile}` : `${projectFile} does not exist`,
      `add "sensitive_terms": ["<domain word>"] to ${projectFile} with the words that need two reviewers, or [] when there are none`,
    );
  } else {
    const terms = policy.sensitive_terms;
    checks["sensitive-terms"] = check("sensitive-terms", "Project sensitive terms", "recommended", "ok", terms.length ? `project terms: ${terms.join(", ")}` : "empty list: the project adds no terms");
  }

  const playwrightConfig = PLAYWRIGHT_CONFIGS.map((name) => join(testDir, name)).find(isFile);
  const candidates = !playwrightConfig && testDirValue === null ? testDirCandidates(projectDir) : [];
  const candidateNote = candidates.length
    ? `; folders with a Playwright config: ${candidates.map((candidate) => candidate.path).join(", ")}. Ask the user which one holds the tests and pass it as test_dir`
    : "";
  checks["playwright-config"] = playwrightConfig
    ? check("playwright-config", "Playwright config", "recommended", "ok", `found ${playwrightConfig}`)
    : check(
      "playwright-config",
      "Playwright config",
      "recommended",
      "missing",
      isDirectory(testDir) ? `no playwright.config.{ts,mts,js,mjs,cjs} in ${testDir}` : `${testDir} does not exist`,
      `add playwright.config.ts to ${testDir}, or set test_dir in ${PROJECT_OVERRIDE_NAME} to the folder that has it${candidateNote}`,
    );

  const envExample = join(testDir, ".env.example");
  checks["env-example"] = isFile(envExample)
    ? check("env-example", ".env.example", "recommended", "ok", `found ${envExample}`)
    : check("env-example", ".env.example", "recommended", "missing", `no .env.example in ${testDir}`, `add ${envExample} listing the variables the tests read, without real values`);

  const apiMention = sources.find((source) => /openapi|swagger/i.test(source.text));
  checks["api-spec"] = apiMention
    ? check("api-spec", "API description reference", "recommended", "ok", `OpenAPI or Swagger is mentioned in ${apiMention.path}`)
    : check(
      "api-spec",
      "API description reference",
      "recommended",
      "missing",
      sources.length ? `no OpenAPI or Swagger reference in ${sourceList}` : "no instruction file",
      `name the OpenAPI or Swagger description (URL or file path) in the Project profile section of ${targetFile}`,
    );

  const qaSkills = qaSkillsState(env);
  if (qaSkills.installed === null) {
    checks["qa-skills"] = check("qa-skills", "qa-skills plugin", "recommended", "unknown", `cannot read ${qaSkills.file}`, "check with /plugin in Claude Code that the qa-skills plugin is installed");
  } else if (qaSkills.installed) {
    checks["qa-skills"] = check("qa-skills", "qa-skills plugin", "recommended", "ok", `${qaSkills.key} is listed in ${qaSkills.file}`);
  } else {
    checks["qa-skills"] = check("qa-skills", "qa-skills plugin", "recommended", "missing", `qa-skills is not listed in ${qaSkills.file}`, "install the qa-skills plugin in Claude Code: /plugin install qa-skills@<marketplace>");
  }

  const dualTitle = "Two reviewer families for any author";
  const addFamilyToPolicy = policy?.allowed_families ? " and add its family to allowed_families" : "";
  if (statusError) {
    checks["dual-review"] = check("dual-review", dualTitle, "recommended", "unknown", "configuration failed to load", "fix the configuration error named in ready-profile, then run project_doctor again");
  } else if (readyFamilies.length >= 3) {
    checks["dual-review"] = check("dual-review", dualTitle, "recommended", "ok", `ready families: ${readyFamilies.join(", ")}; two reviewers of distinct families remain whatever the author's family`);
  } else if (readyFamilies.length === 2) {
    const [first, second] = readyFamilies;
    checks["dual-review"] = check(
      "dual-review",
      dualTitle,
      "recommended",
      "missing",
      `ready families: ${first}, ${second}; dual review works only when the author's model is from a third family; with an author from ${first} or ${second} only one independent reviewer remains`,
      `make a profile of a third model family ready (coordinator_status lists the setup steps)${addFamilyToPolicy}`,
    );
  } else {
    checks["dual-review"] = check(
      "dual-review",
      dualTitle,
      "recommended",
      "missing",
      `ready families: ${readyFamilies.join(", ") || "none"}; sensitive work needs two`,
      `make a profile of a second model family ready (coordinator_status lists the setup steps)${addFamilyToPolicy}`,
    );
  }

  const ordered = CHECK_ORDER.map((id) => checks[id]);
  const missing = (severity) => ordered.filter((c) => c.severity === severity && c.status === "missing").map((c) => c.id);
  const missingRequired = missing("required");
  return {
    project_dir: projectDir,
    test_dir: testDir,
    test_dir_exists: testDirExists,
    test_dir_candidates: candidates,
    instruction_file: instructionFile,
    instruction_files: sources.map((source) => source.path),
    run_dir: runDirectory(env),
    connections: connectionRows(profiles, policy),
    ok: missingRequired.length === 0,
    missing_required: missingRequired,
    missing_recommended: missing("recommended"),
    checks: ordered,
  };
}
