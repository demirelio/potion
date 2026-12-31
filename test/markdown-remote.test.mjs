import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { state, calls, reset } from "./mocks/herdr.mjs";

const { write, create, pieces, readBytes, Stale, TooBig } = await import("../mods/potion/remote.js");

const tmp = mkdtempSync(join(tmpdir(), "remote-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const ON = "devbox";
const LINUX_ARGUMENT_BYTES = 128 * 1024;

const runHere = (command, args) => new Promise((done, fail) => {
  execFile(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") return fail(error);
    done({ code: error ? error.code : 0, stdout, stderr });
  });
});

let folder, n = 0;
beforeEach(() => {
  reset({ exec: runHere });
  folder = join(tmp, `case-${++n}`);
  mkdirSync(folder);
});

const note = (text, name = "note.md") => {
  const path = join(folder, name);
  if (text !== null) writeFileSync(path, text);
  return path;
};
const read = path => readFileSync(path, "utf8");
const leftovers = () => readdirSync(folder).filter(name => name.includes(".herdr-"));
const ops = () => calls.exec.map(c => c.args[3]);

test("a text and an expected text of one piece each are saved in one call there, when the file still holds the text expected", async () => {
  const path = note("old\n");
  await write(path, ON, "new\n", "old\n");
  assert.equal(read(path), "new\n");
  assert.deepEqual(calls.exec.map(c => [c.command, c.options.on]), [["sh", ON]]);
  assert.deepEqual(ops(), ["once"]);
  assert.deepEqual(leftovers(), []);
});

const ARGUMENT_TEXTS = [
  "﻿# A byte order mark\n",
  "crlf\r\nline ends\r\n",
  "a newline at the end\n",
  "no newline at the end",
  "two newlines at the end\n\n",
  "\n",
  "",
  "emoji 😀, é and 漢字",
  "-n",
  "-- dashes first",
  "100% and %s and %d%%",
  "back\\slash \\n \\c \\\\ \\0101",
  "absent",
  "tab\there",
  "$HOME `date` $(date) 'single' \"double\"",
];

const SHELLS = ["sh", ...(existsSync("/bin/dash") ? ["/bin/dash"] : [])];

for (const shell of SHELLS) {
  for (const sample of ARGUMENT_TEXTS) {
    test(`${shell}: printf %s carries ${JSON.stringify(sample)} byte for byte, as the expected text and as the new one`, async () => {
      state.exec = (command, args, options) => runHere(command === "sh" ? shell : command, args, options);
      const path = note(sample), text = `${sample}|${sample}`;
      await write(path, ON, text, sample);
      assert.deepEqual(readFileSync(path), Buffer.from(text));
      assert.deepEqual(ops(), ["once"]);
    });
  }
}

test("a file that differs from the text expected only by a newline at its end is Stale", async () => {
  const withNewline = note("a\n", "with.md"), without = note("a", "without.md");
  await assert.rejects(write(withNewline, ON, "b", "a"), Stale);
  await assert.rejects(write(without, ON, "b", "a\n"), Stale);
  assert.deepEqual([read(withNewline), read(without)], ["a\n", "a"]);
});

test("a save writes into the file: its mode stays, in one call and in pieces", async () => {
  const path = note("#!/bin/sh\necho old\n", "run.sh");
  chmodSync(path, 0o751);
  await write(path, ON, "#!/bin/sh\necho new\n", "#!/bin/sh\necho old\n");
  await write(path, ON, "x".repeat(40000), "#!/bin/sh\necho new\n");
  assert.deepEqual(ops(), ["once", "look", "part", "done"]);
  assert.equal(statSync(path).mode & 0o777, 0o751);
});

test("a save through a symlink writes the file it points to, and the link stays a link", async () => {
  const target = note("old"), link = join(folder, "link.md");
  symlinkSync(target, link);
  await write(link, ON, "new", "old");
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(read(target), "new");
});

test("an expected text over one piece goes through the look, even with a short new text", async () => {
  const big = "y".repeat(30001), path = note(big);
  await write(path, ON, "short", big);
  assert.equal(read(path), "short");
  assert.deepEqual(ops(), ["look", "done"]);
});

test("a text of exactly one piece over an expected text of exactly one piece is one call", async () => {
  const old = "o".repeat(30000), path = note(old);
  await write(path, ON, "n".repeat(30000), old);
  assert.equal(read(path), "n".repeat(30000));
  assert.deepEqual(ops(), ["once"]);
});

test("line endings and a byte order mark arrive as they were sent", async () => {
  const text = "﻿# Plan\r\n\r\nstep\r\n", path = note("﻿old\r\n");
  await write(path, ON, text, "﻿old\r\n");
  assert.deepEqual([...readFileSync(path)].slice(0, 5), [0xef, 0xbb, 0xbf, 0x23, 0x20]);
  assert.equal(read(path), text);
});

test("a text over 128 KB goes in several pieces, each under the limit of one argument, and arrives whole", async () => {
  const text = "€".repeat(50000) + "end", path = note("old");
  await write(path, ON, text, "old");
  assert.equal(read(path), text);
  assert.deepEqual(ops(), ["look", "part", "done"]);
  const sent = calls.exec.slice(1).map(c => Buffer.byteLength(c.args[6]));
  assert.deepEqual(sent, [90000, 60003]);
  assert.ok(sent.every(bytes => bytes < LINUX_ARGUMENT_BYTES));
  assert.deepEqual(leftovers(), []);
});

test("a character of two UTF-16 units is never cut between two pieces", async () => {
  const text = `${"a".repeat(29999)}😀b`, path = note("old");
  assert.deepEqual(pieces(text).map(p => p.length), [29999, 3]);
  await write(path, ON, text, "old");
  assert.equal(read(path), text);
});

test("an empty text is one empty piece, and empties the file", async () => {
  assert.deepEqual(pieces(""), [""]);
  const path = note("something");
  await write(path, ON, "", "something");
  assert.equal(read(path), "");
});

test("a file that is no longer the text expected is Stale and keeps its text, in one call and through the look", async () => {
  const small = note("theirs", "small.md"), big = note(`${"t".repeat(30001)}`, "big.md");
  await assert.rejects(write(small, ON, "mine", "old"), Stale);
  await assert.rejects(write(big, ON, "mine", "o".repeat(30001)), Stale);
  assert.deepEqual([read(small), read(big)], ["theirs", "t".repeat(30001)]);
  assert.deepEqual(ops(), ["once", "look"]);
  assert.deepEqual(leftovers(), []);
});

test("a file changed there between the look and the last piece is Stale, keeps the change, and leaves no piece file", async () => {
  const path = note("old");
  state.exec = async (command, args, options) => {
    const answer = await runHere(command, args, options);
    if (args[3] === "part") writeFileSync(path, "changed meanwhile");
    return answer;
  };
  await assert.rejects(write(path, ON, "x".repeat(40000), "old"), Stale);
  assert.equal(read(path), "changed meanwhile");
  assert.deepEqual(ops(), ["look", "part", "done"]);
  assert.deepEqual(leftovers(), []);
});

test("expecting no file creates it; a file that is there then is Stale; expecting text where there is none is Stale", async () => {
  const fresh = note(null, "fresh.md");
  await write(fresh, ON, "first", null);
  assert.equal(read(fresh), "first");
  await assert.rejects(write(fresh, ON, "again", null), Stale);
  assert.equal(read(fresh), "first");
  await assert.rejects(write(note(null, "gone.md"), ON, "text", "it had this"), Stale);
  assert.equal(existsSync(join(folder, "gone.md")), false);
});

test("a folder that is not there is an error, not Stale, with what the shell said", async () => {
  const path = join(folder, "missing", "note.md");
  const error = await write(path, ON, "text", null).then(() => null, e => e);
  assert.ok(error instanceof Error && !(error instanceof Stale));
  assert.match(error.message, /No such file or directory/);
});

test("a save cut off between two pieces (the machine went away) rejects as exec did and drops the piece file there", async () => {
  const path = note("old"), drops = [];
  state.exec = (command, args, options) => {
    if (args[3] === "done") return Promise.reject(new Error("devbox is unreachable"));
    const answer = runHere(command, args, options);
    if (args[3] === "drop") drops.push(answer);
    return answer;
  };
  await assert.rejects(write(path, ON, "y".repeat(40000), "old"), /devbox is unreachable/);
  await Promise.all(drops);
  assert.deepEqual(ops(), ["look", "part", "done", "drop"]);
  assert.equal(read(path), "old");
  assert.deepEqual(leftovers(), []);
});

const MIB = 1024 * 1024, READ_LIMIT = 25 * MIB, EXEC_OUTPUT = 8 * MIB, PIECE_READ = 5 * MIB;
const everyByte = length => Buffer.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 255);
const bytesNote = (contents, name = "a picture's.png") => note(contents, name);

for (const shell of SHELLS) {
  test(`${shell}: readBytes gives a file's bytes as they are, in one call`, async () => {
    state.exec = (command, args, options) => runHere(command === "sh" ? shell : command, args, options);
    for (const length of [0, 1, 2, 3, 70000]) {
      const contents = everyByte(length), before = calls.exec.length;
      assert.ok(contents.equals(await readBytes(bytesNote(contents), ON, READ_LIMIT)), `${length} bytes`);
      assert.deepEqual(calls.exec.slice(before).map(c => [c.command, c.options.on]), [["sh", ON]]);
    }
  });
}

test("readBytes reads a big file in pieces whose base64, with a line end every 76 characters, fits one exec answer", async () => {
  for (const [length, reads] of [[PIECE_READ, 1], [PIECE_READ + 1, 2], [2 * PIECE_READ + 12345, 3]]) {
    const contents = everyByte(length), before = calls.exec.length;
    assert.ok(contents.equals(await readBytes(bytesNote(contents), ON, READ_LIMIT)), `${length} bytes`);
    assert.equal(calls.exec.length - before, reads, `${length} bytes`);
  }
  const wrapped = Math.ceil(PIECE_READ / 3) * 4 * (77 / 76);
  assert.ok(wrapped + 100 < EXEC_OUTPUT);
});

test("readBytes of a file over the limit is TooBig and sends none of it; one of exactly the limit is read", async () => {
  const path = bytesNote(everyByte(1001)), answers = [];
  state.exec = async (...call) => { const r = await runHere(...call); answers.push(r.stdout); return r; };
  await assert.rejects(readBytes(path, ON, 1000), TooBig);
  assert.deepEqual(answers, [""]);
  assert.equal((await readBytes(path, ON, 1001)).length, 1001);
});

test("readBytes of a missing file has the code readFile gives; a folder and a locked file say what they are", async () => {
  await assert.rejects(readBytes(join(folder, "gone.png"), ON, READ_LIMIT), { code: "ENOENT" });
  await assert.rejects(readBytes(folder, ON, READ_LIMIT), { message: "Not a file" });
  const locked = bytesNote("x", "locked.png");
  chmodSync(locked, 0);
  await assert.rejects(readBytes(locked, ON, READ_LIMIT), { message: "Permission denied" });
});

test("readBytes never joins pieces of two versions of a file", async () => {
  const path = bytesNote(everyByte(PIECE_READ + 10));
  state.exec = async (...call) => {
    const r = await runHere(...call);
    writeFileSync(path, Buffer.alloc(PIECE_READ + 10, 7));
    return r;
  };
  await assert.rejects(readBytes(path, ON, READ_LIMIT), /changed while it was being read/);
});

test("create makes the missing folders there, then an empty file", async () => {
  const path = join(folder, "ideas", "2026", "plan.md");
  await create(path, ON);
  assert.equal(read(path), "");
  assert.deepEqual(calls.exec.map(c => [c.command === "sh" ? c.args[3] : c.command, c.options.on]), [["mkdir", ON], ["once", ON]]);
  assert.deepEqual(calls.exec[0].args, ["-p", join(folder, "ideas", "2026")]);
});

test("create of a name that is there by then is Stale and keeps that file's text", async () => {
  const path = note("# keep me");
  await assert.rejects(create(path, ON), Stale);
  assert.equal(read(path), "# keep me");
});

test("create where the folder can't be made is an error, and writes nothing", async () => {
  writeFileSync(join(folder, "plain"), "a file, not a folder");
  const error = await create(join(folder, "plain", "note.md"), ON).then(() => null, e => e);
  assert.ok(error instanceof Error && !(error instanceof Stale));
  assert.deepEqual(calls.exec.map(c => c.command), ["mkdir"]);
});
