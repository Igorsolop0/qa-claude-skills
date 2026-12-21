// Read-only project readiness check behind the project_doctor tool.

import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
const MANIFEST_READ_LIMIT = 200_000;
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "build", "coverage", "vendor", "target", "playwright-report", "test-results"]);
const CONFIG_EXTENSIONS = ["ts", "mts", "js", "mjs", "cjs"];
const FRAMEWORK_CONFIGS = [
  ["playwright", PLAYWRIGHT_CONFIGS],
  ["cypress", [...CONFIG_EXTENSIONS.map((ext) => `cypress.config.${ext}`), "cypress.json"]],
  ["webdriverio", CONFIG_EXTENSIONS.map((ext) => `wdio.conf.${ext}`)],
];
const MANIFESTS = ["package.json", "requirements.txt", "pyproject.toml", "Pipfile", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile"];
const FRAMEWORK_MENTIONS = [
  ["playwright", /playwright/i],
  ["cypress", /\bcypress\b/i],
  ["selenium", /selenium/i],
  ["webdriverio", /webdriverio|@wdio\//i],
];
const TEST_FOLDER_NAMES = new Set([
  "qa", "e2e", "tests", "test", "autotests", "automation", "specs", "e2e-tests", "ui-tests", "integration-tests", "cypress", "playwright", "selenium",
]);

function readManifest(path) {
  try {
    if (statSync(path).size > MANIFEST_READ_LIMIT) return "";
  } catch {
    return "";
  }
  return readText(path) ?? "";
}

// The test frameworks a folder shows: by config file first, then by what its manifests name.
function folderFrameworks(dir, fileNames) {
  const byConfig = FRAMEWORK_CONFIGS
    .map(([framework, configs]) => ({ framework, file: configs.find((name) => fileNames.has(name)) }))
    .filter((hit) => hit.file);
  if (byConfig.length) return { tier: "config", frameworks: byConfig.map((hit) => hit.framework), evidence: byConfig[0].file };
  for (const manifest of MANIFESTS.filter((name) => fileNames.has(name))) {
    const text = readManifest(join(dir, manifest));
    const named = FRAMEWORK_MENTIONS.filter(([, pattern]) => pattern.test(text)).map(([framework]) => framework);
    if (named.length) return { tier: "manifest", frameworks: named, evidence: `${manifest} names ${named.join(", ")}` };
  }
  return { tier: null, frameworks: [], evidence: null };
}

function listFolder(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function fileNamesOf(entries) {
  return new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
}

// Folders below the project root that look like the test project, for a project that has not set test_dir.
// A framework config outranks a manifest that names a framework, which outranks a folder name.
function testDirCandidates(projectDir) {
  const folders = [];
  const walk = (dir, depth) => {
    if (folders.length >= CANDIDATE_SCAN_LIMIT) return;
    const entries = listFolder(dir);
    if (depth > 0) folders.push({ dir, name: basename(dir), fileNames: fileNamesOf(entries) });
    if (depth >= CANDIDATE_DEPTH) return;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIPPED_FOLDERS.has(entry.name)) continue;
      walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(projectDir, 0);

  const row = (folder, frameworks, evidence) => ({
    path: relative(projectDir, folder.dir).split(sep).join("/"),
    frameworks,
    evidence,
    instruction_file: folder.fileNames.has("AGENTS.md") || folder.fileNames.has("CLAUDE.md"),
  });
  const byConfig = [];
  for (const folder of folders) {
    const hits = FRAMEWORK_CONFIGS
      .map(([framework, configs]) => ({ framework, file: configs.find((name) => folder.fileNames.has(name)) }))
      .filter((hit) => hit.file);
    if (hits.length) byConfig.push(row(folder, hits.map((hit) => hit.framework), hits[0].file));
  }
  if (byConfig.length) return byConfig.slice(0, CANDIDATE_LIMIT);

  const byManifest = [];
  for (const folder of folders) {
    if (!MANIFESTS.some((name) => folder.fileNames.has(name))) continue;
    const found = folderFrameworks(folder.dir, folder.fileNames);
    if (found.tier === "manifest") byManifest.push(row(folder, found.frameworks, found.evidence));
  }
  if (byManifest.length) return byManifest.slice(0, CANDIDATE_LIMIT);

  return folders
    .filter((folder) => TEST_FOLDER_NAMES.has(folder.name.toLowerCase()))
    .map((folder) => row(folder, [], "folder name"))
    .slice(0, CANDIDATE_LIMIT);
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
  let testDirSource = "project-root";
  if (requested) {
    testDir = confineTestDir(requested, projectDir);
    testDirValue = requested;
    testDirSource = "argument";
  } else {
    const fromFile = policy ? policy.test_dir : rawTestDir(projectFile, projectDir);
    if (fromFile) {
      try {
        testDir = confineTestDir(fromFile, projectDir);
        testDirValue = fromFile;
        testDirSource = "project-file";
      } catch {
        testDir = projectDir;
      }
    }
  }
  // Nobody named the test folder: the root is it when it holds a framework config, otherwise look below it.
  let candidates = [];
  let detectedNote = "";
  if (testDirValue === null && folderFrameworks(projectDir, fileNamesOf(listFolder(projectDir))).tier !== "config") {
    candidates = testDirCandidates(projectDir);
    if (candidates.length === 1) {
      const only = candidates[0];
      testDir = confineTestDir(only.path, projectDir);
      testDirSource = "detected";
      detectedNote = `; test_dir was detected: ${only.path} (${only.evidence}). Set "test_dir": "${only.path}" in ${PROJECT_OVERRIDE_NAME} to keep it`;
    }
  }
  const testDirExists = isDirectory(testDir);
  const frameworks = folderFrameworks(testDir, fileNamesOf(listFolder(testDir))).frameworks;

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
    ? check("instructions", "Instruction file", "required", "ok", `found ${sourceList}${outsideNote}${testDirNote}${detectedNote}`)
    : check(
      "instructions",
      "Instruction file",
      "required",
      "missing",
      `no AGENTS.md or CLAUDE.md in ${testDir}${testDir === projectDir ? "" : ` or ${projectDir}`}${outsideNote}${testDirNote}${detectedNote}`,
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
  const listed = testDirSource === "project-root" ? candidates : [];
  const candidateNote = listed.length
    ? `; folders that look like the test project: ${listed.map((candidate) => `${candidate.path}${candidate.frameworks.length ? ` (${candidate.frameworks.join(", ")})` : ""}`).join(", ")}. Ask the user which one holds the tests and pass it as test_dir`
    : "";
  const otherFrameworks = frameworks.filter((framework) => framework !== "playwright");
  const nothingFound = testDirSource === "project-root" && testDirValue === null && !listed.length && !frameworks.length;
  const playwrightDetail = !isDirectory(testDir)
    ? `${testDir} does not exist`
    : `no playwright.config.{ts,mts,js,mjs,cjs} in ${testDir}${otherFrameworks.length ? `; found ${otherFrameworks.join(", ")} there` : ""}${nothingFound ? "; no test folder was found below the project root either" : ""}`;
  const playwrightFix = otherFrameworks.length
    ? `the qa-skills writers produce Playwright tests: tell the user that ${otherFrameworks.join(", ")} tests will not be written by them, and ask whether to add Playwright in ${testDir}`
    : `add playwright.config.ts to ${testDir}, or set test_dir in ${PROJECT_OVERRIDE_NAME} to the folder that has it${candidateNote}`;
  checks["playwright-config"] = playwrightConfig
    ? check("playwright-config", "Playwright config", "recommended", "ok", `found ${playwrightConfig}`)
    : check("playwright-config", "Playwright config", "recommended", "missing", playwrightDetail, playwrightFix);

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
    test_dir_source: testDirSource,
    test_dir_candidates: candidates,
    frameworks,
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
