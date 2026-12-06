import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { state, calls, reset } from "./mocks/herdr.mjs";
import { space, pane } from "./helpers.mjs";

const { handleLink, linkedFile } = await import("../mods/potion/link.js");

const HOME = "/home/dev", APP = `${HOME}/app`;
const fileLink = (raw, path = null, line) => ({ kind: "file", raw, path, ...(line ? { line } : {}) });
const urlLink = url => ({ kind: "url", raw: url, url });
const from = (machine = null, more = {}) => ({ terminal: "t-p1", machine, cwd: machine ? APP : "/home/user/app", pane: "p1", tab: "s1-tab", space: "s1", ...more });
const split = (file, machine = null, anchor = "p1", line) => ["pane.split", { direction: "right", pane: anchor, mod: "potion", props: { file, machine, ...(line ? { line } : {}) } }];

beforeEach(() => {
  reset();
  state.spaces = [space("s1", "app")];
  state.panes = [pane("p1", "s1-tab", "/home/user/app"), pane("p2", "s1-tab", "/home/user/app", { focused: true })];
  state.exec = async (command, args) => {
    if (args?.[1]?.includes("hc connect")) throw new Error("no core");
    if (args?.[1]?.includes("$HOME")) return { code: 0, stdout: HOME, stderr: "" };
    throw new Error(`unexpected ${command} ${args}`);
  };
});

test("a Cmd+click on a Markdown path in a terminal here opens the file beside the clicked pane, at the line Herdr read", async () => {
  assert.equal(await handleLink({ link: fileLink("notes/plan.md:12", "/home/user/app/notes/plan.md", 12), source: from() }), "handled");
  assert.equal(await handleLink({ link: fileLink("notes/a.md", "/home/user/app/notes/a.md"), source: from() }), "handled");
  assert.deepEqual(calls.run, [split("/home/user/app/notes/plan.md", null, "p1", 12), split("/home/user/app/notes/a.md")]);
});

test("a Markdown file a Potion pane of the clicked tab already shows gets that pane focused and asked for the line", async () => {
  state.panes.push(pane("m1", "s1-tab", null, { mod: "potion", terminal: null }));
  state.shared["potion.panes"] = { m1: ":/home/user/app/docs/notes.md" };
  await handleLink({ link: fileLink("docs/notes.md:80", "/home/user/app/docs/notes.md", 80), source: from() });
  assert.deepEqual(calls.run, [["pane.focus", { pane: "m1" }]]);
  assert.deepEqual(state.shared["potion.goto"], { pane: "m1", line: 80, n: 1 });
});

test("the clicked pane is found by its terminal when Herdr names the pane differently", async () => {
  await handleLink({ link: fileLink("a.md", "/home/user/app/a.md"), source: from(null, { pane: "elsewhere", terminal: "t-p2" }) });
  assert.deepEqual(calls.run, [split("/home/user/app/a.md", null, "p2")]);
});

test("other files, and Markdown paths Herdr could not find here, pass to the next handler", async () => {
  for (const link of [fileLink("src/main.rs:3", "/home/user/app/src/main.rs"), fileLink("gone.md", null), urlLink("https://example.com/a.md"), urlLink("vscode://file/home/user/app/a.ts:3")]) {
    assert.equal(await handleLink({ link, source: from() }), "pass", link.raw);
  }
  assert.deepEqual(calls.run, []);
});

test("on another machine, a path is read from the terminal's folder or the machine's home, and its line or anchor gives the line", async () => {
  const cases = [
    ["docs/plan.md:12", `${APP}/docs/plan.md`, 12],
    ["../notes/a.md:3:7", `${HOME}/notes/a.md`, 3],
    ["~/notes/b.md#L5-L9", `${HOME}/notes/b.md`, 5],
    ["/srv/c.markdown:5-12", "/srv/c.markdown", 5],
    ["file:///srv/two%20words.md", "/srv/two words.md"],
  ];
  for (const [raw, file, line] of cases) {
    calls.run.length = 0;
    assert.equal(await handleLink({ link: fileLink(raw), source: from("devbox") }), "handled", raw);
    assert.deepEqual(calls.run, [split(file, "devbox", "p1", line)], raw);
  }
  const home = calls.exec.find(c => c.args[1].includes("$HOME"));
  assert.equal(home.options.on, "devbox", "the home folder is the machine's");
});

test("an editor's file link to a Markdown file (Codex's citations) opens in Potion at its line, here and on another machine", async () => {
  await handleLink({ link: urlLink("vscode://file/home/user/app/read%20me.md:3:1"), source: from() });
  await handleLink({ link: urlLink("cursor://file/srv/notes.md"), source: from("devbox") });
  assert.deepEqual(calls.run, [split("/home/user/app/read me.md", null, "p1", 3), split("/srv/notes.md", "devbox")]);
});

test("a link's text becomes a path: file:// and its host dropped, percent-decoded, its :line or :line:col read off", () => {
  assert.deepEqual(linkedFile("file://calcifer/home/emre/a%20b/plan.md"), { path: "/home/emre/a b/plan.md" });
  assert.deepEqual(linkedFile("file:///srv/app"), { path: "/srv/app" });
  assert.deepEqual(linkedFile("src/main.rs:42"), { path: "src/main.rs", line: 42 });
  assert.deepEqual(linkedFile("src/main.rs:42:7"), { path: "src/main.rs", line: 42, column: 7 });
  assert.deepEqual(linkedFile("docs/100%.md"), { path: "docs/100%.md" }, "a plain path is not percent-decoded");
  assert.deepEqual(linkedFile("file:///x/100%.md"), { path: "/x/100%.md" }, "a broken escape stays as it is");
});

test("every line suffix Herdr reads on a path here is read on another machine's: a range or an anchor gives its first line", () => {
  assert.deepEqual(linkedFile("docs/a.md:12"), { path: "docs/a.md", line: 12 });
  assert.deepEqual(linkedFile("src/app.ts:7:3"), { path: "src/app.ts", line: 7, column: 3 });
  assert.deepEqual(linkedFile("src/app.ts:5-12"), { path: "src/app.ts", line: 5 });
  assert.deepEqual(linkedFile("notes.md#L5"), { path: "notes.md", line: 5 });
  assert.deepEqual(linkedFile("notes.md#L5-L12"), { path: "notes.md", line: 5 });
  assert.deepEqual(linkedFile("notes.md#L5-12"), { path: "notes.md", line: 5 });
  assert.deepEqual(linkedFile("~/x/a:b.rs:3"), { path: "~/x/a:b.rs", line: 3 }, "only the last suffix counts");
  assert.deepEqual(linkedFile("src/app.ts:0:3"), { path: "src/app.ts" }, "line 0 is no line, and a column needs a line");
});

test("an editor's file URI becomes its path the same way, whichever editor it names, and keeps its line", () => {
  assert.deepEqual(linkedFile("vscode://file/Users/emre/a%20b/plan.md:12:3"), { path: "/Users/emre/a b/plan.md", line: 12, column: 3 });
  for (const scheme of ["vscode-insiders", "vscodium", "cursor", "windsurf", "VSCode"]) assert.deepEqual(linkedFile(`${scheme}://file/srv/app/x.md:4`), { path: "/srv/app/x.md", line: 4 }, scheme);
  assert.deepEqual(linkedFile("vscode://settings/x.md"), { path: "vscode://settings/x.md" }, "only file URIs");
});

test("a period ending the sentence comes off a path before its line suffix is read", () => {
  assert.deepEqual(linkedFile("scripts/check.sh."), { path: "scripts/check.sh" });
  assert.deepEqual(linkedFile("src/app.ts:12."), { path: "src/app.ts", line: 12 });
  assert.deepEqual(linkedFile("src/app.ts:7:3."), { path: "src/app.ts", line: 7, column: 3 });
  assert.deepEqual(linkedFile("src/app.ts:5-12."), { path: "src/app.ts", line: 5 });
  assert.deepEqual(linkedFile("notes.md#L5."), { path: "notes.md", line: 5 });
  assert.deepEqual(linkedFile("scripts/check.sh.."), { path: "scripts/check.sh." }, "only one period, as Herdr takes off");
});

test("a . or .. folder at the end of a path keeps its period", () => {
  assert.deepEqual(linkedFile("."), { path: "." });
  assert.deepEqual(linkedFile(".."), { path: ".." });
  assert.deepEqual(linkedFile("src/."), { path: "src/." });
  assert.deepEqual(linkedFile("../.."), { path: "../.." });
  assert.deepEqual(linkedFile("src/..."), { path: "src/.." }, "the period after a .. folder ends the sentence");
});

test("a file URI keeps a period at its end: Herdr never ends a URI it finds in the text with one", () => {
  assert.deepEqual(linkedFile("file:///srv/app/notes.md."), { path: "/srv/app/notes.md." });
  assert.deepEqual(linkedFile("vscode://file/srv/app/x.md."), { path: "/srv/app/x.md." });
});

test("with no pane to open beside, the file opens in a tab of its own in the clicked terminal's space", async () => {
  state.panes = [];
  await handleLink({ link: fileLink("a.md", "/home/user/app/a.md"), source: from(null, { space: "s9" }) });
  assert.deepEqual(calls.run, [["tab.new", { name: "a.md", space: "s9", mod: "potion", props: { file: "/home/user/app/a.md", machine: null } }]]);
});

test("when the path on another machine can't be worked out, a toast says why and nothing else opens it", async () => {
  assert.equal(await handleLink({ link: fileLink("docs/plan.md"), source: from("devbox", { cwd: null }) }), "handled");
  state.exec = async () => ({ code: 1, stdout: "", stderr: "" });
  assert.equal(await handleLink({ link: fileLink("~/b.md"), source: from("devbox") }), "handled");
  assert.deepEqual(calls.run, []);
  assert.deepEqual(calls.notify.map(n => [n.title, n.body, n.level]), [
    ["Couldn't open plan.md", "the terminal's folder on devbox isn't known", "error"],
    ["Couldn't open b.md", "devbox's home folder isn't known", "error"],
  ]);
});

test("mod.json hands Potion clicks on every Markdown extension it opens, with or without a line, and on editor links to them", () => {
  const { link_handlers: rules } = JSON.parse(readFileSync(new URL("../mods/potion/mod.json", import.meta.url), "utf8"));
  const matches = (kind, text) => rules.some(r => r.kind === kind && new RegExp(r.pattern.replace(/^\(\?i\)/, ""), "i").test(text));
  for (const ext of ["md", "markdown", "mdown", "mkd", "mkdn", "mdx", "MD"]) {
    for (const suffix of ["", ":12", ":12:3", ":5-12", "#L5", "#L5-L12", "#L5-12"]) {
      assert.ok(matches("file", `docs/a.${ext}${suffix}`), `a.${ext}${suffix}`);
    }
    assert.ok(matches("url", `vscode://file/home/a.${ext}:3`), ext);
  }
  for (const path of ["a.ts", "a.md.bak", "a.mdz", "md"]) assert.ok(!matches("file", path), path);
  assert.ok(!matches("url", "https://example.com/a.md") && !matches("url", "vscode://file/a.ts:3"));
});
