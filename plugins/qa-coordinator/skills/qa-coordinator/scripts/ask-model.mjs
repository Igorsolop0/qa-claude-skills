#!/usr/bin/env node
// Standalone CLI wrapper around mcp/providers.mjs (supports any configured profile).
// Usage:
//   node ask-model.mjs <profile> <prompt.md> <out.md> [image.png|jpg|webp ...]
//   node ask-model.mjs --check            show which profiles/backends are ready (never prints keys)
// prompt.md and images resolve from the current directory and must be inside the project root or
// the run directory, and must not be hard links. out.md must be inside the run directory; a relative
// out.md is relative to it. A CLI reviewer runs in the project root.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  askProfile,
  confinePath,
  loadConfig,
  projectDirectory,
  readConfinedFile,
  resolveRunOutputPath,
  runDirectory,
  status,
  writeRunOutput,
} from "../../../mcp/providers.mjs";

export { askProfile as ask, loadConfig, status };

const fail = (msg, code = 1) => { console.error(`ask-model: ${msg}`); process.exit(code); };

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const [profile, promptPath, outPath, ...images] = process.argv.slice(2);
  if (profile === "--check") {
    console.log(JSON.stringify(await status(), null, 2));
    process.exit(0);
  }
  if (!profile || !promptPath || !outPath) {
    fail("usage: ask-model.mjs <profile> <prompt.md> <out.md> [images...] | --check", 2);
  }
  try {
    const env = process.env;
    const roots = [projectDirectory(env), runDirectory(env)];
    const base = process.cwd();
    const prompt = readConfinedFile(promptPath, roots, { base, env, label: "prompt path" }).data.toString("utf8");
    const imagePaths = images.map((p) => confinePath(p, roots, { base, env, label: "image path" }));
    const out = resolveRunOutputPath(outPath, env);
    const started = Date.now();
    const r = await askProfile(profile, prompt, { images: imagePaths });
    const saved = writeRunOutput(out, r.text, env);
    console.log(`ok ${saved} | ${r.profile} (${r.backend}/${r.transport}) ${r.model} | in ${r.usage.input ?? "?"} out ${r.usage.output ?? "?"} | ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (e) {
    fail(e.message);
  }
}
