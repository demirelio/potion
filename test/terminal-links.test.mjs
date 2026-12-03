import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { state, calls, reset } from "./mocks/herdr.mjs";
import { space, pane } from "./helpers.mjs";

const { handleLink } = await import("../mods/potion/link.js");

const HOME = "/home/dev", APP = `${HOME}/app`;
const fileLink = (raw, path = null) => ({ kind: "file", raw, path });
const urlLink = url => ({ kind: "url", raw: url, url });
const from = (machine = null, more = {}) => ({ terminal: "t-p1", machine, cwd: machine ? APP : "/home/user/app", pane: "p1", tab: "s1-tab", space: "s1", ...more });
const split = (file, machine = null, anchor = "p1") => ["pane.split", { direction: "right", pane: anchor, mod: "potion", props: { file, machine } }];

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

test("a Cmd+click on a Markdown path in a terminal here opens the file beside the clicked pane", async () => {
  assert.equal(await handleLink({ link: fileLink("notes/plan.md:12", "/home/user/app/notes/plan.md"), source: from() }), "handled");
  assert.deepEqual(calls.run, [split("/home/user/app/notes/plan.md")]);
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

test("on another machine, a path is read from the terminal's folder or the machine's home, without its line or anchor", async () => {
  const cases = [
    ["docs/plan.md:12", `${APP}/docs/plan.md`],
    ["../notes/a.md:3:7", `${HOME}/notes/a.md`],
    ["~/notes/b.md#L5-L9", `${HOME}/notes/b.md`],
    ["/srv/c.markdown:5-12", "/srv/c.markdown"],
    ["file:///srv/two%20words.md", "/srv/two words.md"],
  ];
  for (const [raw, file] of cases) {
    calls.run.length = 0;
    assert.equal(await handleLink({ link: fileLink(raw), source: from("devbox") }), "handled", raw);
    assert.deepEqual(calls.run, [split(file, "devbox")], raw);
  }
  const home = calls.exec.find(c => c.args[1].includes("$HOME"));
  assert.equal(home.options.on, "devbox", "the home folder is the machine's");
});

test("an editor's file link to a Markdown file (Codex's citations) opens in Potion, here and on another machine", async () => {
  await handleLink({ link: urlLink("vscode://file/home/user/app/read%20me.md:3:1"), source: from() });
  await handleLink({ link: urlLink("cursor://file/srv/notes.md"), source: from("devbox") });
  assert.deepEqual(calls.run, [split("/home/user/app/read me.md"), split("/srv/notes.md", "devbox")]);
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
