// API key store for qa-coordinator (zero external dependencies).
// Keys the user pastes through connect_model live in one JSON file that only the user can read,
// next to models.json. A key set in the environment wins over a stored one. The file is read on
// every lookup, so a key saved while the server runs works on the next call.

import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const POSIX = process.platform !== "win32";
const MAX_STORE_BYTES = 256 * 1024;

export const KEY_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

function home(env) {
  const raw = env?.HOME;
  return typeof raw === "string" && raw.trim() ? raw.trim() : homedir();
}

export function keyStorePath(env = process.env) {
  return resolve(home(env), ".config/qa-coordinator/keys.json");
}

function envKey(env, name) {
  const raw = env?.[name];
  if (raw == null) return "";
  const value = String(raw).trim();
  return !value || /^\$\{.+\}$/.test(value) ? "" : value;
}

// Throws with a reason a user can act on when the value cannot be a key.
export function checkKeyValue(value) {
  if (typeof value !== "string") throw new Error("the key must be text");
  const key = value.trim();
  if (key.length < 8) throw new Error("the key is too short to be an API key");
  if (key.length > 4096) throw new Error("the key is too long to be an API key");
  if (/[\s\u0000-\u001f\u007f]/.test(key)) throw new Error("the key has a space or a line break in it; paste the key alone");
  return key;
}

// Returns { keys, error }. A store that is missing gives no keys and no error. A store that other
// users can read, that is a link, or that is not valid JSON gives no keys and says why: a file
// somebody else could have written is not trusted to name a key.
export function readStoredKeys(env = process.env) {
  const path = keyStorePath(env);
  let info;
  try {
    info = lstatSync(path);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return { keys: {}, error: null };
    return { keys: {}, error: `cannot read ${path}: ${err.code || err.message}` };
  }
  if (!info.isFile()) return { keys: {}, error: `${path} is not a regular file` };
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== info.ino) return { keys: {}, error: `${path} changed while it was read` };
    if (opened.size > MAX_STORE_BYTES) return { keys: {}, error: `${path} is too large to be the key store` };
    if (POSIX) {
      if (typeof process.getuid === "function" && opened.uid !== process.getuid()) {
        return { keys: {}, error: `${path} belongs to another user` };
      }
      if ((opened.mode & 0o077) !== 0) {
        return { keys: {}, error: `${path} can be read by other users; run: chmod 600 "${path}"` };
      }
    }
    const parsed = JSON.parse(readFileSync(fd, "utf8"));
    const source = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.keys : null;
    const keys = {};
    if (source && typeof source === "object" && !Array.isArray(source)) {
      for (const [name, value] of Object.entries(source)) {
        if (KEY_NAME.test(name) && typeof value === "string" && value.trim()) keys[name] = value.trim();
      }
    }
    return { keys, error: null };
  } catch (err) {
    return { keys: {}, error: err instanceof SyntaxError ? `${path} is not valid JSON` : `cannot read ${path}: ${err.code || err.message}` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function writeStore(keys, env) {
  const path = keyStorePath(env);
  const dir = dirname(path);
  // Only the store's own folder is closed to others; a parent that had to be made (~/.config)
  // keeps the usual mode. A folder that is a link, or that others can write to, is not used.
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw new Error(`cannot create ${dir}: ${err.code || err.message}`);
  }
  const folder = lstatSync(dir);
  if (!folder.isDirectory()) throw new Error(`${dir} is a link or a file, not a folder; the key store is not written through it`);
  if (POSIX) {
    if (typeof process.getuid === "function" && folder.uid !== process.getuid()) throw new Error(`${dir} belongs to another user`);
    if ((folder.mode & 0o022) !== 0) throw new Error(`${dir} can be changed by other users; run: chmod 700 "${dir}"`);
  }
  const temp = resolve(dir, `.keys-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify({ keys }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch (err) {
    try { unlinkSync(temp); } catch {}
    throw new Error(`cannot write ${path}: ${err.code || err.message}`);
  }
  return path;
}

function assertName(name) {
  if (typeof name !== "string" || !KEY_NAME.test(name)) {
    throw new Error("a key name is upper-case letters, digits and underscores, such as DEEPSEEK_API_KEY");
  }
}

export function storeKey(name, value, env = process.env) {
  assertName(name);
  const key = checkKeyValue(value);
  const { keys, error } = readStoredKeys(env);
  if (error) throw new Error(error);
  return writeStore({ ...keys, [name]: key }, env);
}

// Returns true when a key of that name was stored and is now gone.
export function removeKey(name, env = process.env) {
  assertName(name);
  const { keys, error } = readStoredKeys(env);
  if (error) throw new Error(error);
  if (!Object.hasOwn(keys, name)) return false;
  const rest = { ...keys };
  delete rest[name];
  writeStore(rest, env);
  return true;
}

export function storedKeyNames(env = process.env) {
  return Object.keys(readStoredKeys(env).keys).sort();
}

// The key for an env-var name: the environment first, then the store. source is "env", "store"
// or null; error carries the reason the store could not be used.
export function resolveKey(env, name) {
  if (!name) return { value: "", source: null, error: null };
  const fromEnv = envKey(env, name);
  if (fromEnv) return { value: fromEnv, source: "env", error: null };
  const { keys, error } = readStoredKeys(env);
  const stored = Object.hasOwn(keys, name) ? keys[name] : "";
  return { value: stored, source: stored ? "store" : null, error };
}
