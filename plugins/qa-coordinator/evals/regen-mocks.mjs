#!/usr/bin/env node
// Rewrites the fixed eval mocks from what the real server returns for each case's project/ folder.
// Usage, from anywhere: node plugins/qa-coordinator/evals/regen-mocks.mjs
// It starts the server with a temporary HOME and two stub CLIs (claude, codex) that count as signed
// in, so the output does not depend on this machine. No model is called. ask_*.md are not touched.

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const evalsDir = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(evalsDir, "../mcp/server.mjs");
const SUITE = "mocks/qa-coordinator";
const STUB_BIN = "/usr/local/bin";
const RUN_DIR = ".qa-coordinator-runs";

// case folder whose project/ is used, the tool calls to make, and where each result goes
const PLAN = [
  {
    project: "coordinator-does-not-author",
    out: SUITE,
    calls: {
      project_doctor: {},
      coordinator_status: { run_id: "default" },
      route_qa_task: { lane: "test-gen", description: "API contract test for POST /api/tickets", author_profile: "claude" },
    },
  },
  { project: "doctor-empty-project", out: "doctor-empty-project/mocks/qa-coordinator", calls: { project_doctor: {} } },
  { project: "doctor-no-gate-commands", out: "doctor-no-gate-commands/mocks/qa-coordinator", calls: { project_doctor: {} } },
  { project: "doctor-no-model-policy", out: "doctor-no-model-policy/mocks/qa-coordinator", calls: { project_doctor: {} } },
  {
    project: "sensitive-single-family",
    out: "sensitive-single-family/mocks/qa-coordinator",
    calls: {
      project_doctor: {},
      coordinator_status: { run_id: "default" },
      route_qa_task: {
        lane: "test-gen",
        description: "e2e tests for the payment flow: pay for a priority ticket with a saved card",
        author_profile: "claude",
      },
    },
  },
];

const work = realpathSync(mkdtempSync(join(tmpdir(), "qa-coord-mocks-")));
const home = join(work, "home");
const bin = join(work, "bin");
const runDir = join(work, "runs");
for (const dir of [bin, runDir, join(home, ".claude", "plugins")]) mkdirSync(dir, { recursive: true });
for (const cli of ["claude", "codex"]) writeFileSync(join(bin, cli), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
writeFileSync(
  join(home, ".claude", "plugins", "installed_plugins.json"),
  JSON.stringify({ version: 2, plugins: { "qa-skills@qa-claude-skills": [{ scope: "user", version: "0.5.0" }] } }),
);

function callServer(env, cwd, calls) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [serverPath], { env, cwd, stdio: ["pipe", "pipe", "inherit"] });
    const names = Object.keys(calls);
    const results = new Map();
    let buffer = "";
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`server did not answer in 30 s (${names.join(", ")})`));
    }, 30000);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (typeof message.id !== "number" || message.id < 1) continue;
        results.set(names[message.id - 1], message.result.content[0].text);
      }
      if (results.size === names.length) {
        clearTimeout(timer);
        child.kill();
        done(results);
      }
    });
    names.forEach((name, index) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name, arguments: calls[name] } })}\n`);
    });
  });
}

try {
  for (const step of PLAN) {
    const project = join(work, step.project);
    cpSync(join(evalsDir, step.project, "project"), project, { recursive: true });
    const env = {
      HOME: home,
      PATH: `${bin}:/bin:/usr/bin`,
      QA_COORDINATOR_PROJECT_DIR: project,
      QA_COORDINATOR_RUN_DIR: runDir,
    };
    const results = await callServer(env, project, step.calls);
    for (const [name, text] of results) {
      // A fixed mock cannot know the run's temporary workspace, so machine paths become relative.
      const portable = text.split(project).join(".").split(runDir).join(RUN_DIR).split(bin).join(STUB_BIN).split(home).join("~");
      JSON.parse(portable);
      mkdirSync(join(evalsDir, step.out), { recursive: true });
      writeFileSync(join(evalsDir, step.out, `${name}.md`), `${portable}\n`);
      console.log(`${step.out}/${name}.md`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
