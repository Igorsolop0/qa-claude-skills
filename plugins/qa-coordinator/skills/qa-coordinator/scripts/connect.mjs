#!/usr/bin/env node
// Connect a model by API key from a terminal. The key is never printed.
// Usage:
//   node connect.mjs [provider]                 open the key page in the browser and wait
//   node connect.mjs <provider> --stdin         read the key from stdin: pbpaste | node connect.mjs deepseek --stdin
//   node connect.mjs --list                     providers that take a key, and where each key comes from
//   node connect.mjs --forget <provider>        remove a stored key
// A provider that is not built in: --name mistral --base-url https://api.mistral.ai/v1 --model <id>
//   [--family <vendor>] [--gateway]
// Other flags: --no-open (print the address only), --wait <seconds>.
import { connectModel, connectTargets, forgetKey, openBrowser, saveKey, startKeyPage } from "../../../mcp/connect.mjs";

const fail = (message, code = 1) => { console.error(`connect: ${message}`); process.exit(code); };

const argv = process.argv.slice(2);
const flags = {};
const positional = [];
const VALUE_FLAGS = new Set(["name", "base-url", "model", "family", "wait", "forget"]);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith("--")) { positional.push(arg); continue; }
  const name = arg.slice(2);
  if (VALUE_FLAGS.has(name)) {
    if (argv[i + 1] === undefined) fail(`--${name} needs a value`, 2);
    flags[name] = argv[i += 1];
  } else if (["stdin", "list", "gateway", "no-open", "help"].includes(name)) {
    flags[name] = true;
  } else {
    fail(`unknown flag ${arg}`, 2);
  }
}

if (flags.help) {
  console.log("usage: connect.mjs [provider] [--stdin] | --list | --forget <provider> | --name <n> --base-url <url> --model <id> [--family <vendor>] [--gateway] [--no-open] [--wait <seconds>]");
  process.exit(0);
}

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
};

try {
  if (flags.list) {
    for (const target of connectTargets()) {
      console.log(`${target.provider.padEnd(12)} ${String(target.family || target.operator || "?").padEnd(11)} ${target.key_env.padEnd(22)} key: ${target.key_source || "none"}`);
    }
  } else if (flags.forget) {
    console.log(JSON.stringify(forgetKey(flags.forget)));
  } else {
    const provider = positional[0] || "";
    const custom = flags.name || flags["base-url"]
      ? { name: flags.name || provider, base_url: flags["base-url"], model: flags.model, family: flags.family, gateway: Boolean(flags.gateway) }
      : null;
    if (flags.stdin) {
      if (!provider && !custom) fail("--stdin needs a provider", 2);
      if (process.stdin.isTTY) fail("--stdin reads the key from a pipe, for example: pbpaste | node connect.mjs deepseek --stdin", 2);
      const saved = await saveKey(custom ? { custom, key: await readStdin() } : { provider, key: await readStdin() });
      console.log(JSON.stringify(saved, null, 2));
    } else {
      const args = { provider, wait_seconds: flags.wait ? Number(flags.wait) : undefined, ...(custom || {}) };
      const out = await connectModel(args, {
        keepAlive: true,
        openBrowser: async (url, env) => {
          console.error(`Paste the key on this page (it works once and expires): ${url}`);
          return flags["no-open"] ? true : (await openBrowser(url, env)) || true;
        },
      });
      console.log(JSON.stringify(out, null, 2));
      if (out.status !== "connected") process.exit(3);
    }
  }
} catch (err) {
  fail(err.message);
}
