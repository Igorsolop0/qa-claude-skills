import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  askProfile,
  confinePath,
  loadConfig,
  projectDirectory,
  resolveRunOutputPath,
  runDirectory,
  writeRunOutput,
} from "../mcp/providers.mjs";
import { callTool } from "../mcp/server.mjs";

const here = resolve(fileURLToPath(import.meta.url), "..");
const serverPath = resolve(here, "../mcp/server.mjs");
const scriptPath = resolve(here, "../skills/qa-coordinator/scripts/ask-model.mjs");
const nodeDir = dirname(process.execPath);
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

function makeSandbox(limits = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "qa-coord-conf-")));
  const home = join(top, "home");
  const run = join(home, "runs");
  const project = join(top, "project");
  const outside = join(top, "outside");
  for (const dir of [home, run, project, outside]) mkdirSync(dir, { recursive: true });
  // ask_* refuses to send anything until the project names the vendors that may read its code.
  writeFileSync(join(project, "qa-coordinator.project.json"), JSON.stringify({ allowed_families: ["*"] }));

  const marker = join(top, "backend-calls.log");
  const cli = join(top, "mock-cli");
  writeFileSync(cli, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const chunks = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(marker)}, "call:" + process.argv.slice(2).join("|") + "\\n");
  process.stdout.write("MOCK_OK:" + process.argv.slice(2).join("|") + "::" + chunks.join("").trim());
});
`);
  chmodSync(cli, 0o755);
  const whereCli = join(top, "where-cli");
  writeFileSync(whereCli, `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => process.stdout.write("CWD:" + process.cwd()));
`);
  chmodSync(whereCli, 0o755);

  const config = join(top, "models.json");
  writeFileSync(config, JSON.stringify({
    replace_defaults: true,
    limits,
    profiles: {
      mock: {
        family: "openai",
        backends: [{
          id: "mock-cli",
          transport: "cli",
          command: cli,
          args: [],
          promptMode: "stdin",
          imageFlag: "--file",
          supportsImages: true,
          family: "openai",
        }],
      },
      where: {
        family: "openai",
        backends: [{ id: "where-cli", transport: "cli", command: whereCli, args: [], promptMode: "stdin", family: "openai" }],
      },
    },
  }));

  const env = {
    PATH: nodeDir,
    HOME: home,
    QA_COORDINATOR_RUN_DIR: run,
    QA_COORDINATOR_PROJECT_DIR: project,
    QA_COORDINATOR_CONFIG: config,
  };
  const backendCalls = () => (existsSync(marker) ? readFileSync(marker, "utf8").split("\n").filter(Boolean) : []);
  return { top, home, run, project, outside, env, backendCalls, cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

function spawnMcpServer(env, cwd) {
  const child = spawn(process.execPath, [serverPath], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter(msg);
    }
  });
  const rpc = (method, params = {}) => new Promise((resolvePromise, rejectPromise) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectPromise(new Error(`RPC ${method} timed out`));
    }, 8000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolvePromise(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const ask = async (args) => {
    const res = await rpc("tools/call", { name: "ask_model", arguments: { profile: "mock", prompt: "review", ...args } });
    const text = res.result.content[0].text;
    return res.result.isError ? { error: text } : JSON.parse(text);
  };
  const close = () => {
    rl.close();
    child.kill("SIGTERM");
  };
  return { rpc, ask, close };
}

function runScript(sb, args, cwd = sb.project) {
  return spawnSync(process.execPath, [scriptPath, ...args], { cwd, env: sb.env, encoding: "utf8", timeout: 8000 });
}

function mkfifo(path) {
  spawnSync("/usr/bin/mkfifo", [path], { stdio: "ignore" });
  assert.ok(statSync(path).isFIFO(), `mkfifo ${path}`);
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

test("confinePath rejects symlinks that lead outside the roots, dangling or not", () => {
  const sb = makeSandbox();
  try {
    symlinkSync(join(sb.outside, "target.md"), join(sb.run, "link.md"));
    assert.throws(() => confinePath(join(sb.run, "link.md"), [sb.run]), /outside the allowed/);
    assert.throws(() => confinePath("link.md", [sb.run]), /outside the allowed/);

    symlinkSync(join(sb.outside, "newdir"), join(sb.run, "dangling-dir"));
    assert.throws(() => confinePath(join(sb.run, "dangling-dir", "x.md"), [sb.run]), /outside the allowed/);

    symlinkSync(sb.outside, join(sb.run, "outdir"));
    assert.throws(() => confinePath(join(sb.run, "outdir", "x.md"), [sb.run]), /outside the allowed/);

    symlinkSync("missing/../outdir/x.md", join(sb.run, "hidden.md"));
    assert.throws(() => confinePath(join(sb.run, "hidden.md"), [sb.run]), /outside the allowed/);

    symlinkSync("loop-b", join(sb.run, "loop-a"));
    symlinkSync("loop-a", join(sb.run, "loop-b"));
    assert.throws(() => confinePath(join(sb.run, "loop-a", "x.md"), [sb.run]), /too many symbolic links/);

    mkdirSync(join(sb.run, "sub"));
    symlinkSync(join(sb.run, "sub"), join(sb.run, "inner"));
    assert.equal(confinePath(join(sb.run, "inner", "x.md"), [sb.run]), join(sb.run, "sub", "x.md"));
    assert.equal(confinePath(join(sb.run, "new.md"), [sb.run]), join(sb.run, "new.md"));
  } finally {
    sb.cleanup();
  }
});

test("confinePath keeps a symlinked root, accepts ..names, resolves relative paths and ~/", () => {
  const sb = makeSandbox();
  try {
    const realRoot = join(sb.top, "real-root");
    const aliasRoot = join(sb.top, "alias-root");
    mkdirSync(realRoot);
    symlinkSync(realRoot, aliasRoot);
    assert.equal(confinePath(join(aliasRoot, "a", "out.md"), [aliasRoot]), join(realRoot, "a", "out.md"));

    assert.equal(confinePath(join(sb.run, "..notes.md"), [sb.run]), join(sb.run, "..notes.md"));
    assert.throws(() => confinePath(join(sb.run, "..", "x.md"), [sb.run]), /outside the allowed/);

    assert.equal(confinePath("reviews/a.md", [sb.run]), join(sb.run, "reviews", "a.md"));
    assert.equal(confinePath("a.md", [sb.run, sb.project], { base: sb.project }), join(sb.project, "a.md"));

    const env = { HOME: sb.home };
    assert.equal(confinePath("~/runs/a.md", [sb.run], { env }), join(sb.run, "a.md"));
    assert.throws(() => confinePath("~/elsewhere.md", [sb.run], { env }), /outside the allowed/);
  } finally {
    sb.cleanup();
  }
});

test("projectDirectory comes from QA_COORDINATOR_PROJECT_DIR or the start cwd", () => {
  assert.equal(projectDirectory({ QA_COORDINATOR_PROJECT_DIR: "/some/project" }), "/some/project");
  assert.equal(projectDirectory({}), process.cwd());
});

test("ask_model output_path: dangling symlink is rejected before the backend runs (stdio server)", async () => {
  const sb = makeSandbox({ max_calls_per_run: 1 });
  symlinkSync(join(sb.outside, "target.md"), join(sb.run, "link.md"));
  writeFileSync(join(sb.run, "kept.md"), "original\n");
  symlinkSync(join(sb.run, "kept.md"), join(sb.run, "inner-link.md"));
  const mcp = spawnMcpServer(sb.env);
  try {
    const dangling = await mcp.ask({ output_path: "link.md", run_id: "r1" });
    assert.match(dangling.error, /outside the allowed/);
    const absolute = await mcp.ask({ output_path: join(sb.run, "link.md"), run_id: "r1" });
    assert.match(absolute.error, /outside the allowed/);
    const leafLink = await mcp.ask({ output_path: "inner-link.md", run_id: "r1" });
    assert.match(leafLink.error, /symbolic link/);
    const escape = await mcp.ask({ output_path: join(sb.outside, "new", "out.md"), run_id: "r1" });
    assert.match(escape.error, /outside the allowed/);
    assert.equal(existsSync(join(sb.outside, "target.md")), false);
    assert.equal(existsSync(join(sb.outside, "new")), false);
    assert.equal(readFileSync(join(sb.run, "kept.md"), "utf8"), "original\n");
    assert.deepEqual(sb.backendCalls(), []);

    const relative = await mcp.ask({ output_path: "reviews/ok.md", run_id: "r1" });
    assert.equal(relative.saved_to, join(sb.run, "reviews", "ok.md"));
    assert.equal(readFileSync(relative.saved_to, "utf8"), "MOCK_OK:::review\n");

    const tilde = await mcp.ask({ output_path: "~/runs/tilde.md", run_id: "r2" });
    assert.equal(tilde.saved_to, join(sb.run, "tilde.md"));

    const dotted = await mcp.ask({ output_path: "..notes.md", run_id: "r3" });
    assert.equal(dotted.saved_to, join(sb.run, "..notes.md"));
    assert.equal(sb.backendCalls().length, 3);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("ask_model cwd and images: the project root never comes from the tool cwd (stdio server)", async () => {
  const sb = makeSandbox();
  writeFileSync(join(sb.outside, "secret.png"), PNG);
  mkdirSync(join(sb.project, "sub"));
  writeFileSync(join(sb.project, "sub", "shot.png"), PNG);
  symlinkSync(join(sb.outside, "secret.png"), join(sb.project, "linked.png"));
  const mcp = spawnMcpServer(sb.env);
  try {
    const rootCwd = await mcp.ask({ cwd: "/", images: [join(sb.outside, "secret.png")] });
    assert.match(rootCwd.error, /outside the allowed/);
    const outsideCwd = await mcp.ask({ cwd: sb.outside });
    assert.match(outsideCwd.error, /outside the allowed/);
    const outsideImage = await mcp.ask({ images: [join(sb.outside, "secret.png")] });
    assert.match(outsideImage.error, /outside the allowed/);
    const linkedImage = await mcp.ask({ images: ["linked.png"] });
    assert.match(linkedImage.error, /outside the allowed/);
    const escapingRelative = await mcp.ask({ cwd: "sub", images: ["../../outside/secret.png"] });
    assert.match(escapingRelative.error, /outside the allowed/);
    assert.deepEqual(sb.backendCalls(), []);

    const viaCwd = await mcp.ask({ cwd: "sub", images: ["shot.png"] });
    assert.equal(viaCwd.text, `MOCK_OK:--file|${join(sb.project, "sub", "shot.png")}::review`);
    const viaRoot = await mcp.ask({ images: ["sub/shot.png"] });
    assert.equal(viaRoot.text, `MOCK_OK:--file|${join(sb.project, "sub", "shot.png")}::review`);
    const runCwd = await mcp.ask({ cwd: sb.run });
    assert.equal(runCwd.text, "MOCK_OK:::review");
    assert.equal(sb.backendCalls().length, 3);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("without QA_COORDINATOR_PROJECT_DIR the project root is the server start cwd (stdio server)", async () => {
  const sb = makeSandbox();
  writeFileSync(join(sb.outside, "secret.png"), PNG);
  writeFileSync(join(sb.project, "shot.png"), PNG);
  const { QA_COORDINATOR_PROJECT_DIR, ...env } = sb.env;
  const mcp = spawnMcpServer(env, sb.project);
  try {
    const rootCwd = await mcp.ask({ cwd: "/", images: [join(sb.outside, "secret.png")] });
    assert.match(rootCwd.error, /outside the allowed/);
    const outsideCwd = await mcp.ask({ cwd: sb.outside, images: ["secret.png"] });
    assert.match(outsideCwd.error, /outside the allowed/);
    assert.deepEqual(sb.backendCalls(), []);

    const inside = await mcp.ask({ images: ["shot.png"] });
    assert.equal(inside.text, `MOCK_OK:--file|${join(sb.project, "shot.png")}::review`);
    assert.equal(sb.backendCalls().length, 1);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("ask-model.mjs confines the prompt, images and output", () => {
  const sb = makeSandbox();
  try {
    writeFileSync(join(sb.project, "prompt.md"), "check this");
    writeFileSync(join(sb.outside, "secret.md"), "secret");
    writeFileSync(join(sb.outside, "secret.png"), PNG);
    symlinkSync(join(sb.outside, "secret.md"), join(sb.project, "linked-prompt.md"));
    symlinkSync(join(sb.outside, "target.md"), join(sb.run, "link.md"));

    const cases = [
      [["mock", join(sb.outside, "secret.md"), "out.md"], /outside the allowed/],
      [["mock", "linked-prompt.md", "out.md"], /outside the allowed/],
      [["mock", "prompt.md", join(sb.outside, "new", "out.md")], /outside the allowed/],
      [["mock", "prompt.md", "link.md"], /outside the allowed/],
      [["mock", "prompt.md", "out.md", join(sb.outside, "secret.png")], /outside the allowed/],
    ];
    for (const [args, message] of cases) {
      const res = runScript(sb, args);
      assert.equal(res.status, 1, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, message);
    }
    assert.equal(existsSync(join(sb.outside, "new")), false);
    assert.equal(existsSync(join(sb.outside, "target.md")), false);
    assert.equal(existsSync(join(sb.run, "out.md")), false);
    assert.deepEqual(sb.backendCalls(), []);

    const ok = runScript(sb, ["mock", "prompt.md", "reviews/out.md"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, new RegExp(`^ok ${join(sb.run, "reviews", "out.md")} `));
    assert.equal(readFileSync(join(sb.run, "reviews", "out.md"), "utf8"), "MOCK_OK:::check this\n");
    assert.equal(existsSync(join(sb.project, "reviews")), false);
    assert.equal(sb.backendCalls().length, 1);
  } finally {
    sb.cleanup();
  }
});

test("ask-model.mjs exports only what it exported before", async () => {
  const mod = await import(scriptPath);
  assert.deepEqual(Object.keys(mod).sort(), ["ask", "loadConfig", "status"]);
});

test("a CLI reviewer runs in the project root when no cwd is given (stdio server and script)", async () => {
  const sb = makeSandbox();
  writeFileSync(join(sb.project, "prompt.md"), "where");
  const mcp = spawnMcpServer(sb.env, sb.outside);
  try {
    const res = await mcp.ask({ profile: "where" });
    assert.equal(res.text, `CWD:${sb.project}`);
    const inRun = await mcp.ask({ profile: "where", cwd: sb.run });
    assert.equal(inRun.text, `CWD:${sb.run}`);

    const script = runScript(sb, ["where", join(sb.project, "prompt.md"), "where.md"], sb.run);
    assert.equal(script.status, 0, script.stderr);
    assert.equal(readFileSync(join(sb.run, "where.md"), "utf8"), `CWD:${sb.project}\n`);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("hard links are refused for the output path, images and the script prompt", async () => {
  const sb = makeSandbox();
  writeFileSync(join(sb.outside, "target.md"), "outside\n");
  linkSync(join(sb.outside, "target.md"), join(sb.run, "hard.md"));
  writeFileSync(join(sb.outside, "secret.png"), PNG);
  linkSync(join(sb.outside, "secret.png"), join(sb.project, "hard.png"));
  writeFileSync(join(sb.outside, "secret.md"), "secret");
  linkSync(join(sb.outside, "secret.md"), join(sb.project, "hard-prompt.md"));
  writeFileSync(join(sb.project, "prompt.md"), "check this");
  const mcp = spawnMcpServer(sb.env);
  try {
    const output = await mcp.ask({ output_path: "hard.md" });
    assert.match(output.error, /hard link/);
    const image = await mcp.ask({ images: ["hard.png"] });
    assert.match(image.error, /hard link/);
    assert.deepEqual(sb.backendCalls(), []);
    assert.equal(readFileSync(join(sb.outside, "target.md"), "utf8"), "outside\n");

    const prompt = runScript(sb, ["mock", "hard-prompt.md", "out.md"]);
    assert.equal(prompt.status, 1);
    assert.match(prompt.stderr, /hard link/);
    const scriptOut = runScript(sb, ["mock", "prompt.md", "hard.md"]);
    assert.equal(scriptOut.status, 1);
    assert.match(scriptOut.stderr, /hard link/);
    assert.throws(() => writeRunOutput("hard.md", "x", sb.env), /hard link/);
    assert.equal(readFileSync(join(sb.outside, "target.md"), "utf8"), "outside\n");
    assert.deepEqual(sb.backendCalls(), []);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("writeRunOutput writes nothing when the path changes after it was opened", () => {
  const sb = makeSandbox();
  try {
    mkdirSync(join(sb.run, "sub"));
    assert.throws(
      () => writeRunOutput("sub/out.md", "payload", sb.env, {
        afterOpen: () => {
          renameSync(join(sb.run, "sub"), join(sb.run, "sub-moved"));
          symlinkSync(sb.outside, join(sb.run, "sub"));
        },
      }),
      /changed/,
    );
    assert.equal(existsSync(join(sb.outside, "out.md")), false);
    assert.equal(statSync(join(sb.run, "sub-moved", "out.md")).size, 0);

    writeFileSync(join(sb.run, "swap.md"), "old\n");
    assert.throws(
      () => writeRunOutput("swap.md", "payload", sb.env, {
        afterOpen: () => {
          unlinkSync(join(sb.run, "swap.md"));
          writeFileSync(join(sb.run, "swap.md"), "new\n");
        },
      }),
      /changed/,
    );
    assert.equal(readFileSync(join(sb.run, "swap.md"), "utf8"), "new\n");

    assert.equal(writeRunOutput("swap.md", "replaced", sb.env), join(sb.run, "swap.md"));
    assert.equal(readFileSync(join(sb.run, "swap.md"), "utf8"), "replaced\n");
  } finally {
    sb.cleanup();
  }
});

test("a FIFO or directory is refused as an image, prompt or output, and nothing blocks (stdio server and script)", async () => {
  const sb = makeSandbox();
  mkfifo(join(sb.project, "hang.png"));
  mkdirSync(join(sb.project, "folder.png"));
  mkfifo(join(sb.project, "hang-prompt.md"));
  mkdirSync(join(sb.project, "folder-prompt.md"));
  mkfifo(join(sb.run, "pipe.md"));
  writeFileSync(join(sb.project, "prompt.md"), "check this");
  const mcp = spawnMcpServer(sb.env);
  try {
    const fifoImage = await mcp.ask({ images: ["hang.png"] });
    assert.match(fifoImage.error, /image path is not a regular file: .*hang\.png/);
    const folderImage = await mcp.ask({ images: ["folder.png"] });
    assert.match(folderImage.error, /image path is not a regular file: .*folder\.png/);
    const fifoOutput = await mcp.ask({ output_path: "pipe.md" });
    assert.match(fifoOutput.error, /output path is not a regular file: pipe\.md/);
    assert.deepEqual(sb.backendCalls(), []);

    for (const [args, message] of [
      [["mock", "hang-prompt.md", "out.md"], /prompt path is not a regular file: hang-prompt\.md/],
      [["mock", "folder-prompt.md", "out.md"], /prompt path is not a regular file: folder-prompt\.md/],
      [["mock", "prompt.md", "out.md", "hang.png"], /image path is not a regular file: .*hang\.png/],
      [["mock", "prompt.md", "pipe.md"], /output path is not a regular file: pipe\.md/],
    ]) {
      const res = runScript(sb, args);
      assert.equal(res.error, undefined, `${args.join(" ")}: ${res.error?.message}`);
      assert.equal(res.status, 1, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, message);
    }
    assert.deepEqual(sb.backendCalls(), []);
    assert.throws(() => writeRunOutput("pipe.md", "x", sb.env), /output path is not a regular file/);
    assert.ok(statSync(join(sb.run, "pipe.md")).isFIFO());
  } finally {
    mcp.close();
    sb.cleanup();
  }
});

test("askProfile confines cwd even without images, before any backend runs", async () => {
  const sb = makeSandbox();
  try {
    mkdirSync(join(sb.project, "sub"));
    writeFileSync(join(sb.project, "file.txt"), "x");
    await assert.rejects(() => askProfile("mock", "hi", { env: sb.env, cwd: sb.outside }), /cwd is outside the allowed/);
    await assert.rejects(() => askProfile("mock", "hi", { env: sb.env, cwd: "/" }), /cwd is outside the allowed/);
    await assert.rejects(() => askProfile("mock", "hi", { env: sb.env, cwd: "../outside" }), /cwd is outside the allowed/);
    await assert.rejects(() => askProfile("mock", "hi", { env: sb.env, cwd: "file.txt" }), /cwd is not a directory/);
    assert.deepEqual(sb.backendCalls(), []);

    assert.equal((await askProfile("where", "hi", { env: sb.env, cwd: "sub" })).text, `CWD:${join(sb.project, "sub")}`);
    assert.equal((await askProfile("where", "hi", { env: sb.env, cwd: sb.run })).text, `CWD:${sb.run}`);
    assert.equal((await askProfile("where", "hi", { env: sb.env })).text, `CWD:${sb.project}`);
  } finally {
    sb.cleanup();
  }
});

test("an output_path that cannot be written as a file is refused before the model runs or the budget moves", async () => {
  const sb = makeSandbox();
  try {
    mkdirSync(join(sb.run, "subdir"));
    writeFileSync(join(sb.run, "existing.md"), "kept\n");
    writeFileSync(join(sb.project, "prompt.md"), "check this");
    const cases = [
      [".", /output path is the run directory itself/],
      ["subdir/..", /output path is the run directory itself/],
      ["~/runs", /output path is the run directory itself/],
      ["subdir", /output path is a directory: subdir/],
      ["existing.md/child.md", /output path has a parent that is not a directory: existing\.md\/child\.md/],
      ["existing.md/deeper/child.md", /output path has a parent that is not a directory/],
    ];
    for (const [target, message] of cases) {
      assert.throws(() => resolveRunOutputPath(target, sb.env), message, target);
    }
    assert.equal(resolveRunOutputPath("subdir/new.md", sb.env), join(sb.run, "subdir", "new.md"));
    assert.equal(resolveRunOutputPath("existing.md", sb.env), join(sb.run, "existing.md"));

    await withProcessEnv(sb.env, async () => {
      const budget = async () => {
        const st = await callTool("coordinator_status", { run_id: "unwritable" });
        return [st.calls_used, st.process_calls_used];
      };
      const before = await budget();
      for (const [target, message] of cases) {
        await assert.rejects(
          () => callTool("ask_model", { profile: "mock", prompt: "review", output_path: target, run_id: "unwritable" }),
          message,
          target,
        );
      }
      assert.deepEqual(await budget(), before);
      assert.deepEqual(sb.backendCalls(), []);
    });

    for (const [target, message] of cases) {
      const res = runScript(sb, ["mock", "prompt.md", target]);
      assert.equal(res.status, 1, `${target}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, message);
    }
    assert.deepEqual(sb.backendCalls(), []);
    assert.equal(readFileSync(join(sb.run, "existing.md"), "utf8"), "kept\n");
  } finally {
    sb.cleanup();
  }
});

test("a leading ~ in QA_COORDINATOR_RUN_DIR, QA_COORDINATOR_PROJECT_DIR and QA_COORDINATOR_CONFIG is the home directory", async () => {
  const sb = makeSandbox();
  try {
    const home = { HOME: sb.home };
    assert.equal(runDirectory({ ...home, QA_COORDINATOR_RUN_DIR: "~/.qa-runs" }), join(sb.home, ".qa-runs"));
    assert.equal(runDirectory({ ...home, QA_COORDINATOR_RUN_DIR: "~" }), sb.home);
    assert.equal(projectDirectory({ ...home, QA_COORDINATOR_PROJECT_DIR: "~/proj" }), join(sb.home, "proj"));
    assert.equal(projectDirectory({ ...home, QA_COORDINATOR_PROJECT_DIR: "~" }), sb.home);

    const config = join(sb.home, "models.json");
    writeFileSync(config, readFileSync(sb.env.QA_COORDINATOR_CONFIG));
    const env = {
      ...sb.env,
      QA_COORDINATOR_RUN_DIR: "~/runs",
      QA_COORDINATOR_PROJECT_DIR: `~/../project`,
      QA_COORDINATOR_CONFIG: "~/models.json",
    };
    assert.equal(loadConfig({ env }).path, config);
    assert.equal(projectDirectory(env), sb.project);

    const mcp = spawnMcpServer(env);
    try {
      const saved = await mcp.ask({ output_path: "tilde-env.md" });
      assert.equal(saved.saved_to, join(sb.run, "tilde-env.md"));
      assert.equal(readFileSync(join(sb.run, "tilde-env.md"), "utf8"), "MOCK_OK:::review\n");
      assert.equal(existsSync(join(sb.project, "~")), false);
    } finally {
      mcp.close();
    }
  } finally {
    sb.cleanup();
  }
});

test("a FIFO named like the project file fails every tool with an error instead of blocking the server", async () => {
  const sb = makeSandbox();
  rmSync(join(sb.project, "qa-coordinator.project.json"));
  mkfifo(join(sb.project, "qa-coordinator.project.json"));
  const mcp = spawnMcpServer(sb.env);
  try {
    for (const name of ["project_doctor", "coordinator_status"]) {
      const res = await mcp.rpc("tools/call", { name, arguments: {} });
      const text = res.result.content[0].text;
      assert.match(text, /qa-coordinator\.project\.json is not a regular file/, `${name}: ${text.slice(0, 300)}`);
    }
    const asked = await mcp.ask({});
    assert.match(asked.error, /qa-coordinator\.project\.json is not a regular file/);
    assert.deepEqual(sb.backendCalls(), []);
  } finally {
    mcp.close();
    sb.cleanup();
  }
});
