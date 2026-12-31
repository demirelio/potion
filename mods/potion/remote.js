// Derived from Herdr Power Tools, Copyright 2026 Stefano Ginella, under the Apache License 2.0 (see
// THIRD_PARTY_NOTICES.md): packages/file-editor/mods/file-editor/remote.js at 78672204bd33, changed to add create(),
// readBytes() and a one-call save (`once`) for a text and an expected text of one piece each.
//
// Herdr's writeTextFile writes on this computer only, so the text goes to the other machine as arguments of a shell
// script, run with `sh` through `exec(..., { on })`. Nothing is installed there: the script travels with every call.
// POSIX sh can't hold the file between the check and the write: a change landing in that instant is lost.
import { exec } from "herdr";
import { Buffer } from "buffer";
import { dirname } from "./lib.js";

const STALE_EXIT = 17;
const SCRIPT = [
  "op=$1 file=$2 beside=$3 text=$4",
  'case "$op" in',
  "look)",
  '  if [ -e "$file" ] || [ -L "$file" ]; then cksum < "$file" && cat "$file"; else echo absent; fi ;;',
  "once)",
  "  expected=$5 presence=$6",
  '  printf %s "$text" > "$beside" || { rm -f "$beside"; exit 1; }',
  '  if [ "$presence" = absent ]; then',
  `    if [ -e "$file" ] || [ -L "$file" ]; then rm -f "$beside"; exit ${STALE_EXIT}; fi`,
  `  elif [ ! -f "$file" ] || [ "$(printf %s "$expected" | cksum)" != "$(cksum < "$file")" ]; then rm -f "$beside"; exit ${STALE_EXIT}`,
  "  fi",
  '  cat "$beside" > "$file"; code=$?',
  '  rm -f "$beside"',
  "  exit $code ;;",
  "part|done)",
  "  sum=$5 first=$6",
  '  if [ "$first" = 1 ]; then : > "$beside" || exit 1; fi',
  '  printf %s "$text" >> "$beside" || { rm -f "$beside"; exit 1; }',
  '  [ "$op" = part ] && exit 0',
  '  if [ "$sum" = absent ]; then',
  `    if [ -e "$file" ] || [ -L "$file" ]; then rm -f "$beside"; exit ${STALE_EXIT}; fi`,
  `  elif [ ! -f "$file" ] || [ "$(cksum < "$file")" != "$sum" ]; then rm -f "$beside"; exit ${STALE_EXIT}`,
  "  fi",
  '  cat "$beside" > "$file"; code=$?',
  '  rm -f "$beside"',
  "  exit $code ;;",
  "drop)",
  '  rm -f "$beside" ;;',
  "esac",
].join("\n");

// UTF-16 units a piece: at most three bytes each, so under the limit of one argument (128 KB on Linux).
const PIECE = 30000;
const TIMEOUT = 60000;

const run = (on, ...args) => exec("sh", ["-c", SCRIPT, "sh", ...args], { on, timeout: TIMEOUT });

export function pieces(text) {
  const out = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + PIECE);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(at, end));
    at = end;
  }
  return out.length ? out : [""];
}

export class Stale extends Error {
  constructor() { super("The file changed on the other machine while it was being saved"); }
}

// Writes `text` to `path` on the machine `on`, if the file there is still `expected` (its text; null: there must be no
// file). Throws Stale when it is not, an Error when it can't.
export async function write(path, on, text, expected) {
  const fitsOnce = text.length <= PIECE && (expected === null || expected.length <= PIECE);
  return fitsOnce ? writeOnce(path, on, text, expected) : writeInPieces(path, on, text, expected);
}

function besideOf(path) {
  const slash = path.lastIndexOf("/");
  return `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}.herdr-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

async function writeOnce(path, on, text, expected) {
  const beside = besideOf(path);
  let r;
  try { r = await run(on, "once", path, beside, text, expected ?? "", expected === null ? "absent" : "present"); }
  catch (e) { run(on, "drop", path, beside).catch(() => {}); throw e; }
  if (r.code === STALE_EXIT) throw new Stale();
  if (r.code !== 0) throw new Error(r.stderr.trim() || "The file can't be written");
}

async function writeInPieces(path, on, text, expected) {
  const seen = await run(on, "look", path);
  if (seen.code !== 0) throw new Error(seen.stderr.trim() || "The file can't be read");
  const br = seen.stdout.indexOf("\n");
  const sum = (br < 0 ? seen.stdout : seen.stdout.slice(0, br)).trim();
  if (sum === "absent" ? expected !== null : expected === null || seen.stdout.slice(br + 1) !== expected) throw new Stale();
  const beside = besideOf(path);
  const parts = pieces(text);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    let r;
    try { r = await run(on, last ? "done" : "part", path, beside, parts[i], sum, i === 0 ? "1" : "0"); }
    catch (e) { run(on, "drop", path, beside).catch(() => {}); throw e; }
    if (r.code === STALE_EXIT) throw new Stale();
    if (r.code !== 0) {
      if (!last) run(on, "drop", path, beside).catch(() => {});
      throw new Error(r.stderr.trim() || "The file can't be written");
    }
  }
}

// Makes an empty file at `path` on the machine `on`, and the folders it needs. Throws Stale when a file is there.
export async function create(path, on) {
  const made = await exec("mkdir", ["-p", dirname(path)], { on, timeout: TIMEOUT });
  if (made.code !== 0) throw new Error(made.stderr.trim() || "The folder can't be made");
  await write(path, on, "", null);
}

const MISSING_EXIT = 44, TOO_BIG_EXIT = 45;
const BLOCK = 1024 * 1024;
// Herdr's exec answers at most 8 MiB of text, so bytes come as base64, a third longer, and its line ends.
const BLOCKS_A_READ = 5;
const READ_SCRIPT = [
  "file=$1 skip=$2 limit=$3",
  `[ -e "$file" ] || exit ${MISSING_EXIT}`,
  '[ -f "$file" ] || { echo "Not a file" >&2; exit 1; }',
  '[ -r "$file" ] || { echo "Permission denied" >&2; exit 1; }',
  'size=$(wc -c < "$file") || exit 1',
  `[ $size -le "$limit" ] || exit ${TOO_BIG_EXIT}`,
  'cksum < "$file" || exit 1',
  `dd bs=${BLOCK} skip="$skip" count=${BLOCKS_A_READ} < "$file" 2>/dev/null | base64`,
].join("\n");

export class TooBig extends Error {
  constructor() { super("The file is too big"); }
}

// The bytes of the file at `path` on the machine `on`. Throws TooBig when they are more than `limit`, an Error with the
// code ENOENT when there is no file, as readFile does, and an Error when it can't be read.
export async function readBytes(path, on, limit) {
  const parts = [];
  let sum = null, size = 0, got = 0;
  do {
    const r = await exec("sh", ["-c", READ_SCRIPT, "sh", path, String(parts.length * BLOCKS_A_READ), String(limit)], { on, timeout: TIMEOUT });
    if (r.code === MISSING_EXIT) throw Object.assign(new Error("No such file"), { code: "ENOENT" });
    if (r.code === TOO_BIG_EXIT) throw new TooBig();
    if (r.code !== 0) throw new Error(r.stderr.trim() || "The file can't be read");
    const br = r.stdout.indexOf("\n"), now = r.stdout.slice(0, br), part = Buffer.from(r.stdout.slice(br + 1), "base64");
    sum ??= now;
    size = Number(sum.split(" ")[1]);
    got += part.length;
    parts.push(part);
    if (now !== sum || got !== Math.min(size, parts.length * BLOCKS_A_READ * BLOCK)) throw new Error("It changed while it was being read");
  } while (got < size);
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}
