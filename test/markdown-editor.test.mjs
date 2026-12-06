import test, { after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { state, calls, reset } from "./mocks/herdr.mjs";
import { files, log, hold } from "./mocks/fs.mjs";
import { all, find, textOf, fire } from "./mocks/element.mjs";
import { makeCx, fire_timers, space, must } from "./helpers.mjs";
import { png } from "./pictures.mjs";

const { Editor } = await import("../mods/potion/editor.js");
const { default: Markdown } = await import("../mods/potion/main.js");
const { stats, fileKey, diagramKey, mermaidConfig, sharpName, picturesOf } = await import("../mods/potion/lib.js");
const { parseInline } = await import("../mods/potion/inline.js");
const { owners, STYLES, INDENT, MARKER_W, QUOTE_BAR, QUOTE_PAD, BOX, spaceBefore } = await import("../mods/potion/page.js");
const { theme } = await import("./mocks/herdr.mjs");
const { echoTokenSets, liveFields, TextareaState } = await import("./mocks/gpui-base.mjs");
const { parse, diff } = await import("../mods/potion/blocks.js");
const { bigDocument } = await import("./markdown-corpus.mjs");
const { TEXT, RAW, SOURCE, NOTE, LANG, INSTALLED, REBOUND, KEYS_SETTLE_MS } = await import("../mods/potion/keys.js");
const { PICTURE, pictureLayout, BAR, BAR_MENU, NOTE_BOX, LINK_BOX, NOTES, CARD, CARDS, cardLook, columnLeft, marginLayout, CODE_HEAD, CHIP, chipW, LANG_MENU, languageMenuH, REVEAL, GRID, columnWidths, dashWidth, dashesFor, dashesAtLeast, draggedWidth, lineX, COLUMN, MARGIN, RESIZE, BLOCK_BUTTON, FRAME, tableRowTop } = await import("../mods/potion/geometry.js");
const { highlightColor, deepHighlightColor, textColor, TEXT_COLORS } = await import("../mods/potion/colors.js");
const { POINT } = await import("../mods/potion/comments.js");
const { tableOf } = await import("../mods/potion/tables.js");
const { clipOf } = await import("../mods/potion/tokens.js");

const FILE = "/n/docs/note.md";
const DOC = "# Title\n\nHello **world**.\n\n```mermaid\ngraph TD\nA-->B\n```\n\nBye\n";
// The blocks of DOC: the heading, the paragraph, the diagram (block 2), the last paragraph.
const MERMAID = "/home/user/.local/share/potion/mermaid";
const SANS = ".SystemUIFont";
const NONCHAR = String.fromCharCode(0xffff), BOM = String.fromCharCode(0xfeff);

// Herdr draws the Column and Block views itself; the mock draws them when they are looked into.
const keyAt = (m, i) => m.view.doc.blocks[i].key;
const blockAt = (m, i, t = m.tree()) => must(t, `md-block-${keyAt(m, i)}`);
const viewAt = (m, i, t) => all(blockAt(m, i, t), n => n.kind === "textview")[0];
// What block i shows as text: the value of the field that draws it, else the markdown of its TextView.
const shownAt = (m, i, t) => all(blockAt(m, i, t), n => n.kind === "textarea")[0]?.state.value() ?? viewAt(m, i, t)?.markdown;
const viewportOf = (m, width = 900, height = 600) => fire(must(m.tree(), "md-viewport"), "on_size_change", { width, height }, m.cx);
// Blocks report their heights from their own views; the size task takes them in on its next turn.
async function heights(m, list) {
  const t = m.tree();
  for (const [i, h] of Object.entries(list)) fire(blockAt(m, Number(i), t), "on_size_change", { width: 716, height: h }, m.cx);
  await flush();
}
const press = (point, more = {}) => ({ button: "left", click_count: 1, position: point, local_position: point, modifiers: { shift: false, control: false, alt: false, platform: false }, ...more });
const act = (m, name) => fire(must(m.tree(), "md-root"), `on_action:${name}`, { action: name }, m.cx);
const escape = m => act(m, "mdb-escape");
async function clickAt(m, point) {
  const vp = must(m.tree(), "md-viewport");
  fire(vp, "on_mouse_down:left", press(point), m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(point), m.cx);
  await flush();
}

beforeEach(() => reset());

// The nextCommand and watchFolder loops never end, so a cx must not wait for every task: settle is a few trips
// through the event loop, which is long enough for anything the mocks answer at once.
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(done => setImmediate(done)); };

// What Herdr does, as seen in the running app: a copy starts while focused() still names the tab before its own and
// panes() does not list its pane yet; it is drawn only while its tab is the shown one, then focused().tab is its own.
const PANES = "potion.panes";
const tabOf = (id, name) => ({ id, name, active: false, zoomed: false, status: null });
const farFocus = (tab, pane = null) => { state.focused = { space: "s1", tab, pane, terminal: null, shown: null, agent: null, cwd: null }; };
const shellPane = { pane: "p1", terminal: "t-p1", tab: "tb1", cwd: "/n", focused: true };
const mdPane = (pane, tab) => ({ pane, terminal: null, tab, cwd: null, focused: false, mod: "potion" });
const mdPaneOf = tab => ({ ...mdPane(`p-${tab}`, tab), focused: true });
const split = (pane, file, machine = null) => ["pane.split", { direction: "right", pane, mod: "potion", props: { file, machine } }];

async function mount({ file = FILE, machine, disk, props } = {}) {
  if (disk !== undefined) state.disk.set(file, disk);
  const commands = [], watching = [], keyWatches = [];
  state.nextCommand = () => new Promise(done => commands.push(done));
  state.watchFolder = dir => new Promise((done, fail) => (dir === state.appHome ? keyWatches : watching).push({ dir, done, fail }));
  const p = props ?? { file, machine };
  state.props = p;
  const cx = makeCx();
  cx.settle = flush;
  const view = new Editor();
  view.init(p, cx);
  await flush();
  const tree = () => view.render(cx);
  return {
    view, cx, tree, watching, keyWatches,
    send: async name => { commands.shift()(name); await flush(); },
    touch: async paths => { watching.shift().done(paths); await flush(); },
    // Typing in the source, which leaves its caret after what changed.
    type: async text => {
      const d = diff(view.source.value(), text);
      view.source.edit(text, cx);
      view.source.select(d.at + d.inserted.length);
      await flush();
    },
    click: async id => { fire(must(tree(), id), "on_click", {}, cx); await flush(); },
    key: async keystroke => { fire(must(tree(), "md-root"), "on_key_down", { keystroke }, cx); await flush(); },
    save: async () => { await fire_timers(cx, { ms: 700 }); },
    status: () => textOf(must(tree(), "md-status")).trim(),
    banner: () => textOf(find(tree(), "md-banner") ?? { kind: "text", text: "", kids: [] }).trim(),
  };
}

// Writes that wait to be answered: pending[i].land() puts the text on disk and answers, .fail(error) refuses.
function slowWrites() {
  const pending = [];
  const real = state.writeTextFile;
  state.writeTextFile = (path, text, expected) => new Promise((done, fail) => pending.push({
    path, text, expected,
    land: () => real(path, text, expected).then(done, fail),
    answer: () => done(null),
    fail,
  }));
  return pending;
}

const MACHINES = mkdtempSync(join(tmpdir(), "devbox-"));
after(() => rmSync(MACHINES, { recursive: true, force: true }));
let machinesMade = 0;
function devbox(text) {
  const dir = join(MACHINES, String(++machinesMade)), running = new Set(), here = { exec: state.exec, read: state.readTextFile };
  mkdirSync(dir);
  const box = { dir, file: join(dir, "note.md"), asked: [], waiting: [], holding: false, down: false };
  const runThere = (command, args) => {
    const answer = new Promise((done, fail) => execFile(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") fail(error);
      else done({ code: error ? error.code : 0, stdout, stderr });
    }));
    running.add(answer);
    answer.then(() => running.delete(answer), () => running.delete(answer));
    return answer;
  };
  state.readTextFile = async (path, options) => {
    if (!options?.on) return here.read(path, options);
    if (box.down) throw new Error("devbox is unreachable");
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  state.exec = (command, args, options) => {
    if (!options?.on) return here.exec(command, args, options);
    box.asked.push(command === "sh" ? args[3] : command);
    if (box.down) return Promise.reject(new Error("devbox is unreachable"));
    if (!box.holding) return runThere(command, args);
    return new Promise((done, fail) => box.waiting.push(() => runThere(command, args).then(done, fail)));
  };
  box.settle = async () => {
    do { await Promise.allSettled([...running]); await flush(); } while (running.size);
  };
  box.release = async (i = 0) => {
    assert.ok(box.waiting.length > i, "a call is waiting there");
    await box.waiting.splice(i, 1)[0]();
    await box.settle();
  };
  box.cat = () => readFileSync(box.file, "utf8");
  box.put = next => writeFileSync(box.file, next);
  if (text !== undefined) box.put(text);
  return box;
}
const REMOTE_PAUSE = 1000;
const onDevbox = async (box, sizes) => {
  const m = await mount({ file: box.file, machine: "devbox" });
  if (sizes) { viewportOf(m); await heights(m, sizes); }
  return m;
};
async function mountReadOnly(options = {}) {
  const refused = options.disk ?? state.disk.get(options.file ?? FILE);
  TextareaState.prototype.set_value = function (next) {
    if ((typeof next === "string" ? next : next.text) === refused) throw new Error("invalid utf-8");
    return Object.getPrototypeOf(TextareaState.prototype).set_value.call(this, next);
  };
  try { return await mount(options); } finally { delete TextareaState.prototype.set_value; }
}
const pollTick = async (m, box) => { m.cx.timers.find(t => !t.once && !t.cancelled).fn(m.cx); await box.settle(); };
const pauseThere = async (m, box) => { await fire_timers(m.cx, { ms: REMOTE_PAUSE }); await box.settle(); };

// Every element with a handler, hover, tooltip, scroll or focus has an id, and ids are unique.
function audit(tree) {
  const seen = new Set();
  for (const n of all(tree)) {
    const interactive = Object.keys(n.handlers).length || n.hover || n.style.tooltip !== undefined || n.style.overflow_y_scrollbar || n.focus;
    if (interactive) assert.ok(n.id, `${n.kind} "${textOf(n).slice(0, 30)}" needs an id`);
    if (n.id !== null) {
      assert.ok(!seen.has(n.id), `duplicate id ${n.id}`);
      seen.add(n.id);
    }
  }
  return seen;
}

function renderer({ width = 800, height = 400, version = "mmdc-test+1" } = {}) {
  state.disk.set(`${MERMAID}/version`, version);
  state.disk.set(`${MERMAID}/node-path`, "/usr/local/bin/node");
  state.exec = async (_c, args) => ({ code: 0, stderr: "", stdout: `${JSON.stringify({ results: args.slice(5).map(f => ({ key: f.slice(f.lastIndexOf("/") + 1).replace(/\.mmd$/, ""), ok: true, width, height, scale: 2 })) })}\n` });
  return version;
}
const keyOf = (source, version) => diagramKey(source, JSON.stringify(mermaidConfig(theme())), version);
const imageOf = (tree, id) => all(find(tree, id), n => n.kind === "image")[0];

test("a file opens in Reading: a centered page of blocks in a viewport, the Column and each block nested views", async () => {
  const m = await mount({ disk: DOC });
  assert.equal(m.view.mode, "reading");
  const t = m.tree();
  assert.equal(find(t, "md-source"), null, "nothing to type in");
  const vp = must(t, "md-viewport");
  assert.ok(vp.style.relative && vp.style.overflow_hidden && vp.style.flex_1 && vp.style.min_h === 0);
  for (const h of ["on_scroll_wheel", "on_mouse_down:left", "on_mouse_up:left", "on_mouse_move", "on_hover", "on_size_change"]) assert.equal(typeof vp.handlers[h], "function", h);
  const scroller = must(t, "md-scroller");
  assert.deepEqual([scroller.style.absolute, scroller.style.left, scroller.style.right, scroller.style.top], [true, 0, 0, -0]);
  const page = must(t, "md-page");
  assert.deepEqual([page.style.max_w, page.style.px, page.style.pt, page.style.pb, page.style.mx_auto], [780, 32, 28, 160, true]);
  const column = page.kids[0];
  assert.equal(column.kind, "entity");
  assert.equal(column.entity.view.constructor.name, "Column");
  const blocks = must(t, "md-column").kids;
  assert.deepEqual(blocks.map(k => [k.kind, k.entity.view.constructor.name, k.entity.props.key]), m.view.doc.blocks.map(b => ["entity", "Block", b.key]));
  assert.deepEqual(blocks.map(k => k.entity.props.owner), Array(4).fill(m.view.id), "every block names its editor");
  assert.ok(blocks.every(k => Object.values(k.entity.props).every(v => typeof v === "string")), "props carry only strings");
  assert.equal(owners.get(m.view.id), m.view);
  const title = inputOf(m, 0, t);
  assert.deepEqual([title.state, title.state.value()], [m.view.blockField(keyAt(m, 0)), "Title"], "a text block is drawn by a field of its own");
  assert.deepEqual([shownAt(m, 1, t), texts(ownField(m, 1))], ["Hello **world**.", ["**world**."]]);
  assert.ok(find(t, `md-diagram-${keyAt(m, 2)}`));
  assert.equal(shownAt(m, 3, t), "Bye");
  audit(t);
});

test("the font: the theme's sans on the root, on every text block's field and on every TextView's parent, so weights show", async () => {
  const m = await mount({ disk: "# Big\n\n**bold** and _em_\n\n- item\n\n> quote\n\n| a |\n|---|\n| b |\n" });
  const t = m.tree();
  assert.equal(must(t, "md-root").style.font_family, SANS);
  const parents = [];
  const visit = n => { for (const k of n.kids) { if (k.kind === "textview") parents.push(n); visit(k); } };
  visit(must(t, "md-column"));
  const fields = all(must(t, "md-column"), n => n.kind === "textarea");
  assert.deepEqual([parents.length, fields.length], [0, 6], "four text blocks' fields and the table's two cells'");
  for (const el of [...parents, ...fields]) assert.equal(el.style.font_family, SANS);
});

test("type: each block is drawn in its kind's style, headings by level, code, front matter and definitions in mono; space above comes from the document", async () => {
  const doc = "---\na: 1\n---\n# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n\nPara\n\n```js\nx\n```\n\n[r]: https://e.com\n\n<!-- note -->\n";
  const m = await mount({ disk: doc });
  const t = m.tree();
  const typeOf = i => {
    const el = all(blockAt(m, i, t), n => n.style.text_size !== undefined && n.style.font_family !== undefined)[0];
    return [el.style.text_size, el.style.font_weight, el.style.line_height, el.style.font_family];
  };
  const styled = name => [STYLES[name].size, STYLES[name].weight, STYLES[name].lh, STYLES[name].mono ? "Mono" : SANS];
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(typeOf), [1, 2, 3, 4, 5, 6].map(level => styled(`h${level}`)));
  assert.deepEqual(typeOf(7), styled("p"));
  assert.deepEqual(typeOf(8), styled("mono"));
  assert.deepEqual([0, 9, 10].map(typeOf), [styled("small"), styled("small"), styled("small")]);
  assert.deepEqual([9, 10].map(i => all(blockAt(m, i, t), n => n.style.text_color)[0].style.text_color), ["dim", "dim"]);
  assert.deepEqual(m.view.doc.blocks.map((_, i) => blockAt(m, i, t).style.pt), m.view.doc.blocks.map((_, i) => spaceBefore(m.view.doc.blocks, i)));
  assert.equal(inputOf(m, 7, t).state, m.view.blockField(keyAt(m, 7)), "a text block is a field, a row tall at least");
});

test("chrome: markers by depth, numbers, checkboxes, the quote bar, the code language, front matter, the rule", async () => {
  const doc = "---\nt: x\n---\n- a\n  - b\n    - c\n- [ ] open\n- [x] done\n\n3. three\n4) four\n\n> said\n\n```py\nprint()\n```\n\n---\n";
  const m = await mount({ disk: doc });
  const t = m.tree();
  const front = blockAt(m, 0, t).kids[0];
  assert.equal(textOf(front).trim(), "t: x");
  const markerOf = i => blockAt(m, i, t).kids[0].kids[0];
  assert.deepEqual([markerOf(1).style.w, markerOf(1).style.h], [MARKER_W, m.view.data.get(keyAt(m, 1)).row], "a marker column, one row tall");
  assert.deepEqual([1, 2, 3].map(i => blockAt(m, i, t).style.pl), [0, INDENT, 2 * INDENT], "one indent per depth");
  const dot = markerOf(1).kids[0], ring = markerOf(2).kids[0], square = markerOf(3).kids[0];
  assert.deepEqual([dot.style.bg, Boolean(dot.style.rounded), dot.style.border], ["foreground", true, undefined], "a filled round dot");
  assert.deepEqual([ring.style.bg, Boolean(ring.style.rounded), Boolean(ring.style.border), ring.style.border_color], [undefined, true, true, "foreground"], "a bordered, unfilled ring");
  assert.deepEqual([square.style.bg, square.style.rounded, square.style.border], ["foreground", undefined, undefined], "a filled square corner");
  const open = must(t, `md-task-${keyAt(m, 4)}`), done = must(t, `md-task-${keyAt(m, 5)}`);
  assert.deepEqual([open.style.border_color, open.style.bg, open.style.cursor_pointer], ["input", undefined, true]);
  assert.deepEqual([done.style.bg, done.style.border_color], ["accent", "accent"]);
  assert.deepEqual(all(done, n => n.kind === "svg").map(n => [n.path, n.style.text_color]), [["mods/potion/check.svg", "accent_foreground"]]);
  assert.deepEqual([shownAt(m, 5, t), texts(ownField(m, 5))], ["done", ["done"]], "a done task's words are tokens, which draw the line through it");
  assert.deepEqual(texts(ownField(m, 4)), []);
  assert.deepEqual([6, 7].map(i => [textOf(markerOf(i)).trim(), markerOf(i).style.justify_end]), [["3.", true], ["4)", true]]);
  const quote = blockAt(m, 8, t).kids[0];
  assert.deepEqual([quote.kids[0].style.w, quote.kids[0].style.bg, quote.kids[1].style.pl], [QUOTE_BAR, "input", QUOTE_PAD]);
  const code = blockAt(m, 9, t).kids[0];
  const lang = must(code, `md-chip-${keyAt(m, 9)}`);
  assert.deepEqual([textOf(lang).trim(), lang.style.text_color], ["Python", "dim"], "the language's name on its chip");
  assert.equal(all(code, n => n.kind === "textview").length, 0, "code is plain mono text, as the field draws it");
  assert.equal(blockAt(m, 10, t).kids[0].kids[0].style.bg, "border", "the rule is a line in the border colour");
  audit(t);
});

test("an empty local note opens in Reading with an empty paragraph open and the keyboard in it; nothing is written for it", async () => {
  for (const disk of ["", "\n \n"]) {
    reset();
    const m = await mount({ disk });
    assert.equal(m.view.mode, "reading");
    const key = m.view.activeKey;
    assert.ok(key && m.view.pending, "an empty paragraph that the text does not have");
    assert.equal(m.view.field.focused, true);
    assert.equal(m.view.field.value(), "");
    assert.deepEqual(must(m.tree(), "md-column").kids.map(k => k.entity.props.key), [key]);
    assert.ok(find(m.tree(), `md-field-${key}`));
    assert.equal(must(m.tree(), `md-field-${key}`).style.key_context, `${TEXT} rows=one`);
    for (const id of ["md-note-empty", "md-start", "md-empty"]) assert.equal(find(m.tree(), id), null, id);
    audit(m.tree());
    fire(must(m.tree(), "md-root"), "on_action:mdb-escape", { action: "mdb-escape" }, m.cx);
    assert.equal(m.view.activeKey, null);
    assert.deepEqual([find(m.tree(), "md-note-empty"), find(m.tree(), "md-column")], [null, null], "left empty, it is gone, and no placeholder shows");
    await m.save();
    assert.equal(calls.writeTextFile.length, 0);
  }
  reset();
  const fm = await mount({ disk: "---\na: 1\n---\n" });
  assert.equal(fm.view.mode, "reading", "front matter is something");
  assert.equal(fm.view.activeKey, null);
  assert.equal(find(fm.tree(), "md-note-empty"), null);
});

test("a new empty note takes typing at once: the first letter writes the paragraph, the rest go into it", async () => {
  const m = await mount({ disk: "" });
  const pending = m.view.activeKey, field = m.view.field, sets = field.log.filter(([c]) => c === "set_value").length;
  m.view.field.type("H", m.cx);
  assert.equal(m.view.text, "H");
  assert.equal(m.view.pending, null);
  assert.notEqual(m.view.activeKey, pending, "the paragraph is a block of the text now");
  assert.equal(m.view.doc.blocks[0].key, m.view.activeKey);
  assert.deepEqual([m.view.field, m.view.blockField(m.view.activeKey)], [field, field], "the field typed in is the paragraph's own now");
  assert.equal(field.log.filter(([c]) => c === "set_value").length, sets, "the field was not set again: the caret stays");
  m.view.field.type("ello world", m.cx);
  assert.equal(m.view.text, "Hello world");
  await m.save();
  assert.equal(state.disk.get(FILE), "Hello world");
  assert.ok(find(m.tree(), `md-field-${m.view.activeKey}`));
  reset();
  const blank = await mount({ disk: "\n \n" });
  blank.view.field.type("  ", blank.cx);
  assert.equal(blank.view.text, "\n \n", "spaces alone make no block and write nothing");
  blank.view.field.type("x", blank.cx);
  assert.equal(blank.view.text, "\n \n  x");
  assert.deepEqual(blank.view.doc.blocks.map(b => b.kind), ["paragraph"]);
});

test("the file's text and the opening state: Reading for a file with text, the root with the keyboard", async () => {
  const full = await mount({ disk: "some text" });
  assert.equal(full.view.mode, "reading");
  assert.equal(full.view.handle.focused, true, "the root takes the keyboard at the end of a load");
  assert.equal(full.view.source.focused, false);
  assert.equal(full.view.source.value(), "some text", "the source field holds it too");
  assert.deepEqual(calls.readTextFile[0], { path: FILE, options: { on: null } });
});

test("Loading… until the file is read", async () => {
  let answer;
  state.readTextFile = () => new Promise(done => { answer = done; });
  const m = await mount();
  assert.equal(textOf(m.tree()).trim(), "Loading…");
  assert.equal(find(m.tree(), "md-toolbar"), null);
  answer("# Hi");
  await flush();
  assert.ok(find(m.tree(), "md-toolbar"));
  audit(m.tree());
});

test("a file that is missing when the tab opens starts empty, with an empty paragraph open, and the Deleted banner", async () => {
  const m = await mount();
  assert.equal(m.view.mode, "reading");
  assert.ok(m.view.pending);
  assert.equal(m.status(), "Deleted");
  assert.match(m.banner(), /This file was deleted or moved/);
  assert.ok(find(m.tree(), "md-save-again"));
});

test("unreadable files say why and show nothing else: over 1 MiB, other errors", async () => {
  state.readTextFile = async () => { throw new Error("file is larger than 1 MiB"); };
  const big = await mount();
  assert.match(textOf(big.tree()), /1 MiB/);
  for (const id of ["md-toolbar", "md-footer", "md-banner", "md-viewport", "md-source"]) assert.equal(find(big.tree(), id), null, id);
  assert.ok(find(big.tree(), "md-root"));
  audit(big.tree());
  reset();
  state.readTextFile = async () => { throw new Error("permission denied"); };
  const denied = await mount();
  assert.match(textOf(denied.tree()), /Can't open this file: permission denied/);
});

test("ids are unique and every element with a handler has one, in both states and every banner", async () => {
  const m = await mount({ disk: DOC });
  viewportOf(m, 900, 100);
  await heights(m, { 0: 60, 1: 60, 2: 200, 3: 60 });
  const seen = new Set();
  for (let i = 0; i < 3; i++) {
    for (const id of audit(m.tree())) seen.add(id);
    await m.click("md-markdown");
  }
  for (const id of ["md-root", "md-toolbar", "md-status", "md-markdown", "md-footer", "md-viewport", "md-page", "md-thumb", "md-source", "md-source-column"]) assert.ok(seen.has(id), id);
  state.disk.set(FILE, "other");
  await m.click("md-markdown");
  await m.type("mine");
  await m.save();
  assert.ok(find(m.tree(), "md-keep-mine"));
  audit(m.tree());
  state.disk.delete(FILE);
  await m.touch([FILE]);
  assert.ok(find(m.tree(), "md-save-again"));
  audit(m.tree());
});

test("the Markdown toggle: pressed while the source shows, which takes the keyboard; back in Reading the block holding the source caret has it", async () => {
  const m = await mount({ disk: DOC });
  const button = () => must(m.tree(), "md-markdown");
  assert.equal(find(m.tree(), "md-modes"), null, "the three-way switch is gone");
  let b = button();
  assert.deepEqual([b.style.bg, b.style.text_color, b.hover], [undefined, "muted", true], "off: muted, with a hover background");
  assert.deepEqual(all(b, n => n.kind === "svg").map(n => n.path), ["mods/potion/code.svg"]);
  assert.equal(textOf(b).trim(), "Markdown");
  m.view.handle.focused = false;
  await m.click("md-markdown");
  assert.equal(m.view.mode, "markdown");
  b = button();
  assert.deepEqual([b.style.bg, b.style.text_color], ["selected", "foreground"]);
  assert.ok(find(m.tree(), "md-source") && !find(m.tree(), "md-viewport"));
  assert.equal(m.view.source.focused, true);
  await m.click("md-markdown");
  assert.equal(m.view.mode, "reading");
  assert.equal(m.view.activeKey, keyAt(m, 0), "the source caret was at the start of the first block");
  assert.deepEqual([m.view.field.focused, m.view.field.selection], [true, { start: 0, end: 0 }]);
  assert.ok(find(m.tree(), "md-viewport"));
  m.view.source.focused = false;
  await fire_timers(m.cx, { ms: 80 });
  assert.equal(m.view.source.focused, false, "the late focus does not pull the keyboard back into the source field in Reading");
  assert.equal(calls.writeTextFile.length, 0, "nothing was unsaved");
});

test("the state is remembered per file as reading or markdown (newest last, at most 200), and used the next time the file opens", async () => {
  const a = await mount({ disk: DOC });
  await a.click("md-markdown");
  assert.deepEqual(calls.setShared.filter(([k]) => k === "potion.modes").at(-1), ["potion.modes", { [fileKey(null, FILE)]: "markdown" }]);
  const b = await mount();
  assert.equal(b.view.mode, "markdown");
  reset();
  state.shared["potion.modes"] = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`:/old/${i}.md`, "edit"]));
  const c = await mount({ disk: DOC });
  await c.click("md-markdown");
  const kept = state.shared["potion.modes"];
  assert.equal(Object.keys(kept).length, 200);
  assert.equal(Object.keys(kept).at(-1), fileKey(null, FILE));
  assert.ok(!(":/old/0.md" in kept) && ":/old/1.md" in kept);
  await c.click("md-markdown");
  assert.equal(Object.keys(state.shared["potion.modes"]).at(-1), fileKey(null, FILE), "switching again keeps it newest");
  assert.equal(state.shared["potion.modes"][fileKey(null, FILE)], "reading");
});

test("remembered states from the old modes: a stored split or edit opens in Markdown, read in Reading, nonsense is ignored", async () => {
  for (const [stored, disk, mode] of [["split", DOC, "markdown"], ["edit", DOC, "markdown"], ["read", "", "reading"], ["sideways", "x", "reading"], ["reading", "", "reading"]]) {
    reset();
    state.shared["potion.modes"] = { [fileKey(null, FILE)]: stored };
    const m = await mount({ disk });
    assert.equal(m.view.mode, mode, stored);
  }
});

test("cmd-e toggles Reading and Markdown, cmd-s saves now; both stop the key, others pass", async () => {
  const m = await mount({ disk: "old" });
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, m.cx.stopped], ["markdown", 1]);
  await m.type("new");
  await m.key("cmd-s");
  assert.deepEqual([m.cx.stopped, calls.writeTextFile], [2, [{ path: FILE, text: "new", expected: "old" }]], "written without waiting for the 700 ms");
  await fire_timers(m.cx, { ms: 700 });
  assert.equal(calls.writeTextFile.length, 1, "the waiting save was cancelled by it");
  await m.key("space");
  assert.equal(m.cx.stopped, 2, "Markdown keeps its own keys");
  await m.key("cmd-e");
  assert.equal(m.view.mode, "reading");
  await m.key("cmd-shift-e");
  await m.key("cmd-w");
  await m.key("a");
  assert.deepEqual([m.view.mode, m.cx.stopped], ["reading", 3], "other keys are left alone");
});

test("commands: save, toggle, reading, markdown, the old read / edit / split, focus; anything else is ignored", async () => {
  const m = await mount({ disk: "old" });
  await m.send("toggle");
  assert.equal(m.view.mode, "markdown");
  await m.type("new");
  await m.send("save");
  assert.deepEqual(calls.writeTextFile.map(c => c.text), ["new"]);
  for (const [name, mode] of [["reading", "reading"], ["markdown", "markdown"], ["read", "reading"], ["edit", "markdown"], ["read", "reading"], ["split", "markdown"]]) {
    await m.send(name);
    assert.equal(m.view.mode, mode, name);
  }
  m.view.source.focused = false;
  await m.send("focus");
  assert.equal(m.view.source.focused, true, "focus goes to where typing goes");
  await m.send("toggle");
  assert.equal(m.view.mode, "reading");
  assert.ok(m.view.activeKey, "the block holding the source caret is open");
  m.view.field.focused = false;
  await m.send("focus");
  assert.equal(m.view.field.focused, true, "in the block being edited");
  fire(must(m.tree(), "md-root"), "on_action:mdb-escape", { action: "mdb-escape" }, m.cx);
  m.view.handle.focused = false;
  await m.send("focus");
  assert.equal(m.view.handle.focused, true, "with no block open, on the page");
  await m.send("nonsense");
  assert.equal(m.view.mode, "reading");
});

test("the root takes the keyboard, hears size changes (one redraw per change), and the toggle drops its label below 560 px", async () => {
  const m = await mount({ disk: "x" });
  const root = must(m.tree(), "md-root");
  assert.equal(root.focus, m.view.handle);
  const label = () => textOf(must(m.tree(), "md-markdown")).trim();
  assert.equal(label(), "Markdown");
  fire(root, "on_size_change", { width: 500, height: 600 }, m.cx);
  assert.deepEqual([label(), must(m.tree(), "md-markdown").style.tooltip, must(m.tree(), "md-markdown").style.px], ["", "Markdown", 8], "icon only, the label in a tooltip");
  const before = m.cx.notified;
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 500, height: 600 }, m.cx);
  assert.equal(m.cx.notified, before, "the same size draws nothing again");
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 560, height: 600 }, m.cx);
  assert.equal(label(), "Markdown");
  assert.equal(must(m.tree(), "md-markdown").style.tooltip, undefined);
});

test("sizes come in screen pixels and are divided by the zoom setting: the label, the columns and the redraw check all work in layout pixels; with no zoom or a nonsense one they are taken as they are", async () => {
  state.settings = { ...state.settings, zoom: 1.5 };
  renderer({ width: 3200, height: 1600 });
  const m = await mount({ disk: DOC });
  const label = () => textOf(must(m.tree(), "md-markdown")).trim();
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 900, height: 1200 }, m.cx); // 600 x 800 layout pixels
  assert.deepEqual(m.view.size, { width: 600, height: 800 });
  assert.equal(label(), "Markdown", "600 >= 560");
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 810, height: 1200 }, m.cx); // 540 layout pixels
  assert.deepEqual(m.view.size, { width: 540, height: 800 });
  assert.equal(label(), "", "810 screen pixels are less than 560 once zoomed");
  const before = m.cx.notified;
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 810, height: 1200 }, m.cx);
  assert.equal(m.cx.notified, before, "the same size draws nothing again");
  // The diagram's frame is sized in layout pixels: a 1000 x 600 viewport is 936 x 420 at most (1436 x 630 unzoomed).
  await drawn(m);
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 1500, height: 1000 }, m.cx);
  viewportOf(m, 1500, 900);
  assert.deepEqual(m.view.viewport, { width: 1000, height: 600 }, "the viewport's size too");
  const frame = must(m.tree(), `md-frame-${keyAt(m, 2)}`);
  assert.deepEqual([frame.style.w, frame.style.h], [936, 420]);
  const img = all(frame, n => n.kind === "image")[0];
  assert.deepEqual([img.style.w, img.style.h], [1200, 600], "at the readable 75 %");
  for (const settings of [{ zoom: undefined }, { zoom: 0 }, { zoom: "x" }, null]) {
    reset();
    state.settings = settings && { ...state.settings, ...settings };
    const n = await mount({ disk: "x" });
    fire(must(n.tree(), "md-root"), "on_size_change", { width: 700, height: 500 }, n.cx);
    assert.deepEqual(n.view.size, { width: 700, height: 500 }, `no zoom or nonsense: ${JSON.stringify(settings)}`);
  }
});

// Ten paragraphs: block 0 is 24 px tall, the others 38 (14 above, one row); the column is 28 + 366 + 160 = 554 px.
const TEN = Array.from({ length: 10 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
async function tall(viewH = 200) {
  const m = await mount({ disk: TEN });
  viewportOf(m, 900, viewH);
  await heights(m, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, i ? 38 : 24])));
  return m;
}
const wheel = (m, dy) => fire(must(m.tree(), "md-viewport"), "on_scroll_wheel", { delta: { x: 0, y: dy }, touch_phase: "moved" }, m.cx);

test("the wheel moves the page by its pixel delta and the offset clamps to the content", async () => {
  const m = await tall();
  assert.equal(m.view.contentH(), 554);
  wheel(m, -100);
  assert.equal(m.view.offset, 100);
  assert.equal(must(m.tree(), "md-scroller").style.top, -100, "the column moves up by the offset");
  wheel(m, -10000);
  assert.equal(m.view.offset, 354, "no further than the last row on the page");
  wheel(m, 30);
  assert.equal(m.view.offset, 324);
  const before = m.cx.notified;
  wheel(m, 10000);
  assert.equal(m.view.offset, 0);
  wheel(m, 50);
  assert.equal(m.cx.notified, before + 1, "a wheel that cannot move draws nothing");
  state.settings = { ...state.settings, zoom: 2 };
  wheel(m, -100);
  assert.equal(m.view.offset, 50, "deltas are screen pixels too");
});

test("keys with no block active: Up and Down 48 px, Page Up / Page Down / Space a page less 40, Home and End", async () => {
  const m = await tall();
  const step = async (key, offset) => { await m.key(key); assert.equal(m.view.offset, offset, key); };
  await step("down", 48);
  await step("down", 96);
  await step("up", 48);
  await step("pagedown", 208);
  await step("space", 354);
  await step("shift-space", 194);
  await step("pageup", 34);
  await step("end", 354);
  await step("home", 0);
  assert.equal(m.cx.stopped, 9, "each one is ours");
  await m.key("x");
  assert.equal(m.cx.stopped, 9);
});

test("the thumb: as tall as the page's share, at the offset's share; a drag scrolls, and ends when the pointer leaves", async () => {
  const m = await tall();
  let thumb = must(m.tree(), "md-thumb");
  const h = (200 * 200) / 554;
  assert.ok(Math.abs(thumb.style.h - h) < 1e-9);
  assert.equal(thumb.style.top, 0);
  fire(thumb, "on_mouse_down:left", press({ x: 895, y: 10 }), m.cx);
  assert.equal(m.cx.stopped, 1, "the page does not see the press");
  assert.equal(must(m.tree(), "md-thumb").style.bg, "muted", "muted while dragged");
  fire(must(m.tree(), "md-viewport"), "on_mouse_move", { position: { x: 895, y: 60 }, local_position: { x: 895, y: 60 } }, m.cx);
  const offset = (50 * 354) / (200 - h);
  assert.ok(Math.abs(m.view.offset - offset) < 1e-9, `${m.view.offset}`);
  thumb = must(m.tree(), "md-thumb");
  assert.ok(Math.abs(thumb.style.top - 50) < 1e-9, "the thumb follows the pointer");
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_move", { position: { x: 895, y: 150 }, local_position: { x: 895, y: 150 } }, m.cx);
  assert.ok(Math.abs(m.view.offset - offset) < 1e-9, "the drag ended when the pointer left");
  fire(must(m.tree(), "md-thumb"), "on_mouse_down:left", press({ x: 895, y: 60 }), m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press({ x: 895, y: 60 }), m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_move", { position: { x: 895, y: 0 }, local_position: { x: 895, y: 0 } }, m.cx);
  assert.ok(Math.abs(m.view.offset - offset) < 1e-9, "and on mouse-up");
  reset();
  const short = await mount({ disk: "one line" });
  viewportOf(short, 900, 600);
  await heights(short, { 0: 24 });
  assert.equal(find(short.tree(), "md-thumb"), null, "no thumb when everything fits");
});

test("a height change above the first visible block leaves that block's screen y unchanged", async () => {
  const m = await tall();
  m.view.scrollTo(28 + 24 + 38 * 4 + 10, m.cx); // block 5 is the first one whose bottom is on the page
  const y = () => 28 + m.view.sums[5] - m.view.offset;
  const before = y();
  await heights(m, { 2: 138 });
  assert.equal(y(), before, "block 2 grew by 100 px: the page moved with it");
  assert.equal(m.view.offset, 28 + 24 + 38 * 4 + 10 + 100);
  await heights(m, { 0: 4, 1: 30 });
  assert.equal(y(), before);
  await heights(m, { 8: 200 });
  assert.equal(y(), before, "a change below moves nothing");
  m.view.scrollTo(0, m.cx);
  await heights(m, { 0: 60 });
  assert.equal(m.view.offset, 0, "at the top the page stays at the top");
});

test("a disk change above the first visible block keeps it where it was, measured or estimated", async () => {
  const m = await tall();
  m.view.scrollTo(28 + 24 + 38 * 4 + 10, m.cx);
  const key = keyAt(m, 5), y = () => 28 + m.view.sums[m.view.doc.blocks.findIndex(b => b.key === key)] - m.view.offset;
  const before = y();
  state.disk.set(FILE, `New first line\n\n${TEN}`);
  await m.touch([FILE]);
  assert.equal(keyAt(m, 6), key, "the block kept its key");
  assert.equal(y(), before);
  await heights(m, { 0: 24, 1: 38 });
  assert.equal(y(), before, "and again once the new block is measured");
});

test("a click on a task box changes exactly that byte on disk; a click on the item's text does nothing", async () => {
  const disk = "Intro\n\n- [ ] first\n- [x] second\n  - [ ] nested\n";
  const m = await mount({ disk });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24, 1: 62, 2: 30, 3: 30 }); // "first" wraps onto a second row
  const x0 = 60 + 32, top = i => 28 + m.view.sums[i] + m.view.data.get(keyAt(m, i)).space;
  m.cx.notifiedEntities.length = 0;
  await clickAt(m, { x: x0 + 12, y: top(1) + 12 });
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "Intro\n\n- [x] first\n- [x] second\n  - [ ] nested\n", expected: disk }], "saved at once");
  assert.deepEqual(m.cx.notifiedEntities, [m.view.entities.get(keyAt(m, 1))], "the ticked item alone is told to draw again");
  await clickAt(m, { x: x0 + 12, y: top(2) + 12 });
  await flush();
  assert.equal(state.disk.get(FILE), "Intro\n\n- [x] first\n- [ ] second\n  - [ ] nested\n");
  await clickAt(m, { x: x0 + 24 + 12, y: top(3) + 12 });
  await flush();
  assert.equal(state.disk.get(FILE), "Intro\n\n- [x] first\n- [ ] second\n  - [x] nested\n", "the nested box sits 24 px in");
  const writes = calls.writeTextFile.length;
  await clickAt(m, { x: x0 + 100, y: top(1) + 12 });
  await clickAt(m, { x: x0 + 12, y: top(1) + 30 });
  await clickAt(m, { x: x0 + 12, y: top(0) + 12 });
  assert.equal(calls.writeTextFile.length, writes, "the text, below the first row, a paragraph");
  const vp = must(m.tree(), "md-viewport");
  fire(vp, "on_mouse_down:left", press({ x: x0 + 12, y: top(1) + 12 }), m.cx);
  fire(vp, "on_mouse_up:left", press({ x: x0 + 40, y: top(1) + 12 }, { click_count: 0 }), m.cx);
  await flush();
  assert.equal(calls.writeTextFile.length, writes, "a drag is not a click");
  assert.equal(must(m.tree(), `md-task-${keyAt(m, 1)}`).kids.length, 1, "the ticked box shows its check");
});

test("a task box takes clicks at the offset the page is scrolled to", async () => {
  const disk = `${TEN}\n- [ ] last\n`;
  const m = await mount({ disk });
  viewportOf(m, 900, 200);
  await heights(m, { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, i ? 38 : 24])), 10: 38 });
  m.view.scrollTo(300, m.cx);
  const top = 28 + m.view.sums[10] + 14 - 300;
  await clickAt(m, { x: 92 + 12, y: top + 12 });
  await flush();
  assert.equal(state.disk.get(FILE), `${TEN}\n- [x] last\n`);
});

test("calibration: one and three rows of each style, rendered and in a field, set the rows, the field's line height and the pads", async () => {
  const m = await mount({ disk: "# Title\n\nText\n" });
  const strip = must(m.tree(), "md-cal");
  assert.deepEqual([strip.style.absolute, strip.style.top], [true, -10000]);
  assert.equal(must(strip, "md-cal-p-tv3-view").markdown, "Ag\\\nAg\\\nAg", "three rows made with hard breaks");
  assert.equal(all(must(strip, "md-cal-p-f3"), n => n.kind === "textarea")[0].state.value(), "Ag\nAg\nAg");
  const sizes = { p: [24, 72, 24, 72, 283.2], h1: [35, 105, 35, 105, 527], h2: [28.5, 85.5, 30, 88, 414], h3: [25, 75, 25, 75, 339], h4: [24, 72, 24, 72, 301], h5: [24, 72, 24, 72, 283], h6: [24.5, 69.5, 22, 66, 264], mono: [19.5, 58.5, 20, 60, 321.2], small: [18, 54, 18, 54, 296], cell: [21, 63, 21, 63, 263.2], head: [21, 63, 21, 63, 272] };
  const t = m.tree();
  m.cx.notifiedEntities.length = 0;
  for (const [name, [tv1, tv3, f1, f3, adv]] of Object.entries(sizes)) {
    for (const [part, h] of [["tv1", tv1], ["tv3", tv3], ["f1", f1], ["f3", f3]]) fire(must(t, `md-cal-${name}-${part}`), "on_size_change", { width: 600, height: h }, m.cx);
    fire(must(t, `md-cal-${name}-adv`), "on_size_change", { width: adv, height: 20 }, m.cx);
  }
  assert.deepEqual(m.view.cal.p, { row: 24, ratio: 1.6, padActive: 0, padRendered: 0, advance: 283.2 / 40 });
  assert.deepEqual(m.view.cal.h2, { row: 28.5, ratio: 28.5 / 22, padActive: 0, padRendered: 1, advance: 414 / 40 }, "the field's extra pixel goes under the rendered heading");
  assert.deepEqual([m.view.cal.cell.advance, m.view.cal.head.advance], [263.2 / 40, 272 / 40], "a table's cells and header, measured as text");
  assert.deepEqual([m.view.cal.h6.row, m.view.cal.h6.padActive, m.view.cal.h6.padRendered], [22.5, 2, 0], "a field shorter than TextView gets the difference under it");
  assert.equal(find(m.tree(), "md-cal"), null, "the strip is gone once measured");
  assert.deepEqual([m.view.data.get(keyAt(m, 0)).row, m.view.data.get(keyAt(m, 0)).ratio], [35, 1.25]);
  assert.deepEqual(m.cx.notifiedEntities, [], "a calibration that matches the defaults redraws no block");
});

test("calibration that differs from the defaults redraws the blocks of that style with the measured row and pad", async () => {
  const m = await mount({ disk: "## Title\n\nText\n" });
  const t = m.tree();
  for (const name of ["p", "h1", "h2", "h3", "h4", "h5", "h6", "mono", "small", "cell", "head"]) {
    const [tv1, tv3, f1, f3] = name === "h2" ? [28.5, 85.5, 30, 88] : [24, 72, 24, 72];
    for (const [part, h] of [["tv1", tv1], ["tv3", tv3], ["f1", f1], ["f3", f3]]) fire(must(t, `md-cal-${name}-${part}`), "on_size_change", { width: 600, height: h }, m.cx);
    fire(must(t, `md-cal-${name}-adv`), "on_size_change", { width: 300, height: 20 }, m.cx);
  }
  const title = m.view.entities.get(keyAt(m, 0));
  assert.ok(m.cx.notifiedEntities.includes(title));
  assert.deepEqual([inputOf(m, 0).style.line_height, must(m.tree(), `md-field-${keyAt(m, 0)}`).style.pb], [28.5 / STYLES.h2.size, 0], "the field's rows are the measured ones");
  assert.equal(m.view.data.get(keyAt(m, 0)).padRendered, 1, "a block not drawn by a field yet keeps the field's height");
});

test("typing saves 700 ms after the last key, over the text the file had; another key moves the wait", async () => {
  const m = await mount({ disk: "old\n" });
  await m.click("md-markdown");
  assert.equal(m.status(), "Saved");
  await m.type("new");
  assert.equal(m.status(), "Unsaved");
  assert.ok(find(m.tree(), "md-status").kids.some(k => k.style.bg === "accent" && k.style.size === 6), "with a small accent dot");
  await m.type("new!");
  const waits = m.cx.timers.filter(t => t.ms === 700);
  assert.deepEqual(waits.map(t => Boolean(t.cancelled)), [true, false]);
  assert.equal(calls.writeTextFile.length, 0);
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "new!", expected: "old\n" }]);
  assert.equal(state.disk.get(FILE), "new!");
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  await m.type("newer");
  await m.save();
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "newer", expected: "new!" }, "each write expects what the last one left");
});

test("while a write is in flight the status says Saving…, and there is never a second write beside it", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("one");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.equal(writes.length, 1);
  assert.equal(m.status(), "Saving…");
  await m.key("cmd-s");
  assert.equal(writes.length, 1, "cmd-s while saving does not start another");
  writes[0].land();
  await fired;
  await flush();
  assert.equal(m.status(), "Saved");
  assert.equal(writes.length, 1);
});

test("what is typed during a write is saved after it, over the text that write left", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("one");
  const first = fire_timers(m.cx, { ms: 700 });
  await flush();
  await m.type("two");
  await fire_timers(m.cx, { ms: 700 });
  assert.equal(writes.length, 1, "the timer fired during the write and did nothing");
  writes[0].land();
  await first;
  await flush();
  assert.equal(m.status(), "Unsaved", "not saved yet: the newer text waits its 700 ms");
  const second = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.deepEqual([writes.length, writes[1].text, writes[1].expected], [2, "two", "one"]);
  writes[1].land();
  await second;
  await flush();
  assert.equal(state.disk.get(FILE), "two");
  assert.equal(m.status(), "Saved");
});

test("typing text back to what the file has writes nothing", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("older");
  await m.type("old");
  await m.save();
  assert.equal(calls.writeTextFile.length, 0);
  assert.equal(m.status(), "Saved");
});

test("a change event for text we already have (set_value reporting itself) is ignored", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  m.view.source.handlers.change({}, m.cx); // a report with the text we already have
  assert.equal(m.cx.timers.filter(t => t.ms === 700).length, 0);
  state.disk.set(FILE, "newer");
  // An external apply whose set_value reports a change at once (the real box may): still no save, no unsaved mark.
  m.view.source.set_value = function (next) { this.text = String(next); this.handlers.change({}, m.cx); };
  await m.touch([FILE]);
  assert.equal(m.view.text, "newer");
  assert.equal(m.status(), "Saved");
  assert.equal(m.cx.timers.filter(t => t.ms === 700).length, 0);
  await m.save();
  assert.equal(calls.writeTextFile.length, 0);
});

test("a write refused because the file changed is a conflict: nothing overwritten, no more saves, Keep mine writes over theirs", async () => {
  const m = await mount({ disk: "old\n" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "theirs"); // somebody else saved; the watcher has not told us yet
  await m.save();
  assert.deepEqual(calls.writeTextFile.map(c => c.expected), ["old\n"]);
  assert.equal(state.disk.get(FILE), "theirs", "their text is still there");
  assert.equal(m.status(), "Conflict");
  assert.equal(must(m.tree(), "md-status").style.text_color, "blocked");
  assert.match(m.banner(), /Changed on disk/);
  assert.ok(find(m.tree(), "md-keep-mine") && find(m.tree(), "md-load-theirs"));
  assert.equal(find(m.tree(), "md-save-again"), null);
  assert.equal(m.view.text, "mine", "what was typed stays");
  await m.type("mine!");
  await m.save();
  await m.key("cmd-s");
  assert.equal(calls.writeTextFile.length, 1, "nothing is written while the question is open");
  await m.click("md-keep-mine");
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "mine!", expected: "theirs" });
  assert.equal(state.disk.get(FILE), "mine!");
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
});

test("a disk change seen while our write is out waits for the write's answer: refused, it is the conflict (no error), and Keep mine writes over theirs", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("mine");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.deepEqual([writes.length, writes[0].expected], [1, "old"]);
  state.disk.set(FILE, "theirs");
  await m.touch([FILE]); // the watcher: not our text, not what we had, and we have unsaved text
  assert.deepEqual([m.status(), m.banner(), m.view.conflict], ["Saving…", "", null], "nothing asked before the write answers");
  writes[0].land(); // refused: the file has "theirs", not "old"
  await fired;
  await flush();
  assert.deepEqual([m.status(), m.view.conflict, m.view.saveError], ["Conflict", "theirs", null], "not 'Not saved': nothing went wrong");
  assert.match(m.banner(), /Changed on disk/);
  await m.click("md-keep-mine");
  assert.deepEqual([writes.length, writes[1].text, writes[1].expected], [2, "mine", "theirs"]);
  writes[1].land();
  await flush();
  assert.equal(state.disk.get(FILE), "mine");
  assert.equal(m.status(), "Saved");
});

test("the file seen holding our buffer while an older write of it is out: refused, that write is no error; landed, the file is looked at again, not taken to hold the older text", async () => {
  for (const ending of ["refused", "landed"]) {
    reset();
    const writes = slowWrites();
    const m = await mount({ disk: "old" });
    await m.click("md-markdown");
    await m.type("one");
    const fired = fire_timers(m.cx, { ms: 700 });
    await flush();
    await m.type("two");
    state.disk.set(FILE, "two"); // somebody wrote what the buffer holds
    await m.touch([FILE]);
    assert.equal(m.view.disk, "two");
    if (ending === "refused") writes[0].land();
    else writes[0].answer(); // ours landed before theirs
    await fired;
    await flush();
    assert.deepEqual([m.view.disk, m.view.saveError, m.view.conflict, m.status()], ["two", null, null, "Saved"], ending);
    await m.save();
    assert.equal(writes.length, 1, `${ending}: nothing more to write`);
  }
});

test("Load theirs drops what was typed and shows the file's text; the autosave that was waiting writes nothing", async () => {
  const m = await mount({ disk: "old\n" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "theirs");
  await m.save();
  assert.equal(m.status(), "Conflict");
  await m.type("mine again");
  const log = m.view.source.log.length;
  await m.click("md-load-theirs");
  assert.deepEqual([m.view.text, m.view.source.value(), m.view.disk], ["theirs", "theirs", "theirs"]);
  assert.deepEqual(m.view.source.log.slice(log).map(([call]) => call).slice(0, 2), ["set_selected_range", "replace"], "an edit of the field, which keeps its scroll");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "theirs", "Cmd+Z brings nothing of what was dropped back");
  await m.click("md-markdown");
  assert.equal(m.view.field.value(), "theirs", "and Reading has it, in the block the caret went to");
  escape(m);
  assert.equal(shownAt(m, 0), "theirs");
  assert.equal(find(m.tree(), "md-banner"), null);
  assert.equal(m.status(), "Saved");
  await m.save();
  await fire_timers(m.cx);
  assert.equal(calls.writeTextFile.length, 1, "only the refused write");
  assert.equal(state.disk.get(FILE), "theirs");
});

test("a refused write where the file now holds our own text is just saved; where it is gone, the file was deleted", async () => {
  const same = await mount({ disk: "old" });
  await same.click("md-markdown");
  state.writeTextFile = async () => { state.disk.set(FILE, "mine"); throw new Error("stale"); };
  await same.type("mine");
  await same.save();
  assert.equal(same.status(), "Saved");
  assert.equal(find(same.tree(), "md-banner"), null);
  assert.equal(same.view.disk, "mine");
  reset();
  const gone = await mount({ disk: "old" });
  await gone.click("md-markdown");
  state.writeTextFile = async () => { state.disk.delete(FILE); throw new Error("stale"); };
  await gone.type("mine");
  await gone.save();
  assert.equal(gone.status(), "Deleted");
  assert.match(gone.banner(), /deleted or moved/);
});

test("a write that fails for its own reason says Not saved with the reason, does not loop, and is tried again on the next edit or cmd-s", async () => {
  state.disk.set(FILE, "old");
  const m = await mount();
  await m.click("md-markdown");
  let refuse = true;
  const real = state.writeTextFile;
  state.writeTextFile = async (...args) => { if (refuse) throw new Error("EACCES: permission denied"); return real(...args); };
  await m.type("mine");
  await m.save();
  assert.equal(m.status(), "Not saved");
  assert.equal(must(m.tree(), "md-status").style.tooltip, "EACCES: permission denied");
  assert.match(m.banner(), /Couldn't save[\s\S]*EACCES/);
  assert.equal(find(m.tree(), "md-keep-mine"), null, "not a conflict");
  await fire_timers(m.cx);
  await fire_timers(m.cx);
  assert.equal(calls.writeTextFile.length, 1, "no retry on its own");
  refuse = false;
  await m.key("cmd-s");
  assert.equal(calls.writeTextFile.length, 2);
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  refuse = true;
  await m.type("mine?");
  await m.save();
  assert.equal(m.status(), "Not saved");
  refuse = false;
  await m.type("mine!!");
  await m.save();
  assert.equal(m.status(), "Saved");
});

test("switching the mode saves what is unsaved first", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("new");
  await m.click("md-markdown");
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "new", expected: "old" }]);
  escape(m);
  assert.equal(shownAt(m, 0), "new", "Reading shows what was typed");
  assert.equal(m.status(), "Saved");
  await fire_timers(m.cx, { ms: 700 });
  assert.equal(calls.writeTextFile.length, 1);
});

test("a mode switch does not write while a conflict or a deletion stands", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "theirs");
  await m.save();
  await m.click("md-markdown");
  assert.equal(calls.writeTextFile.length, 1, "only the refused write");
  assert.equal(m.status(), "Conflict");
});

// The folders watched for the file, leaving out Herdr's own, which each editor watches for keys.json.
const fileWatches = () => calls.watchFolder.filter(dir => dir !== state.appHome);

test("a change on disk with nothing unsaved is shown at once in Reading, and in the source field when it next shows; no write", async () => {
  const m = await mount({ disk: "one\n" });
  assert.deepEqual(fileWatches(), ["/n/docs"], "the folder of the file is watched");
  state.disk.set(FILE, "# two\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.text, m.view.disk], ["# two\n", "# two\n"]);
  assert.equal(shownAt(m, 0), "two");
  assert.equal(m.view.doc.blocks[0].kind, "heading");
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  assert.equal(calls.writeTextFile.length, 0);
  assert.equal(fileWatches().length, 2, "and watched again after each report");
  state.disk.set(FILE, "three");
  await m.touch([FILE]);
  assert.equal(shownAt(m, 0), "three");
  await m.click("md-markdown");
  assert.equal(m.view.source.value(), "three");
});

test("a change on disk while the source shows is set into the field, and its caret stays on the same text, shown", async () => {
  const m = await mount({ disk: "alpha\nbeta\ngamma\n" });
  await m.click("md-markdown");
  const field = m.view.source;
  field.set_selected_range({ start: 8, end: 8 }); // inside "beta", where the user clicked
  const before = field.log.length;
  state.disk.set(FILE, "intro\nalpha\nbeta\ngamma\n");
  await m.touch([FILE]);
  assert.equal(field.value(), "intro\nalpha\nbeta\ngamma\n");
  assert.deepEqual(field.log.slice(before), [["set_selected_range", { start: 0, end: 0 }], ["replace", "intro\n"], ["set_selected_range", { start: 14, end: 14 }], ["replace", ""]], "an edit of the field, never set_value, which would scroll it to the top");
  assert.deepEqual(field.selection, { start: 14, end: 14 }, "the caret moved with its text");
  assert.equal(m.view.text, "intro\nalpha\nbeta\ngamma\n");
  await flush();
  assert.equal(m.view.text, "intro\nalpha\nbeta\ngamma\n", "the change events of that edit are ours");
});

test("Cmd+Z after a disk change shown in the source takes back the user's typing and keeps the agent's line", async () => {
  const m = await mount({ disk: "plan\n" });
  await m.click("md-markdown");
  await m.type("plan!\n");
  await m.save();
  assert.equal(state.disk.get(FILE), "plan!\n");
  state.disk.set(FILE, "plan!\nagent step\n");
  await m.touch([FILE]);
  assert.equal(m.view.source.value(), "plan!\nagent step\n");
  act(m, "mdb-undo");
  await flush();
  await m.save();
  assert.equal(m.view.source.value(), "plan\nagent step\n");
  assert.equal(state.disk.get(FILE), "plan\nagent step\n");
  assert.deepEqual(calls.writeTextFile.map(w => w.expected), ["plan\n", "plan!\nagent step\n"], "the undo is saved over the agent's text");
});

test("without the key table the field keeps its own Cmd+Z: a disk change goes in by set_value, so that undo cannot take it back", async () => {
  delete globalThis[INSTALLED];
  state.disk.set(FILE, "plan\n");
  const cx = makeCx(), commands = [], watching = [];
  cx.settle = flush;
  cx.bind_keys = () => { throw new Error("unknown context"); };
  state.nextCommand = () => new Promise(done => commands.push(done));
  state.watchFolder = () => new Promise(done => watching.push(done));
  const view = new Editor();
  view.init({ file: FILE }, cx);
  await flush();
  fire(must(view.render(cx), "md-markdown"), "on_click", {}, cx);
  view.source.edit("plan!\n", cx);
  await fire_timers(cx, { ms: 700 });
  state.disk.set(FILE, "plan!\nagent step\n");
  const before = view.source.log.length;
  watching.shift()([FILE]);
  await flush();
  assert.ok(view.source.log.slice(before).some(([call, text]) => call === "set_value" && text === "plan!\nagent step\n"), "the disk text goes in by set_value");
  view.source.undo(cx);
  await flush();
  await fire_timers(cx, { ms: 700 });
  assert.equal(view.source.value(), "plan!\nagent step\n");
  assert.equal(state.disk.get(FILE), "plan!\nagent step\n");
  assert.equal(calls.writeTextFile.length, 1, "only the user's own save");
  delete globalThis[INSTALLED];
});

test("a selection made in the source with no event reaching the mod (a drag) stays on its text across a disk change", async () => {
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  const field = m.view.source;
  field.select(7, 9); // "et"
  state.disk.set(FILE, "intro\nalpha\nbeta\n");
  await m.touch([FILE]);
  assert.equal(field.value(), "intro\nalpha\nbeta\n");
  assert.deepEqual(field.selection, { start: 13, end: 15 }, "still \"et\"");
});

test("the watcher's paths: the file, a folder above it or a root path are ours; other files in the folder are not", async () => {
  const m = await mount({ disk: "x" });
  const reads = () => calls.readTextFile.length;
  const base = reads();
  await m.touch(["/n/docs/other.md", "/n/docs/sub/deep.md", "/n/docs/note.md.swp"]);
  assert.equal(reads(), base, "other files do not make us read");
  for (const [i, paths] of [[1, ["/n/docs/note.md"]], [2, ["/n/docs"]], [3, ["/n"]], [4, ["/"]], [5, ["/n/docs/other.md", "/n/docs/note.md"]], [6, ["/private/n/docs/note.md"]]]) {
    await m.touch(paths);
    assert.equal(reads(), base + i, `${paths}`);
  }
});

test("a change on disk while there are unsaved edits is a conflict that keeps the buffer; the banner follows the file", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "theirs");
  await m.touch([FILE]);
  assert.equal(m.status(), "Conflict");
  assert.match(m.banner(), /Changed on disk/);
  assert.deepEqual([m.view.text, m.view.source.value(), m.view.conflict], ["mine", "mine", "theirs"]);
  assert.equal(calls.writeTextFile.length, 0, "found by looking, nothing written");
  state.disk.set(FILE, "theirs, edited");
  await m.touch([FILE]);
  assert.equal(m.view.conflict, "theirs, edited", "the newest text of theirs is the one offered");
  await m.click("md-load-theirs");
  assert.deepEqual([m.view.text, m.view.source.value()], ["theirs, edited", "theirs, edited"]);
  assert.equal(m.status(), "Saved");
});

test("an empty file on disk is a change like any other (empty is not 'nothing')", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "");
  await m.touch([FILE]);
  assert.equal(m.view.conflict, "");
  assert.equal(m.status(), "Conflict");
  await m.click("md-load-theirs");
  assert.equal(m.view.text, "");
  assert.equal(m.status(), "Saved");
});

test("a conflict goes away when the file goes back to what we had, and the unsaved text is saved after all", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("mine");
  state.disk.set(FILE, "theirs");
  await m.touch([FILE]);
  assert.equal(m.status(), "Conflict");
  await m.save(); // the autosave comes due during the conflict and does nothing
  assert.equal(calls.writeTextFile.length, 0);
  state.disk.set(FILE, "old");
  await m.touch([FILE]);
  assert.equal(m.status(), "Unsaved");
  assert.equal(find(m.tree(), "md-banner"), null);
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "mine", expected: "old" }]);
});

test("somebody saving the very text we have is no conflict", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("same");
  state.disk.set(FILE, "same");
  await m.touch([FILE]);
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  await m.save();
  assert.equal(calls.writeTextFile.length, 0);
});

test("the file changing while our own write is in flight (watcher sees saving === now) is our write: no conflict, no reload", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("new");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.equal(writes.length, 1);
  state.disk.set(FILE, "new"); // the write has landed; its answer is not back yet
  const reads = calls.readTextFile.length;
  await m.touch([FILE]);
  assert.equal(calls.readTextFile.length, reads + 1, "the watcher made us look");
  assert.deepEqual([m.view.conflict, m.view.text, m.status()], [null, "new", "Saving…"]);
  assert.equal(find(m.tree(), "md-banner"), null);
  writes[0].answer();
  await fired;
  await flush();
  assert.deepEqual([m.view.conflict, m.view.text, m.view.disk, m.status()], [null, "new", "new", "Saved"]);
  assert.equal(calls.writeTextFile.length, 1);
});

test("our write landing while more is being typed: the watcher sees the text being saved, which is ours, not a conflict", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("new");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  await m.type("new, and more"); // the buffer has moved on from what is being written
  state.disk.set(FILE, "new");
  await m.touch([FILE]);
  assert.deepEqual([m.view.conflict, m.view.text, m.status()], [null, "new, and more", "Saving…"]);
  assert.equal(find(m.tree(), "md-banner"), null);
  writes[0].answer();
  await fired;
  await flush();
  assert.equal(m.status(), "Unsaved", "the rest is still to be saved");
  await m.save();
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "new, and more", expected: "new" });
});

test("a look at the file that began before our write finished, and answers with the older text, is thrown away and repeated", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("new");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  const reads = [];
  state.readTextFile = () => new Promise(done => reads.push(done));
  const watched = m.touch([FILE]); // a look begins while the write is still going
  await flush();
  assert.equal(reads.length, 1);
  state.disk.set(FILE, "new");
  writes[0].answer(); // the write finishes while the look is out
  await fired;
  await flush();
  reads[0]("old"); // ...and the look answers with what the file held before it
  await flush();
  assert.equal(reads.length, 2, "it looked again instead of believing the old answer");
  reads[1]("new");
  await watched;
  await flush();
  assert.deepEqual([m.view.text, m.view.source.value(), m.view.disk, m.view.conflict, m.status()], ["new", "new", "new", null, "Saved"]);
});

test("looks are one at a time: a report during a look makes one more look after it", async () => {
  const m = await mount({ disk: "a" });
  const answers = [];
  state.readTextFile = () => new Promise(done => answers.push(done));
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 900, height: 600 }, m.cx);
  const base = answers.length;
  await m.touch([FILE]);
  await m.touch([FILE]);
  await m.touch([FILE]);
  assert.equal(answers.length - base, 1, "one look is out");
  answers[base]("b");
  await flush();
  assert.equal(answers.length - base, 2, "and one more came of the reports meanwhile");
  answers[base + 1]("c");
  await flush();
  assert.equal(m.view.text, "c");
  assert.equal(answers.length - base, 2);
});

test("a file deleted on disk shows the banner; nothing is written until Save again, which recreates it with the buffer", async () => {
  const m = await mount({ disk: "keep me" });
  state.disk.delete(FILE);
  await m.touch([FILE]);
  assert.equal(m.status(), "Deleted");
  assert.match(m.banner(), /This file was deleted or moved/);
  assert.ok(find(m.tree(), "md-save-again"));
  assert.equal(find(m.tree(), "md-keep-mine"), null);
  assert.equal(m.view.text, "keep me", "what is shown stays");
  await m.click("md-markdown");
  await m.type("keep me!");
  await m.save();
  await m.key("cmd-s");
  assert.equal(calls.writeTextFile.length, 0, "the file is not made again behind the person's back");
  await m.click("md-save-again");
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "keep me!", expected: null }]);
  assert.equal(state.disk.get(FILE), "keep me!");
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  await m.type("more");
  await m.save();
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "more", expected: "keep me!" });
});

test("Save again over a file that came back meanwhile is a conflict, not an overwrite", async () => {
  const m = await mount({ disk: "old" });
  state.disk.delete(FILE);
  await m.touch([FILE]);
  state.disk.set(FILE, "someone's new file"); // back, and we have not looked yet
  await m.click("md-save-again");
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "old", expected: null }]);
  assert.equal(state.disk.get(FILE), "someone's new file");
  assert.equal(m.status(), "Conflict");
  assert.ok(find(m.tree(), "md-keep-mine"));
  assert.equal(find(m.tree(), "md-save-again"), null);
});

test("Save again that cannot create the file says why and stays Deleted", async () => {
  const m = await mount({ disk: "old" });
  state.disk.delete(FILE);
  await m.touch([FILE]);
  state.writeTextFile = async () => { throw new Error("No such file or directory"); };
  await m.click("md-save-again");
  assert.equal(m.status(), "Deleted");
  assert.match(m.banner(), /Couldn't save it again: No such file or directory/);
  assert.ok(find(m.tree(), "md-save-again"));
});

test("a file that comes back: the banner goes and a clean buffer shows the new text; unsaved text waits for its autosave", async () => {
  const clean = await mount({ disk: "old" });
  state.disk.delete(FILE);
  await clean.touch([FILE]);
  assert.equal(clean.status(), "Deleted");
  state.disk.set(FILE, "back again");
  await clean.touch([FILE]);
  assert.equal(clean.status(), "Saved");
  assert.equal(clean.view.text, "back again");
  assert.equal(find(clean.tree(), "md-banner"), null);

  reset();
  const dirty = await mount({ disk: "old" });
  await dirty.click("md-markdown");
  await dirty.type("mine");
  state.disk.delete(FILE);
  await dirty.touch([FILE]);
  assert.equal(dirty.status(), "Deleted");
  await dirty.save(); // the autosave comes due while it is gone and does nothing
  assert.equal(calls.writeTextFile.length, 0);
  state.disk.set(FILE, "old"); // back as it was
  await dirty.touch([FILE]);
  assert.equal(dirty.status(), "Unsaved");
  await dirty.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "mine", expected: "old" }]);
  assert.equal(dirty.status(), "Saved");

  reset();
  const other = await mount({ disk: "old" });
  await other.click("md-markdown");
  await other.type("mine");
  state.disk.delete(FILE);
  await other.touch([FILE]);
  state.disk.set(FILE, "different");
  await other.touch([FILE]);
  assert.equal(other.status(), "Conflict", "back with other text while we have edits");
});

test("a failed look (the read rejects) changes nothing", async () => {
  const m = await mount({ disk: "x" });
  state.readTextFile = async () => { throw new Error("EIO"); };
  await m.touch([FILE]);
  assert.equal(m.status(), "Saved");
  assert.equal(find(m.tree(), "md-banner"), null);
  assert.equal(m.view.text, "x");
});

test("when watching fails the file is looked at every 4 s instead; a poll that finds nothing redraws nothing", async () => {
  state.disk.set(FILE, "one");
  state.watchFolder = () => Promise.reject(new Error("too many directories"));
  state.nextCommand = () => new Promise(() => {});
  const cx = makeCx();
  cx.settle = flush;
  const view = new Editor();
  view.init({ file: FILE }, cx);
  await flush();
  assert.equal(fileWatches().length, 1, "asked once, not in a loop");
  const polls = cx.timers.filter(t => !t.once);
  assert.deepEqual(polls.map(t => t.ms), [4000]);
  const before = cx.notified;
  polls[0].fn(cx);
  await flush();
  assert.equal(cx.notified, before, "nothing changed, nothing drawn");
  state.disk.set(FILE, "two");
  polls[0].fn(cx);
  await flush();
  assert.equal(view.text, "two");
  assert.ok(cx.notified > before);
});

test("a file straight in the home folder (or /) is polled, not watched", async () => {
  for (const file of ["/home/user/todo.md", "/todo.md"]) {
    reset();
    state.disk.set(file, "x");
    const m = await mount({ file });
    assert.equal(fileWatches().length, 0, file);
    assert.deepEqual(m.cx.timers.filter(t => !t.once).map(t => t.ms), [4000]);
  }
});

const hideWindow = () => { state.window = { ...state.window, visible: false }; };
const showWindow = () => { state.window = { ...state.window, visible: true }; };

test("while Herdr's window is hidden the poll reads nothing, here or on another machine; the first draw back looks at once, and only once", async () => {
  for (const [file, machine, ms] of [["/home/user/todo.md", null, 4000], [FILE, "devbox", 5000]]) {
    reset();
    state.disk.set(file, "one\n");
    const m = await mount({ file, machine });
    const poll = m.cx.timers.find(t => !t.once);
    assert.equal(poll.ms, ms);
    hideWindow();
    state.disk.set(file, "two\n");
    const reads = calls.readTextFile.length;
    for (let tick = 0; tick < (5 * 60 * 1000) / ms; tick++) poll.fn(m.cx);
    await flush();
    assert.equal(calls.readTextFile.length, reads, `${file}: five minutes hidden, no read`);
    assert.equal(m.view.text, "one\n");
    m.tree();
    await flush();
    assert.equal(calls.readTextFile.length, reads, `${file}: a draw while still hidden reads nothing`);
    showWindow();
    m.tree();
    await flush();
    assert.equal(m.view.text, "two\n", `${file}: the first draw back`);
    m.tree();
    await flush();
    assert.equal(calls.readTextFile.length, reads + 1, `${file}: one read, not one per draw`);
    poll.fn(m.cx);
    await flush();
    assert.equal(calls.readTextFile.length, reads + 2, `${file}: shown, the poll reads again`);
  }
});

test("a change the folder watch reports while the window is hidden is read on the first draw back, not before", async () => {
  const m = await mount({ disk: "one\n" });
  hideWindow();
  state.disk.set(FILE, "two\n");
  const reads = calls.readTextFile.length;
  await m.touch([FILE]);
  assert.deepEqual([calls.readTextFile.length, m.view.text], [reads, "one\n"]);
  assert.equal(fileWatches().length, 2, "the folder is still watched");
  showWindow();
  m.tree();
  await flush();
  assert.deepEqual([calls.readTextFile.length, m.view.text], [reads + 1, "two\n"]);
});

test("with no window (herdr-app check) the poll reads as it always did", async () => {
  state.disk.set("/home/user/todo.md", "one\n");
  const m = await mount({ file: "/home/user/todo.md" });
  state.window = null;
  state.disk.set("/home/user/todo.md", "two\n");
  m.cx.timers.find(t => !t.once).fn(m.cx);
  await flush();
  assert.equal(m.view.text, "two\n");
});

test("a file on another machine opens in the state it was last in, with its source in a field to type in; the footer names the machine and says Saved", async () => {
  const box = devbox("remote text\n");
  state.shared["potion.modes"] = { [fileKey("devbox", box.file)]: "markdown" };
  const m = await onDevbox(box);
  assert.equal(m.view.mode, "markdown");
  const t = m.tree();
  assert.equal(all(must(t, "md-source"), n => n.kind === "textarea")[0]?.state, m.view.source);
  assert.equal(all(t, n => n.kind === "editor").length, 0, "no read-only viewer");
  assert.equal(m.view.source.focused, true);
  assert.equal(m.status(), "Saved");
  assert.ok(textOf(must(t, "md-footer")).includes(`devbox:${box.file}`));
  assert.doesNotMatch(textOf(t), /Read-only/);
  assert.doesNotMatch(textOf(must(t, "md-toolbar")), /devbox/, "the place is in the footer, not the toolbar");
  audit(t);
  m.view.source.focused = false;
  await m.send("focus");
  assert.equal(m.view.source.focused, true, "potion.focus gives the source the keyboard");
});

test("a file on another machine remembers its state under its machine, and Markdown gives the source the keyboard", async () => {
  const box = devbox("remote text\n");
  const m = await onDevbox(box);
  assert.equal(m.view.mode, "reading");
  await m.send("markdown");
  assert.deepEqual(state.shared["potion.modes"], { [fileKey("devbox", box.file)]: "markdown" });
  assert.equal(m.view.source.focused, true);
});

test("a file on another machine is read there and polled every 5 s: no folder of that machine is watched, Herdr's own is for keys.json", async () => {
  const box = devbox("remote text\n");
  const m = await onDevbox(box);
  assert.deepEqual(calls.readTextFile[0], { path: box.file, options: { on: "devbox" } });
  assert.deepEqual(calls.watchFolder, [state.appHome]);
  assert.deepEqual(m.cx.timers.filter(t => !t.once).map(t => t.ms), [5000]);
});

test("typing on the page of a note on another machine saves it there once typing pauses for a second, over the text last read, and nothing on this computer", async () => {
  const box = devbox("Hello\n\nBye\n");
  const m = await onDevbox(box, { 0: 24, 1: 24 });
  await openBlock(m, 0, 5);
  typed(m, " there");
  await fire_timers(m.cx, { ms: 700 });
  await box.settle();
  assert.deepEqual([box.cat(), box.asked], ["Hello\n\nBye\n", []], "the local pause is not long enough");
  await pauseThere(m, box);
  assert.equal(box.cat(), "Hello there\n\nBye\n");
  assert.deepEqual(box.asked, ["once"]);
  assert.equal(calls.writeTextFile.length, 0);
  assert.equal(m.status(), "Saved");
});

test("a task ticked on a note on another machine is saved there at once", async () => {
  const box = devbox("remote text\n\n- [ ] a task\n");
  const m = await onDevbox(box, { 0: 24, 1: 30 });
  assert.equal(must(m.tree(), `md-task-${keyAt(m, 1)}`).style.cursor_pointer, true);
  await clickAt(m, { x: 92 + 12, y: 28 + 24 + 14 + 12 });
  await box.settle();
  assert.equal(box.cat(), "remote text\n\n- [x] a task\n");
});

test("a table cell typed in on a note on another machine is saved there", async () => {
  const box = devbox(CELLS_DOC);
  const m = await onDevbox(box, CELLS_SIZES);
  const cell = await pressCell(m, keyAt(m, 1), 1, 1, 2);
  cell.type("3", m.cx);
  await pauseThere(m, box);
  assert.equal(box.cat(), CELLS_DOC.replace("| 12 |", "| 123 |"));
});

test("the Markdown source of a note on another machine is saved there once typing pauses", async () => {
  const box = devbox("old\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("new words\n");
  await pauseThere(m, box);
  assert.equal(box.cat(), "new words\n");
});

test("a note on another machine keeps its byte order mark and CRLF line ends when saved there", async () => {
  const box = devbox(`${BOM}# Plan\r\n\r\nfirst step\r\n`);
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("# Plan\n\nfirst step\nsecond\n");
  await pauseThere(m, box);
  assert.equal(box.cat(), `${BOM}# Plan\r\n\r\nfirst step\r\nsecond\r\n`);
});

test("one save at a time there: typing while a save is out starts no second one, and the one save after it carries the newest text", async () => {
  const box = devbox("Hello\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  box.holding = true;
  await m.type("Hello one\n");
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  assert.deepEqual(box.asked, ["once"]);
  await m.type("Hello one two\n");
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  await m.key("cmd-s");
  assert.deepEqual(box.asked, ["once"], "no second save while one is out");
  assert.equal(m.status(), "Saving…");
  await box.release();
  assert.deepEqual([box.cat(), m.status()], ["Hello one\n", "Unsaved"]);
  box.holding = false;
  await pauseThere(m, box);
  assert.equal(box.cat(), "Hello one two\n");
  assert.deepEqual(box.asked, ["once", "once"]);
});

test("a note near the 1 MiB limit is saved there in pieces; typing meanwhile starts no second save and loses no key", async () => {
  const big = `${"x".repeat(99)}\n`.repeat(9000);
  const box = devbox(big);
  state.shared["potion.modes"] = { [fileKey("devbox", box.file)]: "markdown" };
  const m = await onDevbox(box);
  box.holding = true;
  await m.type(`start\n${big}`);
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  await box.release();
  await box.release();
  await m.type(`start\n${big}end\n`);
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  while (box.waiting.length) await box.release();
  assert.deepEqual(box.asked, ["look", ...Array(30).fill("part"), "done"], "one save of 31 pieces, nothing else");
  assert.equal(box.cat(), `start\n${big}`);
  box.holding = false;
  await pauseThere(m, box);
  assert.equal(box.cat(), `start\n${big}end\n`);
});

test("a save refused there because the file changed is the Changed on disk question, and Keep mine saves over it there", async () => {
  const box = devbox("one\n\ntwo\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("one mine\n\ntwo\n");
  box.put("one theirs\n\ntwo\n");
  await pauseThere(m, box);
  assert.equal(m.status(), "Conflict");
  assert.match(m.banner(), /^Changed on disk/);
  assert.equal(box.cat(), "one theirs\n\ntwo\n");
  await m.click("md-keep-mine");
  await box.settle();
  assert.deepEqual([box.cat(), m.status()], ["one mine\n\ntwo\n", "Saved"]);
});

test("Load theirs on a note on another machine takes the text there and writes nothing", async () => {
  const box = devbox("one\n\ntwo\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("one mine\n\ntwo\n");
  box.put("one theirs\n\ntwo\n");
  await pauseThere(m, box);
  const asked = box.asked.length;
  await m.click("md-load-theirs");
  await pauseThere(m, box);
  assert.deepEqual([m.view.text, box.cat(), m.status()], ["one theirs\n\ntwo\n", "one theirs\n\ntwo\n", "Saved"]);
  assert.equal(box.asked.length, asked);
});

test("a save that can't reach the machine is named in the footer and the banner, the text stays unsaved, and a save once it is back goes through", async () => {
  const box = devbox("old\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  box.down = true;
  await m.type("typed offline\n");
  await pauseThere(m, box);
  assert.equal(m.status(), "Not saved on devbox");
  assert.equal(must(m.tree(), "md-status").style.tooltip, "devbox is unreachable");
  assert.equal(m.banner(), "Couldn't save on devbox devbox is unreachable");
  assert.deepEqual([m.view.text, box.cat()], ["typed offline\n", "old\n"]);
  box.down = false;
  await m.type("typed offline, then online\n");
  await pauseThere(m, box);
  assert.deepEqual([box.cat(), m.status(), m.banner()], ["typed offline, then online\n", "Saved", ""]);
});

test("closing the pane less than a pause after typing saves there at once, in one call", async () => {
  const box = devbox("old\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("typed just now\n");
  const closing = m.view.close(m.cx);
  assert.deepEqual(box.asked, ["once"], "begun at once, not after the pause");
  await closing;
  await box.settle();
  assert.equal(box.cat(), "typed just now\n");
  assert.deepEqual(box.asked, ["once"]);
});

test("closing while a save is out there: the close's try over that save's text is refused, its try over the old text lands, and the late save writes nothing over it", async () => {
  const box = devbox("old\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  box.holding = true;
  await m.type("one\n");
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  await m.type("two\n");
  const closing = m.view.close(m.cx);
  assert.deepEqual(box.asked, ["once", "once"], "the save out, and the close's at once");
  await box.release(1);
  assert.deepEqual([box.asked, box.cat()], [["once", "once", "once"], "old\n"], "refused: the save out had not landed");
  await box.release(1);
  await closing;
  assert.equal(box.cat(), "two\n");
  await box.release(0);
  assert.equal(box.cat(), "two\n", "the save out finds the file moved on");
  assert.equal(box.asked.length, 3);
});

test("closing while a save is out there writes nothing over a change made there meanwhile", async () => {
  const box = devbox("old\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  box.holding = true;
  await m.type("one\n");
  await fire_timers(m.cx, { ms: REMOTE_PAUSE });
  await m.type("two\n");
  box.put("theirs\n");
  const closing = m.view.close(m.cx);
  await box.release(1);
  await box.release(1);
  await closing;
  await box.release(0);
  assert.equal(box.cat(), "theirs\n");
  assert.equal(box.asked.length, 3);
});

test("the poll merges a change made there into unsaved text clear of it, and then saves both there", async () => {
  const box = devbox("one\n\ntwo\n\nthree\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("one mine\n\ntwo\n\nthree\n");
  box.put("one\n\ntwo\n\nthree theirs\n");
  await pollTick(m, box);
  assert.deepEqual([m.view.text, m.view.source.value()], ["one mine\n\ntwo\n\nthree theirs\n", "one mine\n\ntwo\n\nthree theirs\n"]);
  assert.equal(m.view.conflict, null);
  await pauseThere(m, box);
  assert.equal(box.cat(), "one mine\n\ntwo\n\nthree theirs\n");
});

test("the poll asks when a change made there touches the unsaved text, and nothing is written there", async () => {
  const box = devbox("one\n\ntwo\n");
  const m = await onDevbox(box);
  await m.click("md-markdown");
  await m.type("one mine\n\ntwo\n");
  box.put("one theirs\n\ntwo\n");
  await pollTick(m, box);
  await pauseThere(m, box);
  assert.match(m.banner(), /^Changed on disk/);
  assert.deepEqual([box.cat(), box.asked], ["one theirs\n\ntwo\n", []]);
});

test("a note deleted on its machine gets the banner, and Save again writes it back there", async () => {
  const box = devbox("kept\n");
  const m = await onDevbox(box);
  unlinkSync(box.file);
  await pollTick(m, box);
  assert.equal(m.status(), "Deleted");
  assert.equal(m.banner(), "This file was deleted or moved What is here is not saved anywhere else. Save again");
  await m.click("md-save-again");
  await box.settle();
  assert.deepEqual([box.cat(), m.status(), m.banner()], ["kept\n", "Saved", ""]);
});

test("an empty note on another machine opens with a paragraph to type in, and what is typed is saved there", async () => {
  const box = devbox("");
  const m = await onDevbox(box);
  assert.ok(m.view.activeKey && m.view.pending);
  assert.equal(find(m.tree(), "md-note-empty"), null);
  m.view.field.type("H", m.cx);
  await pauseThere(m, box);
  assert.equal(box.cat(), "H");
});

test("a page that can't be edited and holds nothing says the note is empty", async () => {
  const m = await mount({ disk: "x" });
  m.view.locked = "Read-only: unusual characters";
  state.disk.set(FILE, "");
  await m.touch([FILE]);
  const note = must(m.tree(), "md-note-empty");
  assert.match(textOf(note), /This note is empty/);
  assert.deepEqual([note.style.text_color, note.style.items_center, note.style.justify_center], ["muted", true, true]);
  assert.equal(find(m.tree(), "md-start"), null);
});

test("close() writes what is unsaved, over the text the file had", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("typed just now");
  await m.view.close(m.cx);
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "typed just now", expected: "old" }]);
  assert.equal(state.disk.get(FILE), "typed just now");
});

test("close() writes nothing when nothing is unsaved, or while a conflict or a deletion stands; a write it makes that is refused is not tried again", async () => {
  const clean = await mount({ disk: "old" });
  await clean.view.close(clean.cx);
  assert.equal(calls.writeTextFile.length, 0);

  reset();
  const conflict = await mount({ disk: "old" });
  await conflict.click("md-markdown");
  await conflict.type("mine");
  state.disk.set(FILE, "theirs");
  await conflict.touch([FILE]);
  await conflict.view.close(conflict.cx);
  assert.equal(calls.writeTextFile.length, 0);
  assert.equal(state.disk.get(FILE), "theirs");

  reset();
  const gone = await mount({ disk: "old" });
  await gone.click("md-markdown");
  await gone.type("mine");
  state.disk.delete(FILE);
  await gone.touch([FILE]);
  await gone.view.close(gone.cx);
  assert.equal(calls.writeTextFile.length, 0);
  assert.equal(state.disk.has(FILE), false);

  reset();
  const stale = await mount({ disk: "old" });
  await stale.click("md-markdown");
  await stale.type("mine");
  state.disk.set(FILE, "theirs");
  await stale.view.close(stale.cx); // nobody has looked yet: the write is refused, and that is all
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "mine", expected: "old" }], "one write: a second would be the same");
  assert.equal(state.disk.get(FILE), "theirs");
});

test("close() does not wait for a write in flight: it writes the newest text at once, over the text that write carries", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("one");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.equal(writes.length, 1);
  await m.type("two");
  const closing = m.view.close(m.cx);
  await flush();
  assert.equal(writes.length, 2, "the write in flight is still out, and the last one is already on its way");
  assert.deepEqual([writes[1].text, writes[1].expected], ["two", "one"]);
  writes[0].land();
  writes[1].land();
  await closing;
  await fired;
  await flush();
  assert.equal(state.disk.get(FILE), "two");
  assert.equal(writes.length, 2, "nothing more, and no save after the close");
});

test("close(): when the write in flight has not landed, the last write is refused and goes once more over the old text; never a third", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("one");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  await m.type("two");
  const closing = m.view.close(m.cx);
  await flush();
  assert.deepEqual([writes[1].text, writes[1].expected], ["two", "one"]);
  writes[1].fail(new Error("stale")); // the file still has "old"
  await flush();
  assert.equal(writes.length, 3);
  assert.deepEqual([writes[2].text, writes[2].expected], ["two", "old"]);
  writes[2].land();
  await closing;
  assert.equal(state.disk.get(FILE), "two");
  writes[0].land(); // refused: the file moved on
  await fired;
  await flush();
  assert.equal(state.disk.get(FILE), "two", "the late write overwrote nothing");
  assert.equal(writes.length, 3);

  reset();
  const refused = slowWrites();
  const n = await mount({ disk: "old" });
  await n.click("md-markdown");
  await n.type("one");
  const fired2 = fire_timers(n.cx, { ms: 700 });
  await flush();
  await n.type("two");
  const closing2 = n.view.close(n.cx);
  await flush();
  refused[1].fail(new Error("stale"));
  await flush();
  refused[2].fail(new Error("stale"));
  await closing2; // does not hang and does not throw
  assert.equal(refused.length, 3, "two writes from the close, at most");
  refused[0].land();
  await fired2;
});

test("after close() nothing runs: the waiting save, the watcher, the polls and the commands all stop", async () => {
  const m = await mount({ disk: "old" });
  await m.click("md-markdown");
  await m.type("new");
  assert.ok(m.cx.timers.some(t => t.ms === 700 && !t.cancelled), "a save is waiting");
  await m.view.close(m.cx);
  const saves = m.cx.timers.filter(t => t.ms === 700);
  assert.ok(saves.length > 0 && saves.every(t => t.cancelled), "the waiting save is cancelled, not left to fire");
  const writes = calls.writeTextFile.length, reads = calls.readTextFile.length;
  assert.equal(writes, 1);
  await fire_timers(m.cx);
  state.disk.set(FILE, "elsewhere");
  await m.touch([FILE]);
  await m.send("toggle");
  assert.equal(calls.writeTextFile.length, writes);
  assert.equal(calls.readTextFile.length, reads);
  assert.equal(m.view.mode, "markdown");
  assert.equal(owners.has(m.view.id), false, "the nested views no longer find it");
  await m.view.close(m.cx);
  assert.equal(calls.writeTextFile.length, writes, "a second close does nothing");
});

test("after close() the poll of a file on another machine is cancelled, and a tick already due reads nothing", async () => {
  const m = await mount({ machine: "devbox", disk: "remote\n" });
  const [poll] = m.cx.timers.filter(t => !t.once);
  assert.equal(poll.cancelled, undefined, "polling while open");
  await m.view.close(m.cx);
  assert.equal(poll.cancelled, true);
  const reads = calls.readTextFile.length;
  poll.fn(m.cx);
  await flush();
  assert.equal(calls.readTextFile.length, reads);
});

test("a read that was out when the tab closed is ignored when it answers", async () => {
  let answer;
  state.readTextFile = () => new Promise(done => { answer = done; });
  const m = await mount();
  await m.view.close(m.cx);
  answer("late");
  await flush();
  assert.equal(m.view.loaded, false);
  assert.equal(m.view.text, "");
});

// A table kept as source (a row with more cells than its header) still draws a TextView, whose link clicks the editor
// takes.
const CELL_LINK = "| [a](b) |\n|---|\n| c | d |\n";

test("links: web pages go to the browser, markdown files open beside this pane, other files say so, anchors do nothing", async () => {
  state.exec = async () => ({ code: 0, stdout: "", stderr: "" }); // the mail link below goes to `open`
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb2", "note.md")] })];
  state.panes = [mdPaneOf("tb2")];
  farFocus("tb2");
  const m = await mount({ disk: CELL_LINK });
  const view = () => viewAt(m, 0);
  const go = url => fire(view(), "on_link_click", url, m.cx);
  go("https://example.com/x?y=1#z");
  go("HTTP://example.com/upper");
  go("mailto:a@b.co");
  await flush();
  assert.deepEqual(m.cx.opened, ["https://example.com/x?y=1#z", "HTTP://example.com/upper"], "the browser opens web pages only");
  const splits = () => calls.run.filter(([n]) => n === "pane.split");
  go("other.md");
  await flush();
  assert.deepEqual(splits().at(-1), split("p-tb2", "/n/docs/other.md"), "relative to this file, to the right of this pane");
  go("../up/It%20Is.md#part");
  await flush();
  assert.deepEqual(splits().at(-1)[1].props, { file: "/n/up/It Is.md", machine: null });
  go("file:///abs/path.markdown");
  await flush();
  assert.equal(splits().at(-1)[1].props.file, "/abs/path.markdown");
  assert.equal(calls.run.every(([n]) => n === "pane.split"), true, "never a tab");
  const before = [m.cx.opened.length, splits().length];
  go("#section");
  go("javascript:alert(1)");
  go("");
  assert.deepEqual([m.cx.opened.length, splits().length, calls.notify.length], [...before, 0]);
  go("../img/diagram.png");
  assert.deepEqual(calls.notify, [{ title: "Can't open diagram.png here", level: "info" }]);
  go("https://example.com/");
  assert.equal(m.cx.opened.length, 3);
});

test("a link opens beside the pane this copy is drawn in, even when another pane of the tab has the focus", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1")];
  farFocus("tb1", "p1");
  const m = await mount({ disk: CELL_LINK });
  fire(viewAt(m, 0), "on_link_click", "other.md", m.cx);
  await flush();
  assert.deepEqual(calls.run, [split("pa", "/n/docs/other.md")]);
});

test("a link opens in the tab's newest corner, as read from herdr-core, not just right of this pane", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1")];
  farFocus("tb1", "p1");
  const tree = { type: "row", id: "tb1", children: [{ type: "block", id: "p1" }, { type: "block", id: "pa" }] };
  const core = `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { version: 1, value: { spaces: [{ id: "s1", tabs: [{ id: "tb1", root: tree }] }] } } })}\n`;
  state.exec = async (command, args) => (args?.[1]?.includes("hc connect") ? { code: 0, stdout: core, stderr: "" } : { code: 1, stdout: "", stderr: "" });
  const m = await mount({ disk: CELL_LINK });
  fire(viewAt(m, 0), "on_link_click", "other.md", m.cx);
  await flush();
  assert.deepEqual(calls.run, [["pane.split", { direction: "down", pane: "pa", mod: "potion", props: { file: "/n/docs/other.md", machine: null } }]]);
});

test("a link to a file that another pane of the tab already shows moves the focus there", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  state.shared[PANES] = { pb: fileKey(null, "/n/docs/other.md") };
  farFocus("tb1", "p1");
  const m = await mount({ disk: CELL_LINK });
  fire(viewAt(m, 0), "on_link_click", "other.md", m.cx);
  await flush();
  assert.deepEqual(calls.run, [["pane.focus", { pane: "pb" }]]);
});

test("a link before the copy knows its pane opens beside the focused pane", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  farFocus("tb1", "p1");
  const m = await mount({ disk: CELL_LINK });
  fire(viewAt(m, 0), "on_link_click", "other.md", m.cx);
  await flush();
  assert.equal(m.view.claimed, null, "two Markdown panes that nobody has filed yet");
  assert.deepEqual(calls.run, [split("p1", "/n/docs/other.md")]);
});

test("a link with no pane to open beside opens a tab, in the space being looked at", async () => {
  const m = await mount({ disk: CELL_LINK });
  fire(viewAt(m, 0), "on_link_click", "next.md", m.cx);
  await flush();
  assert.deepEqual(calls.run, [["tab.new", { name: "next.md", mod: "potion", props: { file: "/n/docs/next.md", machine: null } }]], "no space when none is focused");
  calls.run.length = 0;
  state.focused = { space: "s7", tab: "t", pane: null, terminal: null, shown: null, agent: null, cwd: null };
  fire(viewAt(m, 0), "on_link_click", "next.md", m.cx);
  await flush();
  assert.deepEqual(calls.run.map(c => [c[0], c[1].space]), [["tab.new", "s7"]]);
});

test("a mail link goes to the computer's opener, not to cx.open_url: open on macOS, xdg-open elsewhere, always on this computer", async () => {
  const asked = [];
  state.exec = async (command, args, options) => { asked.push({ command, args, options }); return { code: 0, stdout: "", stderr: "" }; };
  state.disk.set(FILE, CELL_LINK);
  const m = await mount({ machine: "devbox" }); // the file is on another machine; the mail program is here
  fire(viewAt(m, 0), "on_link_click", "mailto:a@b.co?subject=Hi%20there", m.cx);
  await flush();
  assert.deepEqual(asked, [{ command: "open", args: ["mailto:a@b.co?subject=Hi%20there"], options: undefined }]);
  assert.deepEqual([m.cx.opened, calls.notify], [[], []]);
  state.window = { ...state.window, platform: "linux" };
  fire(viewAt(m, 0), "on_link_click", "mailto:x@y.zz", m.cx);
  await flush();
  assert.deepEqual(asked.at(-1), { command: "xdg-open", args: ["mailto:x@y.zz"], options: undefined });
  state.window = null;
  fire(viewAt(m, 0), "on_link_click", "mailto:x@y.zz", m.cx);
  await flush();
  assert.equal(asked.at(-1).command, "xdg-open", "no window info: not macOS");
});

test("a mail link that cannot be opened (no opener, or it fails) says so", async () => {
  const m = await mount({ disk: CELL_LINK });
  const go = () => fire(viewAt(m, 0), "on_link_click", "mailto:a@b.co", m.cx);
  state.exec = async () => { throw new Error("spawn xdg-open ENOENT"); };
  go();
  await flush();
  assert.deepEqual(calls.notify, [{ title: "Can't open this link", level: "info" }]);
  state.exec = async () => ({ code: 3, stdout: "", stderr: "no mail program" });
  go();
  await flush();
  assert.equal(calls.notify.length, 2);
  assert.deepEqual(calls.notify[1], { title: "Can't open this link", level: "info" });
  state.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  go();
  await flush();
  assert.equal(calls.notify.length, 2, "an opener that works says nothing");
});

test("a link to a markdown file from a file on another machine opens it on that machine", async () => {
  state.disk.set(FILE, CELL_LINK);
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [mdPane("pa", "tb1")];
  farFocus("tb1");
  const m = await mount({ machine: "devbox" });
  fire(viewAt(m, 0), "on_link_click", "sibling.md", m.cx);
  await flush();
  assert.deepEqual(calls.run, [split("pa", "/n/docs/sibling.md", "devbox")]);
});

test("typing Enter in the Markdown field of a CRLF file writes CRLF and leaves every other byte", async () => {
  const disk = `${BOM}# Plan\r\n\r\nfirst step\r\nsecond\r\n`;
  const m = await mount({ disk });
  await m.click("md-markdown");
  assert.equal(m.view.source.value(), "# Plan\n\nfirst step\nsecond\n", "the field shows \\n line ends and no BOM");
  await m.type("# Plan\n\nfirst\n step\nsecond\n");
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: `${BOM}# Plan\r\n\r\nfirst\r\n step\r\nsecond\r\n`, expected: disk }]);
  await m.type("# Plan\n\nfirst\n step\nsecond\nmore");
  await m.save();
  assert.equal(state.disk.get(FILE), `${BOM}# Plan\r\n\r\nfirst\r\n step\r\nsecond\r\nmore`);
});

test("a \\r\\n pasted into the Markdown field of a CRLF file is written as one CRLF, and a disk change after it keeps the caret on its text", async () => {
  const m = await mount({ disk: "# Plan\r\n\r\nlast\r\n" });
  await m.click("md-markdown");
  const field = m.view.source;
  await m.type("# Plan\n\nstep one\r\nstep two\nlast\n"); // Cmd+V of lines copied from a CRLF file: the field keeps "\r\n"
  await m.save();
  assert.equal(state.disk.get(FILE), "# Plan\r\n\r\nstep one\r\nstep two\r\nlast\r\n");
  field.set_selected_range({ start: 13, end: 13 }); // before "one", ahead of the pasted "\r\n"
  state.disk.set(FILE, "intro\r\n# Plan\r\n\r\nstep one\r\nstep two\r\nlast\r\n");
  await m.touch([FILE]);
  assert.equal(field.value(), "intro\n# Plan\n\nstep one\nstep two\nlast\n");
  assert.deepEqual(field.selection, { start: 19, end: 19 }, "still before \"one\"");
  assert.equal(m.view.text, state.disk.get(FILE));
  state.disk.set(FILE, "intro\n# Plan\n\nstep one\nstep two\nlast\n");
  await m.touch([FILE]);
  assert.deepEqual(field.selection, { start: 19, end: 19 }, "a rewrite that only changes the line ends leaves the caret");
});

test("Reading to Markdown: the source caret goes to the start of the first block whose first row is on the page, and the field is asked to show it", async () => {
  const doc = Array.from({ length: 10 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
  const m = await mount({ disk: doc });
  viewportOf(m, 900, 200);
  await heights(m, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, i ? 38 : 24])));
  const field = m.view.source, block4 = 28 + 24 + 38 * 3;
  m.view.scrollTo(block4 + 5, m.cx); // only block 4's space above its row is above the page
  await m.click("md-markdown");
  let at = doc.indexOf("Paragraph 4");
  assert.deepEqual(field.selection, { start: at, end: at });
  await m.click("md-markdown");
  assert.equal(m.view.activeKey, keyAt(m, 4), "back in Reading, block 4 holds the caret");
  m.view.field.select(5);
  await m.click("md-markdown");
  assert.deepEqual(field.selection, { start: at + 5, end: at + 5 }, "with a block open, the source caret goes to its caret");
  await m.click("md-markdown");
  escape(m);
  m.view.scrollTo(block4 + 20, m.cx); // block 4's row is cut by the top of the page, block 5's is on it
  const before = field.log.length;
  await m.click("md-markdown");
  at = doc.indexOf("Paragraph 5");
  assert.deepEqual(field.log.slice(before).slice(-2), [["set_selected_range", { start: at, end: at }], ["replace", ""]]);
  assert.deepEqual(field.selection, { start: at, end: at });
  assert.equal(field.value(), doc, "the replace of nothing changed nothing");
  field.log.length = 0;
  await fire_timers(m.cx, { ms: 80 });
  assert.deepEqual(field.log.map(([c]) => c), ["set_selected_range", "replace"], "asked again once it is drawn");
});

test("Reading to Markdown from inside a block taller than the page: the caret goes to that block's start, not to the next one below the page", async () => {
  const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  const doc = `Intro\n\n\`\`\`\n${code}\n\`\`\`\n\nAfter\n`;
  const m = await mount({ disk: doc });
  viewportOf(m, 900, 200);
  await heights(m, { 0: 24, 1: 820, 2: 38 });
  m.view.scrollTo(28 + 24 + 300, m.cx);
  await m.click("md-markdown");
  const at = doc.indexOf("```");
  assert.deepEqual(m.view.source.selection, { start: at, end: at });
});

test("Markdown to Reading: the block holding the source caret is put a third of the way down; a caret on a blank line puts the next block there", async () => {
  const doc = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
  const m = await mount({ disk: doc });
  viewportOf(m, 900, 300);
  await heights(m, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, i ? 38 : 24])));
  await m.click("md-markdown");
  const at = doc.indexOf("Paragraph 8") + 3;
  m.view.source.set_selected_range({ start: at, end: at });
  await m.click("md-markdown");
  const top = 28 + 24 + 38 * 7;
  assert.equal(m.view.offset, top + 14 - 100, "the row is at a third of 300 px");
  await m.click("md-markdown");
  const blank = doc.indexOf("Paragraph 3") - 1;
  m.view.source.set_selected_range({ start: blank, end: blank });
  await m.click("md-markdown");
  assert.equal(m.view.offset, 28 + 24 + 38 * 2 + 14 - 100);
  await heights(m, { 0: 124 });
  assert.equal(m.view.offset, 28 + 124 + 38 * 2 + 14 - 100, "the reveal holds while heights above it change");
  fire(must(m.tree(), "md-viewport"), "on_scroll_wheel", { delta: { x: 0, y: -10 }, touch_phase: "moved" }, m.cx);
  await heights(m, { 0: 24 });
  assert.equal(m.view.reveal, null, "until the page is scrolled");
});

test("a pending reveal whose block an agent rewrote is dropped, and the first visible block holds its place again", async () => {
  const doc = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
  const m = await mount({ disk: doc });
  viewportOf(m, 900, 300);
  await heights(m, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, i ? 38 : 24])));
  await m.click("md-markdown");
  const at = doc.indexOf("Paragraph 8") + 3;
  m.view.source.set_selected_range({ start: at, end: at });
  await m.click("md-markdown");
  const revealed = keyAt(m, 8);
  assert.equal(m.view.reveal.key, revealed);
  state.disk.set(FILE, doc.replace("Paragraph 8", "## Paragraph 8"));
  await m.touch([FILE]);
  assert.ok(!m.view.doc.blocks.some(b => b.key === revealed), "the paragraph became a heading: its key went away");
  assert.equal(m.view.reveal, null);
  const first = keyAt(m, 5), y = () => 28 + m.view.sums[m.view.doc.blocks.findIndex(b => b.key === first)] - m.view.offset;
  const before = y();
  await heights(m, { 0: 124 });
  assert.equal(y(), before, "a block measured above the page moves nothing on it");
});

const TWELVE = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
const paragraphLine = i => 2 * i + 1;
const twelveHeights = m => heights(m, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, i ? 38 : 24])));
const PARAGRAPH_8_AT_A_THIRD = 28 + 24 + 38 * 7 + 14 - 100;

test("opened at a line (props.line, 1-based), the page puts that line's block a third of the way down; a line past the end, the last block", async () => {
  const m = await mount({ disk: TWELVE, props: { file: FILE, machine: null, line: paragraphLine(8) } });
  viewportOf(m, 900, 300);
  await twelveHeights(m);
  assert.equal(m.view.reveal?.key, keyAt(m, 8));
  assert.equal(m.view.offset, PARAGRAPH_8_AT_A_THIRD);
  assert.equal(m.view.activeKey, null, "the page only scrolls: no block is opened for editing");
  reset();
  const far = await mount({ disk: TWELVE, props: { file: FILE, machine: null, line: 999 } });
  assert.equal(far.view.reveal?.key, keyAt(far, 11));
});

test("opened at a line in Markdown, the source caret is at the start of that line; a line that isn't a positive whole number is no line", async () => {
  state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
  const m = await mount({ disk: TWELVE, props: { file: FILE, machine: null, line: paragraphLine(2) } });
  assert.equal(m.view.mode, "markdown");
  const at = TWELVE.indexOf("Paragraph 2");
  assert.deepEqual(m.view.source.selection, { start: at, end: at });
  for (const line of [0, -2, 2.5, "5"]) {
    reset();
    state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
    const none = await mount({ disk: TWELVE, props: { file: FILE, machine: null, line } });
    assert.deepEqual(none.view.source.selection, { start: 0, end: 0 }, String(line));
  }
});

test("opened at a line in a file with CRLF line ends and a BOM, the source caret is on that line as the field shows it", async () => {
  state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
  const m = await mount({ disk: "﻿one\r\ntwo\r\nthree\r\n", props: { file: FILE, machine: null, line: 3 } });
  assert.deepEqual(m.view.source.selection, { start: 8, end: 8 });
});

test("the source field: in a column that declares the source context, in the terminal's font, JetBrains Mono when none is set", async () => {
  const m = await mount({ disk: "x" });
  await m.click("md-markdown");
  const t = m.tree();
  const source = must(t, "md-source");
  assert.equal(source.kids[0].style.key_context, SOURCE);
  const area = all(source, n => n.kind === "textarea")[0];
  assert.equal(area.style.font_family, "Mono");
  assert.equal(area.state, m.view.source);
  assert.equal(m.view.source.options.value, "", "created empty, in init");
  state.settings = { zoom: 1 };
  assert.equal(all(must(m.tree(), "md-source"), n => n.kind === "textarea")[0].style.font_family, "JetBrains Mono");
});

test("the source field is made once, in init, wraps long lines, and is the only field drawn in Markdown", async () => {
  const wrapping = [], real = TextareaState.prototype.set_soft_wrap;
  TextareaState.prototype.set_soft_wrap = function (on) { if (on) wrapping.push(this); return real.call(this, on); };
  let m;
  try { m = await mount({ disk: "x" }); } finally { TextareaState.prototype.set_soft_wrap = real; }
  assert.ok(wrapping.includes(m.view.source), "the source wraps long lines");
  const page = [m.view.loose, ...[...m.view.blockFields.values()].map(kept => kept.state)];
  assert.deepEqual([page.length, page.filter(s => wrapping.includes(s))], [2, []], "the page's fields wrap by default: told to before their first layout, they would wrap at a width of 0 on every set_value");
  const states = new Set();
  for (let i = 0; i < 4; i++) {
    await m.click("md-markdown");
    if (m.view.mode === "markdown") for (const n of all(m.tree(), n => n.kind === "textarea")) states.add(n.state);
  }
  assert.deepEqual([...states], [m.view.source], "the same retained state every time");
});

test("leaving Markdown takes the source caret as the field has it, though no event told the mod of it, and writes nothing to read it", async () => {
  const m = await mount({ disk: "one\n\ntwo\n" });
  await m.click("md-markdown");
  await m.type("one!\n\ntwo\n");
  m.view.source.select(7);
  const before = m.view.source.log.length;
  await m.click("md-markdown");
  assert.deepEqual(m.view.source.log.slice(before), []);
  assert.equal(m.view.reveal.key, keyAt(m, 1), "the caret was in the second block");
  assert.equal(m.view.source.value(), "one!\n\ntwo\n");
});

test("a file the field cannot hold (set_value refuses it) opens read-only, with Reading only", async () => {
  state.disk.set(FILE, "odd \ud800 text");
  const cx = makeCx();
  cx.settle = flush;
  const view = new Editor();
  view.init({ file: FILE }, cx);
  view.source.set_value = text => { if (/[\ud800-\udbff](?![\udc00-\udfff])/.test(text)) throw new Error("invalid utf-8"); };
  await flush();
  assert.equal(view.locked, "Read-only: unusual characters");
  assert.equal(view.mode, "reading");
  assert.equal(textOf(must(view.render(cx), "md-status")).trim(), "Read-only: unusual characters");
  fire(must(view.render(cx), "md-markdown"), "on_click", {}, cx);
  assert.equal(view.mode, "reading", "the source cannot show it");
  view.text = "changed";
  await view.save(cx);
  assert.equal(calls.writeTextFile.length, 0);
});

test("U+FFFF is text like any other: typed in a block or in the source, it is written", async () => {
  const m = await page("abc\n", { 0: 24 });
  await openBlock(m, 0, 3);
  m.view.field.type(NONCHAR, m.cx);
  assert.equal(m.view.text, `abc${NONCHAR}\n`);
  await m.key("cmd-e");
  await m.type(`ab${NONCHAR}c${NONCHAR}\n`);
  assert.deepEqual([m.view.source.value(), m.view.text], [`ab${NONCHAR}c${NONCHAR}\n`, `ab${NONCHAR}c${NONCHAR}\n`]);
  await m.save();
  assert.equal(state.disk.get(FILE), `ab${NONCHAR}c${NONCHAR}\n`);
});

test("the document is parsed once for a text; a draw, a size change or a state switch parses nothing, an edit re-parses its span", async () => {
  const m = await mount({ disk: DOC });
  m.tree();
  const doc = m.view.doc, counts = m.view.countList;
  for (let i = 0; i < 5; i++) m.tree();
  viewportOf(m, 800, 500);
  await heights(m, { 0: 40 });
  assert.equal(m.view.doc, doc, "same text, same document");
  assert.equal(m.view.countList, counts);
  await m.click("md-markdown");
  await m.type(`${DOC}more`);
  m.tree();
  assert.equal(m.view.doc, doc, "Markdown does not parse while typing");
  assert.notEqual(m.view.countList, counts, "the counts follow the buffer");
  await m.click("md-markdown");
  assert.notEqual(m.view.doc, doc);
  assert.deepEqual(m.view.doc.blocks.map(b => b.key), [...doc.blocks.slice(0, 3).map(b => b.key), doc.blocks[3].key], "the blocks keep their keys");
  const parsed = m.view.doc;
  escape(m);
  assert.equal(m.view.doc, parsed, "leaving a block nothing was typed in parses nothing");
  assert.equal(shownAt(m, 3), "Bye more", "its field shows the soft break as a space");
});

test("only the blocks whose drawing changed are redrawn; the Column only when the blocks change", async () => {
  const m = await mount({ disk: "one\n\ntwo\n\nthree\n" });
  const [a, b, c] = m.view.doc.blocks.map(x => m.view.entities.get(x.key));
  m.cx.notifiedEntities.length = 0;
  state.disk.set(FILE, "one\n\nTWO\n\nthree\n");
  await m.touch([FILE]);
  assert.deepEqual(m.cx.notifiedEntities, [b], "the changed block only");
  m.cx.notifiedEntities.length = 0;
  state.disk.set(FILE, "one\n\nTWO\n\nthree\n\nfour\n");
  await m.touch([FILE]);
  assert.deepEqual(m.cx.notifiedEntities, [m.view.column], "a new block: the Column");
  assert.equal(m.view.entities.size, 4);
  state.disk.set(FILE, "one\n\nfour\n");
  await m.touch([FILE]);
  assert.equal([a, b, c].filter(e => e.released).length, 2, "the views of blocks that went are let go");
  assert.equal(a.released, false);
});

test("the footer counts words and lines of the buffer and shows the path with ~ for the home folder, whole for any other", async () => {
  const m = await mount({ file: "/home/user/notes/plan.md", disk: DOC });
  const { words, lines } = stats(DOC);
  assert.equal(textOf(must(m.tree(), "md-counts")), `${words} words · ${lines} lines`);
  const footer = must(m.tree(), "md-footer");
  assert.match(textOf(footer), /~\/notes\/plan\.md$/);
  const place = all(footer, n => n.style.truncate && n.style.text_right)[0];
  assert.ok(place && place.style.min_w === 0 && place.style.flex_1);
  const bar = must(m.tree(), "md-toolbar");
  assert.equal(textOf(bar).includes("plan.md"), true);
  assert.equal(textOf(bar).includes("~/notes"), false, "the folder is in the footer, not the toolbar");
  assert.deepEqual(all(bar, n => n.kind === "image").map(n => n.path), ["mods/potion/file-markdown.svg"], "the file's own full-colour icon");
  assert.deepEqual(all(bar, n => n.kind === "svg").map(n => n.path), ["mods/potion/code.svg"], "the toggle at the right end");
  assert.equal(bar.kids.at(-1).id, "md-markdown");
  await m.click("md-markdown");
  await m.type("one");
  assert.equal(textOf(must(m.tree(), "md-counts")), "1 word · 1 line", "follows typing, singular");
  await m.type("");
  assert.equal(textOf(must(m.tree(), "md-counts")), "0 words · 0 lines");
  for (const [file, shown] of [["/srv/notes/a.md", /\/srv\/notes\/a\.md$/], ["/home/user2/a.md", /\/home\/user2\/a\.md$/]]) {
    reset();
    const other = await mount({ file, disk: "x" });
    assert.match(textOf(must(other.tree(), "md-footer")), shown, `${file}: outside the home folder, or only sharing its prefix, the path is shown whole`);
  }
});

test("a buffer over 50000 characters is counted when it settles (save timer, load, mode switch), not on every key", async () => {
  const big = "word ".repeat(10001); // 50005 characters, one line
  const m = await mount({ disk: big });
  const counts = () => textOf(must(m.tree(), "md-counts"));
  assert.equal(counts(), "10001 words · 1 line", "counted once it is loaded");
  await m.click("md-markdown");
  await m.type(`${big}more words\nand a new line`);
  assert.equal(counts(), "10001 words · 1 line", "typing does not recount");
  await m.type(`${big}more words\nand a new line, and more`);
  assert.equal(counts(), "10001 words · 1 line");
  await m.save();
  assert.equal(counts(), "10009 words · 2 lines", "the save timer catches up");
  await m.type(`${big}a`);
  assert.equal(counts(), "10009 words · 2 lines");
  await m.click("md-markdown");
  assert.equal(counts(), "10002 words · 1 line", "so does a switch to Reading");
  await m.type("short again");
  assert.equal(counts(), "2 words · 1 line", "under the limit it follows every key again");
  await m.type(`${big}x`);
  assert.equal(counts(), "2 words · 1 line", "back over it: settled text again");
  await m.type("a ".repeat(25000));
  assert.equal(counts(), "25000 words · 1 line", "exactly 50000 characters: still counted live");
  await m.type("a ".repeat(25000) + "b");
  assert.equal(counts(), "25000 words · 1 line", "50001: settled text");
  await m.click("md-markdown");
  state.disk.set(FILE, "word ".repeat(10002));
  await m.touch([FILE]);
  assert.equal(counts(), "10002 words · 1 line", "a reload from disk settles it too");
});

const dia =m => `md-diagram-${keyAt(m, 2)}`;

// What the app does: the first draw asks for the diagrams, the renderer's version arrives and draws again, and the
// diagrams asked for then wait their 400 ms and are made.
async function drawn(m) {
  m.tree();
  await flush();
  m.tree();
  await fire_timers(m.cx, { ms: 400 });
}

test("diagrams: pending box, then the image, with the footer saying what is going on", async () => {
  renderer({ width: 800, height: 400 });
  const m = await mount({ disk: DOC });
  let t = m.tree();
  assert.match(textOf(must(t, dia(m))), /Drawing diagram…/);
  assert.equal(textOf(must(t, "md-diagrams")), "Drawing diagrams…");
  await flush();
  t = m.tree();
  assert.match(textOf(must(t, dia(m))), /Drawing diagram…/, "still waiting its 400 ms");
  m.cx.notifiedEntities.length = 0;
  await fire_timers(m.cx, { ms: 400 });
  assert.deepEqual(m.cx.notifiedEntities, [m.view.entities.get(keyAt(m, 2))], "the diagram's block alone is told to draw again");
  t = m.tree();
  const img = imageOf(t, dia(m));
  assert.equal(img.path, `data/potion/diagrams/${keyOf("graph TD\nA-->B", "mmdc-test+1")}.png`);
  assert.deepEqual([img.style.w, img.style.h], [400, 200]);
  assert.equal(textOf(must(t, "md-diagrams")), "1 diagram");
  audit(t);
});

// DOC in a pane 1900 x 1000 (layout px) whose diagram the renderer draws `width` x `height` px at 2x (the stress
// diagram by default: 2321 x 2722 natural), every block measured. The diagram's frame is then 1836 x 700.
async function framed({ width = 4642, height = 5444, disk = DOC, viewH = 1000, i = 2, more = {}, readOnly = false } = {}) {
  renderer({ width, height });
  const m = await (readOnly ? mountReadOnly : mount)({ disk });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 1900, height: viewH + 66 }, m.cx);
  viewportOf(m, 1900, viewH);
  await drawn(m);
  const d = m.view.data.get(keyAt(m, i));
  await heights(m, { 0: 35, 1: 32, [i]: d.space + d.frameH, ...more });
  return m;
}
function frameOn(m, i = 2) {
  const d = m.view.data.get(keyAt(m, i)), el = find(m.tree(), `md-frame-${keyAt(m, i)}`);
  return { left: d.frameLeft, top: 28 + m.view.sums[i + 1] - d.frameH - m.view.offset, w: d.frameW, h: d.frameH, d, el, img: el ? all(el, n => n.kind === "image") : [] };
}
// The stress diagram as block 11 after ten paragraphs: its 700 px frame starts 451 px down the page, so its bottom
// is below the pane, with 40 more paragraphs after it unless `tail` is false.
const framedLow = ({ tail = true } = {}) => framed({
  disk: `# Title\n\n${paragraphs(10)}\n\`\`\`mermaid\ngraph TD\nA-->B\n\`\`\`\n${tail ? `\n${paragraphs(40)}` : ""}`,
  i: 11, more: Object.fromEntries(Array.from({ length: 9 }, (_, k) => [k + 2, 38])),
});
const MODS = { shift: false, control: false, alt: false, platform: false };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// A point in DOC's paragraph (block 1), whose column starts at 592 in a 1900 px viewport.
const PARA = m => ({ x: 592 + 10, y: topOf(m, 1) + 20 });
const scroll = (m, p, dx, dy, more = {}) => fire(must(m.tree(), "md-viewport"), "on_scroll_wheel",
  { delta: { x: dx, y: dy }, touch_phase: "moved", position: p, local_position: p, modifiers: MODS, ...more, ...(more.modifiers ? { modifiers: { ...MODS, ...more.modifiers } } : {}) }, m.cx);
const down = (m, p, more = {}) => fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press(p, more), m.cx);
const up = (m, p, more = {}) => fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(p, more), m.cx);
// A drag's release has click_count 0.
function drag(m, from, to, steps = 4) {
  down(m, from);
  for (let k = 1; k <= steps; k++) hover(m, { x: from.x + ((to.x - from.x) * k) / steps, y: from.y + ((to.y - from.y) * k) / steps });
  up(m, to, { click_count: 0 });
}
async function doubleClickAt(m, p) {
  down(m, p); up(m, p);
  down(m, p, { click_count: 2 }); up(m, p, { click_count: 2 });
  await flush();
}

test("a diagram is a frame as wide as the pane less 32 px a side and at most 70 % as tall as the page, opening at a readable zoom", async () => {
  const m = await framed();
  const f = frameOn(m);
  assert.deepEqual([f.w, f.h, f.left, f.el.style.ml], [1836, 700, 32, 32 - 592]);
  assert.equal(f.img.length, 1);
  const img = f.img[0].style;
  assert.deepEqual([img.left, img.top, img.w], [12, 12, 1812], "78 %: the full width shows, from the top");
  assert.ok(Math.abs(img.h - 2125) < 1);
  assert.equal(f.el.style.cursor_grab, true, "the picture is taller than the frame: it can be moved");
  assert.equal(find(m.tree(), `md-frame-tools-${keyAt(m, 2)}`), null, "no controls without the pointer");
  audit(m.tree());
});

test("a small diagram's frame is the column, as tall as the pending box; one inside an item is centred too", async () => {
  const m = await framed({ width: 1104, height: 116 });
  const f = frameOn(m);
  assert.deepEqual([f.w, f.h, f.el.style.ml], [716, 120, 0]);
  assert.deepEqual([f.img[0].style.left, f.img[0].style.top, f.img[0].style.w, f.img[0].style.h], [82, 31, 552, 58], "centred");
  assert.deepEqual([f.el.style.cursor_grab, f.el.style.cursor_default, f.el.style.cursor_pointer], [true, undefined, undefined], "a picture that fits is still grabbed");
  await clickAt(m, { x: f.left + 300, y: f.top + 60 });
  assert.equal(m.view.activeKey, null, "a single click opens nothing");
  reset();
  const nested = await framed({ disk: "- step\n\n  ```mermaid\n  graph TD\n  A-->B\n  ```\n", i: 1, more: { 0: 24 } });
  const n = frameOn(nested, 1);
  assert.deepEqual([n.w, n.left, n.el.style.ml], [1836, 32, 32 - (592 + 24)], "centred in the pane from the item's indent");
});

test("a click on a frame opens nothing, even with a paragraph being edited; a double-click opens the source, also in the margin part", async () => {
  const m = await framed();
  const f = frameOn(m), key = keyAt(m, 2), margin = { x: f.left + 20, y: f.top + 300 };
  assert.equal(m.view.hit(margin).on, "frame", "left of the column");
  await clickAt(m, margin);
  assert.equal(m.view.activeKey, null);
  await clickAt(m, PARA(m));
  const para = keyAt(m, 1);
  assert.equal(m.view.activeKey, para);
  m.view.field.focused = false;
  await clickAt(m, margin);
  assert.equal(m.view.activeKey, para, "the paragraph is still being edited");
  assert.equal(m.view.field.focused, true, "and keeps the keyboard");
  down(m, margin); up(m, margin);
  down(m, margin, { click_count: 2 }); up(m, { x: margin.x + 5, y: margin.y }, { click_count: 2 });
  await flush();
  assert.equal(m.view.activeKey, para, "a double-click released past the click slop opens nothing");
  await doubleClickAt(m, margin);
  assert.equal(m.view.activeKey, key);
  assert.equal(m.view.field.value(), "graph TD\nA-->B");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 }, "at the start of its first line, nothing selected");
  escape(m);
  assert.ok(find(m.tree(), `md-frame-${key}`), "Escape shows the frame again");
  await clickAt(m, PARA(m));
  act(m, "mdb-down");
  assert.equal(m.view.activeKey, key, "the keyboard crossing in from the paragraph opens it too");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 });
});

test("a drag pans the picture with the pointer, clamped; it activates, selects and clicks nothing, and only the diagram draws again", async () => {
  const m = await framed({ width: 6000, height: 800 });
  const f = frameOn(m), key = keyAt(m, 2), diagram = m.view.entities.get(key);
  assert.deepEqual([f.w, f.h], [1836, 324], "3000 x 400 at 75 %: wider than the pane");
  const at = { x: 900, y: f.top + 100 }, start = f.img[0].style.left;
  assert.equal(start, (1836 - 2250) / 2, "a top-down flowchart starts at its centre");
  m.cx.notifiedEntities.length = 0;
  down(m, at);
  hover(m, { x: at.x + 3, y: at.y });
  assert.equal(frameOn(m).img[0].style.left, start, "inside the click slop nothing moves");
  hover(m, { x: at.x + 100, y: at.y + 40 });
  assert.equal(frameOn(m).el.style.cursor_grabbing, true);
  assert.deepEqual([frameOn(m).img[0].style.left, frameOn(m).img[0].style.top], [start + 100, 12 + 40], "the picture's height fits, and the canvas still follows the pointer up and down");
  hover(m, { x: at.x + 5000, y: at.y });
  assert.equal(frameOn(m).img[0].style.left, 1836 / 2, "its left edge stops at the frame's centre");
  up(m, { x: at.x + 5000, y: at.y }, { click_count: 1 });
  await flush();
  assert.deepEqual([m.view.activeKey, m.view.sel], [null, null], "a pan is no click and no block selection");
  assert.ok(m.cx.notifiedEntities.length > 0 && m.cx.notifiedEntities.every(e => e === diagram), "only the diagram's block draws again");
  assert.equal(frameOn(m).el.style.cursor_grab, true, "the pan is over");
  hover(m, { x: at.x, y: at.y });
  assert.equal(frameOn(m).img[0].style.left, 1836 / 2, "a move after the release pans nothing");
});

test("a pan while a paragraph is being edited leaves it the keyboard; a drag from a paragraph across a frame still selects blocks", async () => {
  const m = await framed({ width: 6000, height: 800 });
  const para = keyAt(m, 1);
  await clickAt(m, PARA(m));
  assert.equal(m.view.activeKey, para);
  m.view.field.focused = false;
  const f = frameOn(m);
  drag(m, { x: 900, y: f.top + 100 }, { x: 700, y: f.top + 100 });
  assert.equal(m.view.activeKey, para);
  assert.equal(m.view.field.focused, true);
  drag(m, PARA(m), { x: 900, y: f.top + 100 });
  assert.deepEqual([...m.view.selKeys], [para, keyAt(m, 2)]);
});

test("the wheel over a frame wider than its picture fits: sideways pans it, the page stays; up and down scroll the page", async () => {
  const m = await framed({ width: 6000, height: 800, more: { 3: 38 }, disk: `${DOC}\n${paragraphs(40)}` });
  const f = frameOn(m), key = keyAt(m, 2), at = { x: 900, y: f.top + 100 }, start = f.img[0].style.left;
  scroll(m, at, -60, 0, { touch_phase: "started" });
  assert.equal(frameOn(m).img[0].style.left, start - 60);
  assert.equal(m.view.offset, 0);
  scroll(m, at, 0, -200, { touch_phase: "started" });
  assert.equal(m.view.offset, 200, "a vertical swipe over it scrolls the page");
  assert.equal(m.view.viewOf(key).x, start - 60);
  // Finger jitter first: (1, 0), then down. Undecided until 8 px, then the page.
  const on = () => ({ x: 900, y: frameOn(m).top + 200 });
  scroll(m, on(), 1, 0, { touch_phase: "started" });
  assert.deepEqual([m.view.offset, m.view.viewOf(key).x], [200, start - 60], "nothing decided yet");
  scroll(m, on(), 0, -10);
  assert.deepEqual([m.view.offset, m.view.viewOf(key).x], [210, start - 60], "the page took the gesture");
  scroll(m, on(), -30, -5);
  assert.equal(m.view.viewOf(key).x, start - 60, "a gesture that went to the page ignores later sideways deltas");
  assert.equal(m.view.offset, 215);
});

test("Shift with a mouse wheel over a wide frame pans it sideways; outside the frame the wheel scrolls the page as it always did", async () => {
  const m = await framed({ width: 6000, height: 800, disk: `${DOC}\n${paragraphs(40)}` });
  const f = frameOn(m), key = keyAt(m, 2), x0 = m.view.viewOf(key).x;
  scroll(m, { x: 900, y: f.top + 100 }, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.deepEqual([m.view.viewOf(key).x, m.view.offset], [x0 - 40, 0]);
  scroll(m, { x: 10, y: f.top + 100 }, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.equal(m.view.offset, 40, "in the margin beside the frame: the page");
  scroll(m, { x: 900, y: 20 }, 5, -30, { touch_phase: "started" });
  assert.equal(m.view.offset, 70, "over text a sideways part is ignored, as before");
});

test("scrolling down over a frame whose bottom is below the page brings it fully into view, pans through its picture, then goes on with the page; up is the mirror", async () => {
  const m = await framedLow();
  const at = () => ({ x: 900, y: clamp(frameOn(m, 11).top + 200, 10, 990) });
  const key = keyAt(m, 11), start = frameOn(m, 11).top, h = frameOn(m, 11).h, y0 = m.view.viewOf(key).y;
  const bottom = h - 12 - 2722 * m.view.data.get(key).z0, lift = start + h - (1000 - 24);
  assert.deepEqual([start, h, lift], [28 + 35 + 32 + 9 * 38 + 14, 700, 175], "the frame's top on the page, and how far its bottom is from fully in view");
  assert.ok(Math.abs(y0 - bottom - 1449) < 1, "1449 px of the picture are below the frame");
  scroll(m, at(), 0, -(lift + 100), { touch_phase: "started" });
  assert.equal(frameOn(m, 11).top + h, 1000 - 24, "the page moves until the frame is fully in view…");
  assert.equal(m.view.viewOf(key).y, y0 - 100, "…and the picture takes the rest");
  const passing = m.view.offset;
  assert.equal(passing, lift);
  scroll(m, at(), 0, 0, { touch_phase: "ended" });
  for (let k = 0; k < 30; k++) scroll(m, at(), 0, -40);
  assert.deepEqual([m.view.offset, frameOn(m, 11).top], [passing, start - lift], "the page holds while the picture pans");
  for (let k = 0; k < 31; k++) scroll(m, at(), 0, -40);
  assert.ok(Math.abs(m.view.viewOf(key).y - bottom) < 1e-6, "momentum after the end pans on, to the picture's bottom");
  assert.ok(Math.abs(m.view.offset - (passing + 61 * 40 - (y0 - bottom - 100))) < 1e-6, "what the picture could not take went to the page");
  assert.ok(frameOn(m, 11).top + h < 0, "then the page moved on, past the frame");
  const offset = m.view.offset;
  for (let k = 0; k < 200 && frameOn(m, 11).top < 24 - 0.5; k++) scroll(m, { x: 900, y: clamp(frameOn(m, 11).top + h - 100, 10, 990) }, 0, 40);
  assert.ok(Math.abs(frameOn(m, 11).top - 24) < 1e-6, "going up, the page stops with the frame's top 24 px down");
  assert.ok(Math.abs(m.view.offset - (start - 24)) < 1e-6 && m.view.offset < offset);
  const y1 = m.view.viewOf(key).y;
  assert.ok(y1 > bottom && y1 - bottom < 40, "the picture took only what the last step had left");
  scroll(m, { x: 900, y: 500 }, 0, 600);
  assert.ok(Math.abs(m.view.viewOf(key).y - (y1 + 600)) < 1e-6, "and the picture pans back");
  assert.ok(Math.abs(frameOn(m, 11).top - 24) < 1e-6);
  scroll(m, { x: 900, y: 500 }, 0, 3000);
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [12, 0], "to its top, then the page to its own");
});

test("a picture dragged past its edge is not snapped back by the wheel: the page takes what the picture cannot, and the picture pans on from where it is", async () => {
  const m = await framedLow();
  const key = keyAt(m, 11), at = () => ({ x: 900, y: frameOn(m, 11).top + 200 });
  scroll(m, { x: 10, y: 500 }, 0, -175, { touch_phase: "started" });
  assert.equal(frameOn(m, 11).top + frameOn(m, 11).h, 1000 - 24, "the frame is fully in view");
  m.view.setView(key, { ...m.view.viewOf(key), y: 300 }, m.cx);
  assert.equal(m.view.viewOf(key).y, 300, "dragged 288 px down from its top edge");
  scroll(m, at(), 0, 60, { touch_phase: "started" });
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [300, 115], "up: the picture stays where it is, the page goes up");
  scroll(m, at(), 0, -100, { touch_phase: "started" });
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [260, 175], "down: the page brings the frame fully into view, the picture pans on by the rest");
});

test("the wheel over the frame's part in the side margin passes through it too; beside it, on the scrollbar and with the keys, only the page moves", async () => {
  const m = await framed({ disk: `${DOC}\n${paragraphs(80)}`, more: { 3: 38 } });
  const key = keyAt(m, 2), y0 = m.view.viewOf(key).y;
  assert.equal(m.view.hit({ x: 40, y: 500 }).on, "frame", "left of the column");
  scroll(m, { x: 40, y: 500 }, 0, -100, { touch_phase: "started" });
  assert.equal(m.view.viewOf(key).y, y0 - 100, "on the frame's part left of the column: the frame is fully in view, so the picture takes it all");
  const y1 = m.view.viewOf(key).y, o1 = m.view.offset;
  scroll(m, { x: 10, y: 500 }, 0, -100, { touch_phase: "started" });
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [y1, o1 + 100], "in the margin beside it");
  assert.ok(find(m.tree(), "md-thumb"));
  scroll(m, { x: 1894, y: 500 }, 0, -100, { touch_phase: "started" });
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [y1, o1 + 200], "on the scrollbar");
  await m.key("pagedown");
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [y1, o1 + 200 + 960], "Page Down");
  await m.key("space");
  assert.deepEqual([m.view.viewOf(key).y, m.view.offset], [y1, o1 + 200 + 2 * 960], "Space");
});

test("at the top of the page a zoomed frame whose bottom is below the pane still scrolls up through its picture", async () => {
  const m = await framedLow();
  const key = keyAt(m, 11), at = { x: 900, y: frameOn(m, 11).top + 400 };
  assert.ok(frameOn(m, 11).top + frameOn(m, 11).h > 1000, "the frame's bottom is below the pane");
  scroll(m, at, 0, 200, { touch_phase: "started", modifiers: { platform: true } });
  const y0 = m.view.viewOf(key).y;
  assert.ok(y0 < -40, "zoomed in, the picture's top is above the frame");
  scroll(m, at, 0, 40, { touch_phase: "started" });
  assert.deepEqual([m.view.offset, m.view.viewOf(key).y], [0, y0 + 40]);
});

test("at the end of the page a frame that is the last block still scrolls down through its picture", async () => {
  const m = await framedLow({ tail: false });
  const key = keyAt(m, 11), y0 = m.view.viewOf(key).y;
  scroll(m, { x: 10, y: 500 }, 0, -10000, { touch_phase: "started" });
  const end = m.view.offset;
  assert.ok(end > 0 && frameOn(m, 11).top > 0, "beside the frame the page went to its end, with the frame on the page");
  scroll(m, { x: 900, y: 500 }, 0, -100, { touch_phase: "started" });
  assert.deepEqual([m.view.offset, m.view.viewOf(key).y], [end, y0 - 100]);
});

test("a frame the page left fully on screen with its top 10 px down the pane: scrolling over it pans the picture first", async () => {
  const m = await framed({ disk: `${DOC}\n${paragraphs(40)}`, more: { 3: 38 } });
  const key = keyAt(m, 2), y0 = m.view.viewOf(key).y, lift = frameOn(m).top - 10;
  scroll(m, { x: 10, y: 500 }, 0, -lift, { touch_phase: "started" });
  assert.equal(frameOn(m).top, 10);
  scroll(m, { x: 900, y: 500 }, 0, -100, { touch_phase: "started" });
  assert.deepEqual([m.view.offset, m.view.viewOf(key).y], [lift, y0 - 100]);
});

test("Cmd or Ctrl with the wheel over a frame zooms it around the pointer; the gesture stays a zoom, and stops at its end; elsewhere Cmd+wheel scrolls", async t => {
  const time = { now: 1_000_000 };
  t.mock.method(Date, "now", () => time.now);
  const m = await framed({ disk: `${DOC}\n${paragraphs(40)}`, more: { 3: 38 } });
  const key = keyAt(m, 2), f = frameOn(m), d = f.d, at = { x: 700, y: f.top + 300 };
  const v0 = m.view.viewOf(key), fx = at.x - f.left, fy = at.y - f.top;
  scroll(m, at, 0, 40, { touch_phase: "started", modifiers: { platform: true } });
  const v1 = m.view.viewOf(key);
  assert.ok(Math.abs(v1.z - v0.z * Math.exp(0.2)) < 1e-9, "a notch of 40 px is about 22 % more");
  assert.ok(Math.abs((fx - v1.x) / v1.z - (fx - v0.x) / v0.z) < 1e-6 && Math.abs((fy - v1.y) / v1.z - (fy - v0.y) / v0.z) < 1e-6, "the point under the pointer stays");
  assert.equal(m.view.offset, 0, "the page does not move");
  assert.deepEqual([frameOn(m).w, frameOn(m).h], [f.w, f.h], "a zoom never changes the frame");
  scroll(m, at, 0, -2000, { modifiers: {} });
  assert.ok(Math.abs(m.view.viewOf(key).z - d.zMin) < 1e-9, "Cmd let go mid-gesture: still the zoom, down to the whole diagram");
  scroll(m, at, 0, 0, { touch_phase: "ended", modifiers: { platform: true } });
  scroll(m, at, 0, 3000, { modifiers: { platform: true } });
  assert.ok(Math.abs(m.view.viewOf(key).z - d.zMin) < 1e-9, "momentum after the end zooms nothing");
  time.now += 500;
  scroll(m, at, 0, 3000, { modifiers: { control: true } });
  assert.equal(m.view.viewOf(key).z, 2, "Ctrl too, up to 200 %");
  time.now += 500;
  scroll(m, { x: 900, y: 10 }, 0, -100, { modifiers: { platform: true } });
  assert.equal(m.view.offset, 100, "over text Cmd+wheel scrolls the page");
  const y2 = m.view.viewOf(key).y;
  scroll(m, { x: 900, y: frameOn(m).top + 100 }, 0, -40, { modifiers: { platform: true } });
  assert.deepEqual([m.view.viewOf(key).z, m.view.offset, m.view.viewOf(key).y], [2, 100, y2 - 40], "a scroll that began over text stays a scroll when a frame comes under the pointer, passing through it");
});

test("the − % + group shows while the pointer is over the frame, kept on the page; − and + step the zoom, % goes back to the start", async () => {
  const m = await framed({ disk: `${DOC}\n${paragraphs(40)}`, more: { 3: 38 } });
  const key = keyAt(m, 2), f = frameOn(m), id = `md-frame-tools-${key}`;
  hover(m, { x: 900, y: f.top + 300 });
  let tools = must(m.tree(), id);
  assert.deepEqual([tools.style.top, tools.style.right], [8, 8]);
  assert.equal(textOf(must(m.tree(), `md-frame-pct-${key}`)), "78%");
  const cell = (name, top = tools.style.top) => ({ x: f.left + f.w - 8 - 102 + { out: 10, pct: 50, in: 90 }[name], y: frameOn(m).top + top + 10 });
  await clickAt(m, cell("in"));
  assert.equal(m.view.viewOf(key).z, 1);
  await clickAt(m, cell("in"));
  assert.equal(m.view.viewOf(key).z, 1.25);
  await clickAt(m, cell("out"));
  await clickAt(m, cell("out"));
  assert.ok(Math.abs(m.view.viewOf(key).z - f.d.z0) < 1e-9, "the starting zoom is a step");
  await clickAt(m, cell("out"));
  assert.equal(m.view.viewOf(key).z, 0.75);
  for (let k = 0; k < 4; k++) await clickAt(m, cell("out"));
  assert.equal(m.view.viewOf(key).z, 0.25, "the ladder ends at the step within half a percent of the whole diagram's zoom");
  assert.ok(m.view.viewOf(key).z - f.d.zMin < 0.005);
  assert.equal(must(m.tree(), `md-frame-out-${key}`).style.text_color, "dim", "nothing further out");
  await clickAt(m, cell("pct"));
  assert.equal(m.view.frames.has(key), false, "back to the starting view");
  assert.equal(m.view.activeKey, null, "the group opens nothing");
  // The frame's top scrolled above the page: the group comes down with it, 24 px below the top.
  m.view.scrollTo(f.top + m.view.offset + 300, m.cx);
  hover(m, { x: 900, y: 200 });
  tools = must(m.tree(), id);
  assert.equal(tools.style.top, 300 + 24);
  await clickAt(m, cell("in", 324));
  assert.equal(m.view.viewOf(key).z, 1, "where it is drawn, it takes the click");
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  assert.equal(find(m.tree(), id), null, "gone when the pointer leaves");
});

test("the − % + group with a paragraph being edited keeps it being edited; on a file that can't be edited it works, and a double-click opens nothing", async () => {
  const m = await framed();
  const key = keyAt(m, 2), para = keyAt(m, 1);
  await clickAt(m, PARA(m));
  const f = frameOn(m), tool = { x: f.left + f.w - 8 - 102 + 90, y: f.top + 18 };
  hover(m, { x: 900, y: f.top + 300 });
  await clickAt(m, tool);
  assert.deepEqual([m.view.viewOf(key).z, m.view.activeKey], [1, para]);
  reset();
  renderer({ width: 4642, height: 5444 });
  const r = await mountReadOnly({ disk: DOC });
  fire(must(r.tree(), "md-root"), "on_size_change", { width: 1900, height: 1066 }, r.cx);
  viewportOf(r, 1900, 1000);
  await drawn(r);
  const g = frameOn(r);
  hover(r, { x: 900, y: g.top + 300 });
  await clickAt(r, { x: g.left + g.w - 8 - 102 + 90, y: g.top + 18 });
  assert.equal(r.view.viewOf(keyAt(r, 2)).z, 1);
  drag(r, { x: 900, y: g.top + 300 }, { x: 900, y: g.top + 100 });
  assert.ok(r.view.viewOf(keyAt(r, 2)).y < 12, "pans");
  await doubleClickAt(r, { x: 900, y: g.top + 300 });
  assert.equal(r.view.activeKey, null);
});

const DIR = "/n/docs", SHOT = png(40, 30);
const PICDOC = "# Title\n\n![x](a.png)\n\nBye\n";
const LINKED = "# Title\n\n[![x](a.png)](https://e.com/page)\n\nBye\n";
const cached = (bytes, ext = "png") => `data/potion/images/${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${ext}`;
const picsOf = (m, i = 1) => `md-pictures-${keyAt(m, i)}`;
const serveDownloads = bytes => {
  state.exec = async (command, args) => {
    if (command === "curl") files.set(args[args.indexOf("-o") + 1], bytes);
    return { code: 0, stdout: "", stderr: "" };
  };
};

// Pictures are loaded when the page first draws; every block is then measured as drawn.
async function pictured(disk = PICDOC, { file, machine, bytes = SHOT } = {}) {
  files.set(`${DIR}/a.png`, bytes);
  const m = await mount({ disk, file, machine });
  viewportOf(m, 900, 600);
  await flush();
  const sizes = {};
  m.view.blocks.forEach((b, i) => {
    const d = m.view.data.get(b.key);
    sizes[i] = d.look === "picture" ? d.space + d.pictureH : 30;
  });
  await heights(m, sizes);
  return m;
}
const onPicture = (m, dx = 10, i = 1) => ({ x: X + dx, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 10 });

test("pictures: a pending box, then the picture from the cache folder at the size the layout gives, and the block's estimate is that height", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const release = hold(`${DIR}/a.png`);
  const m = await mount({ disk: PICDOC });
  const key = keyAt(m, 1), id = picsOf(m);
  assert.match(textOf(must(m.tree(), id)), /Loading picture…/);
  const waiting = m.view.data.get(key);
  assert.deepEqual([waiting.pictureH, m.view.estimate(m.view.blocks[1])], [PICTURE.boxH, waiting.space + PICTURE.boxH]);
  release();
  await flush();
  const t = m.tree(), img = imageOf(t, id), { height } = pictureLayout([{ state: "ok", natW: 40, natH: 30 }], 716);
  assert.equal(img.path, cached(SHOT));
  assert.deepEqual([img.style.w, img.style.h, must(t, id).style.h], [40, 30, height]);
  const d = m.view.data.get(key);
  assert.deepEqual([d.pictureH, m.view.estimate(m.view.blocks[1])], [height, d.space + height]);
  assert.equal(blockAt(m, 1, t).style.cursor_default, true);
  audit(t);
});

test("pictures: a click on the second of three picks it: the ring on it alone, its float over its top edge, no block edited, no source drawn; a double-click and a right-click pick too", async () => {
  const m = await picturedAll(ROW), key = keyAt(m, 1);
  assert.deepEqual([m.view.hit(onNth(m, 1)).on, m.view.hit(onNth(m, 1)).item, m.view.hit(onPicture(m, 300)).item], ["picture", 1, -1]);
  m.view.handle.focused = false;
  await clickAt(m, onNth(m, 1));
  const t = m.tree(), box = pictureBox(m, 1), float = must(t, "md-picture");
  assert.deepEqual([pickedNow(m), m.view.activeKey, m.view.handle.focused], [[key, 1], null, true], "the page holds the keyboard");
  assert.deepEqual(ringsOf(m, t), [`md-pictures-${key}-1-picked`]);
  assert.deepEqual([float.style.left, float.style.top + float.style.h + BAR.gap], [X + box.x, topOf(m, 1) + m.view.data.get(key).space + box.y], "over its top edge, from its left edge");
  assert.equal(textOf(must(t, "md-picture-address")).trim(), "b.png");
  assert.equal(all(blockAt(m, 1, t), n => n.kind === "textarea").length, 0, "the paragraph is never a field");
  assert.ok(!/!\[|\]\(/.test(textOf(t)) && !all(t, n => n.kind === "textarea").some(n => /!\[|\]\(/.test(n.state.value())), "no source drawn");
  audit(t);
  await doubleClickAt(m, onNth(m, 2));
  assert.deepEqual([pickedNow(m), m.view.activeKey], [[key, 2], null], "a double-click is a click");
  rightClickAt(m, onNth(m, 0));
  assert.deepEqual([pickedNow(m), Boolean(floatOf(m))], [[key, 0], true]);
  rightClickAt(m, { x: X + 10, y: topOf(m, 2) + 10 });
  assert.deepEqual([m.view.picked, floatOf(m), ringsOf(m)], [null, null, []], "a right-click elsewhere lets it go");
});

test("pictures: a press on another block, beside the page or between pictures lets the picture go; one on another picture picks that one", async () => {
  const m = await picturedAll(ROW), key = keyAt(m, 1), y = onNth(m, 0).y;
  await clickAt(m, onNth(m, 0));
  await clickAt(m, onNth(m, 2));
  assert.deepEqual(pickedNow(m), [key, 2]);
  await clickAt(m, { x: X + pictureBox(m, 0).w + 3, y });
  assert.equal(m.view.picked, null, "between two pictures");
  await clickAt(m, onNth(m, 1));
  await clickAt(m, { x: 20, y });
  assert.equal(m.view.picked, null, "beside the page");
  await clickAt(m, onNth(m, 1));
  await clickAt(m, { x: X + 5, y: topOf(m, 2) + 10 });
  assert.deepEqual([m.view.picked, m.view.activeKey, floatOf(m)], [null, keyAt(m, 2), null], "another block");
  escape(m);
  await clickAt(m, onNth(m, 1));
  fire(must(m.tree(), `md-field-${keyAt(m, 0)}`), "on_mouse_down:left", fieldPress(m, keyAt(m, 0), { x: 4, y: 4 }), m.cx);
  await flush();
  assert.equal(m.view.picked, null, "a press in a field");
});

test("pictures: a click on a picture while a paragraph is edited stops that editing and picks it, the page taking the keyboard", async () => {
  const m = await pictured();
  await clickAt(m, { x: X + 20, y: topOf(m, 2) + 10 });
  assert.equal(m.view.activeKey, keyAt(m, 2));
  m.view.handle.focused = false;
  await clickAt(m, onPicture(m));
  assert.deepEqual([m.view.activeKey, pickedNow(m), m.view.handle.focused], [null, [keyAt(m, 1), 0], true]);
});

test("pictures: a click picks a linked picture and opens nothing; Cmd+click opens its link, on a file that cannot be edited too; its float has Open link", async () => {
  const m = await pictured(LINKED);
  assert.equal(m.view.hit(onPicture(m)).item, 0);
  await clickAt(m, onPicture(m));
  assert.deepEqual([m.cx.opened, pickedNow(m)], [[], [keyAt(m, 1), 0]]);
  await doubleClickAt(m, onPicture(m));
  assert.deepEqual([m.cx.opened, m.view.activeKey], [[], null]);
  assert.deepEqual(floatButtons(m), ["comment", "change", "alt", "copy", "open", "link", "delete"]);
  pictureButton(m, "link");
  assert.deepEqual(m.cx.opened, ["https://e.com/page"]);
  await cmdClickAt(m, onPicture(m));
  assert.equal(m.cx.opened.length, 2);
  m.view.locked = "Read-only: unusual characters";
  await cmdClickAt(m, onPicture(m));
  assert.equal(m.cx.opened.length, 3);
  assert.equal(imageOf(m.tree(), picsOf(m)).style.cursor_pointer, true);
});

test("pictures: a picture file that changes on disk is read again and drawn from its new cache path; another file's event reads nothing", async () => {
  const m = await pictured(), id = picsOf(m), bigger = png(60, 20);
  assert.deepEqual(log.readFile, [`${DIR}/a.png`]);
  await m.touch([`${DIR}/other.txt`]);
  assert.deepEqual(log.readFile, [`${DIR}/a.png`], "nothing was read");
  assert.equal(imageOf(m.tree(), id).path, cached(SHOT));
  files.set(`${DIR}/a.png`, bigger);
  await m.touch([`${DIR}/a.png`]);
  assert.deepEqual(log.readFile, [`${DIR}/a.png`, `${DIR}/a.png`]);
  const img = imageOf(m.tree(), id);
  assert.deepEqual([img.path, img.style.w, img.style.h], [cached(bigger), 60, 20]);
  assert.equal(m.view.data.get(keyAt(m, 1)).pictureH, 20);
});

test("pictures: a picture that changes on disk stays until the new one is in, with no pending box and no jump; one that is gone shows its error", async () => {
  const m = await pictured(), id = picsOf(m), key = keyAt(m, 1), bigger = png(60, 20);
  files.set(`${DIR}/a.png`, bigger);
  const release = hold(`${DIR}/a.png`);
  await m.touch([`${DIR}/a.png`]);
  assert.equal(log.readFile.length, 2, "the new bytes are being read");
  assert.doesNotMatch(textOf(must(m.tree(), id)), /Loading/);
  assert.deepEqual([imageOf(m.tree(), id).path, m.view.data.get(key).pictureH], [cached(SHOT), 30]);
  release();
  await flush();
  const img = imageOf(m.tree(), id);
  assert.deepEqual([img.path, img.style.w, img.style.h, m.view.data.get(key).pictureH], [cached(bigger), 60, 20, 20]);
  files.delete(`${DIR}/a.png`);
  await m.touch([`${DIR}/a.png`]);
  assert.equal(textOf(must(m.tree(), id)).trim(), "x: Not found", "only a load in progress is covered up");
});

test("pictures: another address in the paragraph does not keep the old picture while the new one loads", async () => {
  const m = await pictured(), key = keyAt(m, 1), other = png(60, 20);
  files.set(`${DIR}/b.png`, other);
  const release = hold(`${DIR}/b.png`);
  state.disk.set(FILE, PICDOC.replace("a.png", "b.png"));
  await m.touch([FILE]);
  assert.equal(keyAt(m, 1), key, "the same block");
  assert.match(textOf(must(m.tree(), picsOf(m))), /Loading picture…/);
  assert.equal(imageOf(m.tree(), picsOf(m)), undefined);
  release();
  await flush();
  assert.equal(imageOf(m.tree(), picsOf(m)).path, cached(other));
});

test("pictures: a missing picture shows its error box, and the picture appears once the file exists and the watcher says so", async () => {
  const m = await mount({ disk: PICDOC });
  assert.equal(textOf(must(m.tree(), picsOf(m))).trim(), "x: Not found");
  assert.equal(m.view.data.get(keyAt(m, 1)).pictureH, PICTURE.boxH);
  files.set(`${DIR}/a.png`, SHOT);
  await m.touch([`${DIR}/a.png`]);
  assert.equal(imageOf(m.tree(), picsOf(m)).path, cached(SHOT));
});

test("pictures: on a file of another machine local pictures show the error box and nothing is read, while https pictures load", async () => {
  files.set("/home/dev/a.png", SHOT);
  const web = png(80, 20);
  serveDownloads(web);
  const doc = "# Title\n\n![x](a.png)\n\n[![w](https://e.com/w.png)](https://e.com/page)\n\nBye\n";
  const m = await mount({ file: "/home/dev/n.md", machine: "devbox", disk: doc });
  viewportOf(m, 900, 600);
  await flush();
  assert.equal(textOf(must(m.tree(), picsOf(m))).trim(), "x: Pictures on another machine aren't shown yet");
  assert.equal(imageOf(m.tree(), picsOf(m, 2)).path, cached(web));
  assert.deepEqual(log.readFile.filter(path => !path.endsWith(".part")), [], "no picture file was read");
  const sizes = {};
  m.view.blocks.forEach((b, i) => { const d = m.view.data.get(b.key); sizes[i] = d.look === "picture" ? d.space + d.pictureH : 30; });
  await heights(m, sizes);
  await doubleClickAt(m, onPicture(m));
  assert.deepEqual([m.view.activeKey, pickedNow(m)], [null, [keyAt(m, 1), 0]]);
  await clickAt(m, onPicture(m, 10, 2));
  assert.deepEqual([m.cx.opened, pickedNow(m), floatButtons(m)], [[], [keyAt(m, 2), 0], ["comment", "change", "alt", "copy", "open", "link", "delete"]]);
  await cmdClickAt(m, onPicture(m, 10, 2));
  assert.deepEqual(m.cx.opened, ["https://e.com/page"]);
});

test("pictures: a narrower pane shrinks them to the column and the block's estimate follows; they are never enlarged", async () => {
  const wide = png(1000, 500), m = await pictured(PICDOC, { bytes: wide }), id = picsOf(m);
  assert.deepEqual([imageOf(m.tree(), id).style.w, imageOf(m.tree(), id).style.h], [716, 358]);
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 464, height: 700 }, m.cx);
  const img = imageOf(m.tree(), id), d = m.view.data.get(keyAt(m, 1));
  assert.deepEqual([img.style.w, img.style.h, must(m.tree(), id).style.h], [400, 200, 200]);
  assert.equal(m.view.estimate(m.view.blocks[1]), d.space + 200);
});

test("pictures: a picture inside a list item is laid out in the column less the indent, and a point left of it is no picture", async () => {
  const m = await pictured("- item\n\n  ![x](a.png)\n", { bytes: png(716, 100) });
  const img = imageOf(m.tree(), picsOf(m)), key = keyAt(m, 1);
  assert.deepEqual([img.style.w, img.style.h], [716 - INDENT, Math.round((100 * (716 - INDENT)) / 716)]);
  assert.equal(m.view.data.get(key).pictureW, 716 - INDENT);
  assert.deepEqual([m.view.hit(onPicture(m, INDENT + 5)).item, m.view.hit(onPicture(m, 5)).item], [0, -1]);
});

test("pictures: one that arrives while the source is shown is there when Reading is back; closing the pane stops the loads", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const release = hold(`${DIR}/a.png`);
  const m = await mount({ disk: PICDOC });
  await m.click("md-markdown");
  assert.equal(m.view.mode, "markdown");
  release();
  await flush();
  await m.click("md-markdown");
  assert.equal(imageOf(m.tree(), picsOf(m)).path, cached(SHOT));
  await m.view.close(m.cx);
  assert.equal(m.view.images.closed, true);
});

test("a frame's view survives a theme switch, an edit elsewhere, and opening its source then Escape", async () => {
  const m = await framed({ width: 6000, height: 800 });
  const key = keyAt(m, 2), f = frameOn(m);
  drag(m, { x: 900, y: f.top + 100 }, { x: 800, y: f.top + 100 });
  const view = m.view.viewOf(key), runs = calls.exec.length;
  state.theme = { ...theme(), background: "night" };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  assert.deepEqual([frameOn(m).img[0].style.opacity, m.view.viewOf(key)], [undefined, view], "the same picture, not dimmed, in the same place");
  await fire_timers(m.cx, { ms: 400 });
  assert.deepEqual([frameOn(m).img[0].style.opacity, m.view.viewOf(key)], [undefined, view], "still the same place");
  assert.equal(calls.exec.length, runs, "nothing drawn again");
  await clickAt(m, PARA(m));
  m.view.field.type(" more", m.cx);
  escape(m);
  assert.deepEqual(m.view.viewOf(key), view, "an edit elsewhere");
  await doubleClickAt(m, { x: 900, y: frameOn(m).top + 100 });
  assert.equal(m.view.activeKey, key);
  assert.equal(find(m.tree(), `md-frame-${key}`), null, "the source shows instead");
  escape(m);
  assert.deepEqual(m.view.viewOf(key), view, "back with the same view");
});

test("a diagram that draws at another size keeps a zoom and clamps the pan; an untouched one takes its new starting view", async () => {
  const m = await framed({ disk: `${DOC}\n\`\`\`mermaid\nsequenceDiagram\nA->>B: hi\n\`\`\`\n` });
  const key = keyAt(m, 2), other = keyAt(m, 4), f = frameOn(m);
  scroll(m, { x: 700, y: f.top + 300 }, 0, 200, { touch_phase: "started", modifiers: { platform: true } });
  const z = m.view.viewOf(key).z;
  assert.equal(z, 2);
  m.view.frames.set(key, { z, x: -1e6, y: -1e6 });
  state.exec = async (_c, args) => ({ code: 0, stderr: "", stdout: `${JSON.stringify({ results: args.slice(5).map(file => ({ key: file.slice(file.lastIndexOf("/") + 1).replace(/\.mmd$/, ""), ok: true, width: 2000, height: 1000, scale: 2 })) })}\n` });
  await m.click("md-markdown");
  await m.type(m.view.source.value().replace("A-->B", "A-->C").replace("A->>B", "A->>C"));
  await m.click("md-markdown");
  escape(m);
  await fire_timers(m.cx, { ms: 400 });
  const d = m.view.data.get(key), v = m.view.viewOf(key);
  assert.deepEqual([d.natW, d.natH], [1000, 500]);
  assert.equal(v.z, z, "the zoom is kept");
  assert.deepEqual([v.x, v.y], [d.frameW / 2 - 1000 * z, d.frameH / 2 - 500 * z], "the pan clamped: the picture's far edge at the frame's centre");
  const o = m.view.data.get(other);
  assert.equal(m.view.frames.has(other), false);
  assert.deepEqual([o.natW, m.view.viewOf(other)], [1000, { z: o.z0, x: o.startX, y: o.startY }], "the other one follows its new size");
});

test("a new viewport height resizes the frames: only diagrams draw again, and the block the eye holds keeps its place", async () => {
  const m = await framed({ disk: `${DOC}\n${paragraphs(30)}` });
  await heights(m, Object.fromEntries(Array.from({ length: 30 }, (_, k) => [k + 3, 38])));
  m.view.scrollTo(1500, m.cx);
  const anchor = m.view.anchor(), diagram = m.view.entities.get(keyAt(m, 2));
  assert.ok(m.view.at.get(anchor.key) > 2, "a paragraph below the diagram");
  m.cx.notifiedEntities.length = 0;
  viewportOf(m, 1900, 800);
  assert.equal(frameOn(m).h, 560, "70 % of 800");
  assert.deepEqual(m.cx.notifiedEntities, [diagram], "only the diagram's block");
  await heights(m, { 2: 14 + 560 });
  assert.equal(28 + m.view.sums[m.view.at.get(anchor.key)] - m.view.offset, anchor.y, "the anchor's screen y");
});

test("a diagram block not measured yet with a picture of known size is estimated at its space and its frame", async () => {
  renderer({ width: 4642, height: 5444 });
  const m = await mount({ disk: DOC });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 1900, height: 1066 }, m.cx);
  viewportOf(m, 1900, 1000);
  assert.equal(m.view.estimate(m.view.blocks[2]), 14 + 120, "nothing known: the box that says it is being drawn");
  await drawn(m);
  assert.equal(m.view.estimate(m.view.blocks[2]), 14 + 700);
});

const drawsAt =(natW, natH) => async (_c, args) => {
  const at = args.indexOf("--scale"), scale = at < 0 ? 2 : Number(args[at + 1]);
  return { code: 0, stderr: "", stdout: `${JSON.stringify({ results: args.slice(at < 0 ? 5 : 9).map(file => ({ key: file.slice(file.lastIndexOf("/") + 1).replace(/\.mmd$/, ""), ok: true, width: Math.round(natW * scale), height: Math.round(natH * scale), scale })) })}\n` };
};
const sharpRuns = () => calls.exec.filter(c => c.args.includes("--scale"));
const sharpFile = (key, scale) => sharpName(key, "transparent", scale);

test("zoomed past what its picture holds, a frame asks 300 ms later for one transparent sharp picture, and draws it over the base", async () => {
  const m = await framed({ width: 1104, height: 116 });
  const key = keyAt(m, 2), f = frameOn(m), at = { x: f.left + 300, y: f.top + 40 }, baseKey = f.d.imgKey;
  state.exec = drawsAt(552, 58);
  scroll(m, at, 0, 10, { touch_phase: "started", modifiers: { platform: true } });
  await fire_timers(m.cx, { ms: 300 });
  assert.equal(sharpRuns().length, 0, "105 % on a 2x screen: the base is sharp enough");
  scroll(m, at, 0, 200, { modifiers: { platform: true } });
  assert.equal(m.view.viewOf(key).z, 2);
  assert.equal(sharpRuns().length, 0, "not while zooming");
  await fire_timers(m.cx, { ms: 300 });
  assert.equal(sharpRuns().length, 1);
  assert.deepEqual(sharpRuns()[0].args.slice(5), ["--scale", "4", "--background", "transparent", `/home/user/.config/herdr-app/data/potion/diagrams/${sharpFile(baseKey, 4)}.mmd`]);
  const img = frameOn(m).img;
  assert.deepEqual(img.map(i => i.path), [`data/potion/diagrams/${baseKey}.png`, `data/potion/diagrams/${sharpFile(baseKey, 4)}.png`], "over the base");
  assert.deepEqual([img[1].style.w, img[1].style.h], [img[0].style.w, img[0].style.h]);
  hover(m, at);
  await clickAt(m, { x: f.left + f.w - 8 - 102 + 50, y: f.top + 8 + 10 });
  assert.equal(m.view.viewOf(key).z, 1, "% back to 100 %");
  assert.equal(frameOn(m).img.length, 1, "at 100 % only the base draws");
  scroll(m, at, 0, 200, { touch_phase: "started", modifiers: { platform: true } });
  await fire_timers(m.cx, { ms: 300 });
  assert.equal(sharpRuns().length, 1, "never asked for twice");
});

test("zoomed to 200 %, the stress diagram asks 300 ms later for one sharp picture at 2.5x, inside the pixel budget, and draws it over the base", async () => {
  const m = await framed();
  const f = frameOn(m), baseKey = f.d.imgKey;
  state.exec = drawsAt(2321, 2722);
  await fire_timers(m.cx);
  assert.deepEqual(sharpRuns(), [], "shown at its starting zoom, it asks for none");
  scroll(m, { x: 700, y: f.top + 300 }, 0, 400, { touch_phase: "started", modifiers: { platform: true } });
  assert.equal(m.view.viewOf(keyAt(m, 2)).z, 2);
  await fire_timers(m.cx, { ms: 400 });
  assert.deepEqual(sharpRuns(), [], "not before the zoom has rested 300 ms");
  await fire_timers(m.cx, { ms: 300 });
  assert.deepEqual(sharpRuns().map(c => c.args.slice(5)), [["--scale", "2.5", "--background", "transparent", `/home/user/.config/herdr-app/data/potion/diagrams/${sharpFile(baseKey, 2.5)}.mmd`]]);
  assert.deepEqual(frameOn(m).img.map(i => i.path), [`data/potion/diagrams/${baseKey}.png`, `data/potion/diagrams/${sharpFile(baseKey, 2.5)}.png`]);
});

test("at app zoom 1.5 a frame that opens at 100 % asks for no sharp picture until a zoom of it rests; a theme switch keeps the one it has and asks for no other", async () => {
  state.settings = { ...state.settings, zoom: 1.5 };
  const m = await framed({ width: 1104, height: 116 });
  state.exec = drawsAt(552, 58);
  await fire_timers(m.cx);
  assert.deepEqual(sharpRuns(), [], "nobody zoomed");
  const f = frameOn(m), at = { x: (f.left + 300) * 1.5, y: (f.top + 40) * 1.5 };
  scroll(m, at, 0, 10, { touch_phase: "started", modifiers: { platform: true } });
  await fire_timers(m.cx, { ms: 300 });
  assert.deepEqual(sharpRuns().map(c => c.args[c.args.indexOf("--scale") + 1]), ["6"]);
  state.theme = { ...theme(), background: "night" };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  await fire_timers(m.cx, { ms: 400 });
  assert.equal(frameOn(m).d.imgKey, f.d.imgKey, "the same picture: the key does not follow the theme");
  assert.equal(sharpRuns().length, 1, "a theme switch asks for none");
  scroll(m, at, 0, -10, { touch_phase: "started", modifiers: { platform: true } });
  await fire_timers(m.cx, { ms: 300 });
  assert.equal(sharpRuns().length, 1, "nor does the next zoom: one sharp picture per diagram");
  assert.ok(sharpRuns()[0].args.at(-1).endsWith(`/${sharpFile(f.d.imgKey, 6)}.mmd`));
  assert.ok(frameOn(m).img.some(i => i.path === `data/potion/diagrams/${sharpFile(f.d.imgKey, 6)}.png`), "which the frame still draws");
});

test("diagrams keep their last image across edits made in Markdown: dimmed while the changed one is drawn, at once when unchanged", async () => {
  renderer({ width: 800, height: 400 });
  const m = await mount({ disk: DOC });
  await drawn(m);
  const key = keyAt(m, 2), first = imageOf(m.tree(), dia(m)).path;
  await m.click("md-markdown");
  await m.type(`# A new title\n\nInserted above.\n\n${DOC.replace("A-->B", "A-->C").slice(DOC.indexOf("Hello"))}`);
  await m.click("md-markdown");
  assert.equal(m.view.doc.blocks.find(b => b.kind === "mermaid").key, key, "the diagram's block kept its key");
  assert.equal(m.view.activeKey, key, "the source caret was in the diagram's source: its block opens as source");
  assert.ok(find(m.tree(), `md-field-${key}`));
  escape(m);
  let t = m.tree();
  const dim = imageOf(t, `md-diagram-${key}`);
  assert.deepEqual([dim.path, dim.style.opacity], [first, 0.5]);
  assert.doesNotMatch(textOf(must(t, `md-diagram-${key}`)), /Drawing diagram/);
  assert.equal(textOf(must(t, "md-diagrams")), "Drawing diagrams…");
  await fire_timers(m.cx, { ms: 400 });
  t = m.tree();
  const now = imageOf(t, `md-diagram-${key}`);
  assert.notEqual(now.path, first);
  assert.equal(now.style.opacity, undefined);
  assert.equal(textOf(must(t, "md-diagrams")), "1 diagram");
  await m.click("md-markdown");
  await m.type(m.view.source.value().replace("Bye", "Goodbye"));
  await m.click("md-markdown");
  assert.notEqual(m.view.activeKey, key);
  assert.equal(imageOf(m.tree(), `md-diagram-${key}`).path, now.path);
  assert.equal(imageOf(m.tree(), `md-diagram-${key}`).style.opacity, undefined);
});

test("a diagram that cannot be drawn shows its error; the footer counts it", async () => {
  renderer();
  state.exec = async (_c, args) => ({ code: 0, stderr: "", stdout: `${JSON.stringify({ results: args.slice(5).map(f => ({ key: f.slice(f.lastIndexOf("/") + 1).replace(/\.mmd$/, ""), ok: false, error: "Parse error on line 2" })) })}\n` });
  const m = await mount({ disk: DOC });
  await drawn(m);
  const t = m.tree();
  assert.match(textOf(must(t, dia(m))), /Mermaid error/);
  assert.match(textOf(must(t, dia(m))), /Parse error on line 2/);
  assert.equal(textOf(must(t, "md-diagrams")), "1 diagram · 1 error");
});

test("two diagrams: both drawn, '2 diagrams'; no diagrams: no status; Edit: no status", async () => {
  renderer();
  const two = DOC + "\n```mermaid\nsequenceDiagram\nA->>B: hi\n```\n";
  const m = await mount({ disk: two });
  await drawn(m);
  assert.equal(textOf(must(m.tree(), "md-diagrams")), "2 diagrams");
  assert.equal(calls.exec.filter(c => c.args[0].endsWith("render.mjs")).length, 1, "both in one run");
  await m.click("md-markdown");
  assert.equal(find(m.tree(), "md-diagrams"), null, "nothing is drawn while editing");
  reset();
  const none = await mount({ disk: "# no diagrams" });
  assert.equal(find(none.tree(), "md-diagrams"), null);
});

test("no renderer installed: the diagram says how to get it, with its source, and the footer says so", async () => {
  const m = await mount({ disk: DOC });
  m.tree();
  await flush();
  const t = m.tree();
  assert.match(textOf(must(t, dia(m))), /Diagrams need the mermaid renderer/);
  assert.match(textOf(must(t, dia(m))), /Run install\.sh in Potion's folder/);
  assert.equal(must(t, `${dia(m)}-source`).markdown, "```mermaid\ngraph TD\nA-->B\n```");
  assert.equal(textOf(must(t, "md-diagrams")), "Diagrams need the mermaid renderer: run install.sh");
  assert.equal(calls.exec.length, 0);
  audit(t);
});

test("a renderer installed while a note is open draws its diagram 10 s later, with nothing edited or resized", async t => {
  const time = { now: 1_000_000 };
  t.mock.method(Date, "now", () => time.now);
  const m = await mount({ disk: DOC });
  assert.match(textOf(must(m.tree(), dia(m))), /Diagrams need the mermaid renderer/);
  renderer();
  time.now += 10_000;
  await fire_timers(m.cx, { ms: 10_000 });
  await fire_timers(m.cx, { ms: 400 });
  assert.ok(imageOf(m.tree(), dia(m)), "the diagram is drawn");
  assert.equal(textOf(must(m.tree(), "md-diagrams")), "1 diagram");
});

test("no node: the diagram says so and so does the footer", async () => {
  renderer();
  state.exec = async () => { throw new Error("spawn ENOENT"); };
  const m = await mount({ disk: DOC });
  await drawn(m);
  const t = m.tree();
  assert.match(textOf(must(t, dia(m))), /Diagrams need Node\.js/);
  assert.equal(textOf(must(t, "md-diagrams")), "Diagrams need Node.js");
});

test("a Markdown editor remembers the file as a recent one as it starts", async () => {
  await mount({ disk: "x" });
  assert.deepEqual(state.shared["potion.recent"], [{ machine: null, path: FILE }]);
});

const registry = () => state.shared[PANES];
const claimedWrites = () => calls.setShared.filter(c => c[0] === PANES);

test("the pane registry: not at init (focused() is still the previous tab), but when the pane is first drawn", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane];
  farFocus("tb1");
  const m = await mount({ disk: "x" });
  assert.equal(registry(), undefined, "init filed nothing: the previous tab is a terminal, and the other one is not there yet");
  // Herdr has made the tab and shows it
  state.spaces[0].tabs.push(tabOf("tb2", "note.md"));
  state.panes = [shellPane, mdPaneOf("tb2")];
  farFocus("tb2");
  m.tree();
  await flush();
  assert.deepEqual(registry(), { "p-tb2": fileKey(null, FILE) });
  assert.deepEqual(state.shared["potion.heads"], { "p-tb2": { name: "note.md", mode: "reading" } });
  const writes = calls.setShared.length;
  m.tree(); m.tree();
  await flush();
  assert.equal(calls.setShared.length, writes, "once per pane, not once per draw");
  assert.equal(m.view.claimed, "p-tb2");
});

test("init files nothing, and a draw while the previous tab is focused does not file its Markdown pane", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "other.md"), tabOf("tb2", "note.md")] })];
  state.panes = [mdPaneOf("tb1")];
  state.shared[PANES] = { "p-tb1": fileKey(null, "/n/docs/other.md") };
  farFocus("tb1"); // the tab being left shows another file; this copy's pane is not listed yet
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.deepEqual(registry(), { "p-tb1": fileKey(null, "/n/docs/other.md") }, "the other pane keeps its own file");
  assert.deepEqual(calls.setShared.map(c => c[0]), ["potion.recent"]);
  assert.equal(m.view.claimed, null);
});

test("the pane registry waits until the focused tab has a Markdown pane, then files it", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main"), tabOf("tb2", "note.md")] })];
  state.panes = [shellPane];
  farFocus("tb2"); // focused already, the pane is not in panes() yet
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.equal(registry(), undefined);
  state.panes = [shellPane, mdPaneOf("tb2")];
  m.tree();
  await flush();
  assert.deepEqual(registry(), { "p-tb2": fileKey(null, FILE) });
});

test("a draw while nothing is focused, or the focused tab is a terminal, files nothing", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main"), tabOf("tb2", "note.md")] })];
  state.panes = [shellPane, mdPaneOf("tb2")];
  state.focused = null;
  const m = await mount({ disk: "x" });
  m.tree();
  farFocus("tb1");
  m.tree();
  farFocus("tb-unknown");
  m.tree();
  await flush();
  assert.equal(registry(), undefined);
});

test("a copy with no file files no pane, reads, watches and writes nothing: it is the check fixture", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb2", "note.md")] })];
  state.panes = [mdPaneOf("tb2")];
  farFocus("tb2");
  const m = await mount({ props: {} });
  assert.ok(isFixture(m.tree()));
  await flush();
  assert.equal(registry(), undefined);
  await clickAt(m, { x: 0, y: 0 });
  await m.click("md-markdown");
  await m.type("typed into the fixture");
  await m.save();
  assert.deepEqual([calls.readTextFile.length, calls.watchFolder.length, calls.writeTextFile.length], [0, 0, 0]);
});

const isFixture = tree => all(tree, n => n.kind === "textarea").some(n => n.state.value() === "Every kind of block");

test("the check fixture: every kind of block drawn in the root through renderBlock, the text blocks by fields of their own, block 2 edited with its slash menu open", async () => {
  const cx = makeCx();
  const view = new Editor();
  view.init(undefined, cx);
  assert.equal(cx.entities.length, 0, "no nested views: check does not draw them");
  const t = view.render(cx);
  const kinds = new Set(view.doc.blocks.map(b => b.kind));
  for (const k of ["frontmatter", "heading", "paragraph", "item", "quote", "code", "mermaid", "table", "html", "hr", "definition"]) assert.ok(kinds.has(k), k);
  assert.ok(view.doc.blocks.some(b => b.image) && view.doc.blocks.some(b => b.task?.checked) && view.doc.blocks.some(b => b.ordered) && view.doc.blocks.some(b => b.setext));
  const column = must(t, "md-column"), jsNotes = view.doc.blocks[view.doc.blocks.findIndex(b => b.kind === "code") + 1];
  assert.equal(jsNotes.kind, "paragraph");
  assert.deepEqual(column.kids.map(k => k.id), view.doc.blocks.filter(b => b !== jsNotes).map(b => `md-block-${b.key}`), "every block but the js block's comments");
  const [active, item] = [view.doc.blocks[2], view.doc.blocks[4]];
  const field = all(must(t, `md-field-${active.key}`), n => n.kind === "textarea")[0];
  assert.deepEqual([field.state, view.blockField(active.key)], [view.field, view.field], "the edited block's own field");
  assert.equal(view.field.value(), "A paragraph with **bold**, _emphasis_, `code` and a [link](https://example.com). /");
  assert.equal(must(t, `md-field-${active.key}`).style.key_context, `${TEXT} rows=many menu=open`, "its slash menu open");
  const menu = must(t, "md-slash"), drawn = must(t, "md-viewport").kids.map(k => k.id);
  assert.deepEqual(drawn.slice(drawn.indexOf("md-slash"), drawn.findIndex(id => id?.startsWith("md-cal"))), ["md-slash", "md-picture", "md-lang"], "drawn last on the page but for the picked picture's float and the language menu, before the calibration strip");
  const code = view.doc.blocks.filter(b => b.kind === "code");
  assert.deepEqual(code.map(b => textOf(must(t, `md-chip-${b.key}`)).trim()), ["JavaScript", "Plain text"], "each code block's chip");
  assert.ok(code.every(b => all(must(t, `md-chip-${b.key}`), n => n.kind === "svg").length === 1), "with its chevron: the fixture draws what a file that can be edited draws");
  const lang = must(t, "md-lang");
  assert.ok(find(lang, "md-lang-row-js") && all(find(lang, "md-lang-row-js"), n => n.kind === "svg").length === 1, "the language menu open on the js block, JavaScript checked");
  assert.equal(must(t, `md-chip-${code[0].key}`).style.bg, "hover");
  assert.equal(typeof menu.handlers.on_mouse_down_out, "function");
  const other = all(must(t, `md-field-${item.key}`), n => n.kind === "textarea")[0];
  assert.deepEqual([other.state, other.state.value(), typeof other.token], [view.blockField(item.key), "A bullet item", "function"]);
  assert.equal(must(t, `md-field-${item.key}`).style.key_context, undefined, "only the edited field has the block keys");
  assert.ok(find(t, "md-cal"), "the calibration strip");
  const diagram = view.doc.blocks.find(b => b.kind === "mermaid").key;
  assert.ok(find(t, `md-diagram-${diagram}`));
  assert.ok(find(t, `md-frame-tools-${diagram}`) && find(t, `md-frame-comment-${diagram}`), "the hovered diagram's − % + group and its Comment button");
  const pictureKey = view.doc.blocks.find(b => b.image).key, picture = imageOf(t, `md-pictures-${pictureKey}`);
  assert.deepEqual([picture.path, picture.style.w, picture.style.h], ["mods/potion/file-markdown.svg", 32, 32], "a real picture, so check draws an image");
  assert.ok(find(t, `md-pictures-${pictureKey}-0-picked`) && find(t, "md-picture"), "picked, with its ring and its float");
  assert.equal(must(t, `md-pictures-${pictureKey}-0-comment`).style.border_color, highlightColor(theme()), "its comment's frame");
  assert.equal(textOf(must(t, `md-card-${pictureKey}-0-text`)).trim(), "a comment on the picture", "and its card");
  const quote = view.doc.blocks.find(b => b.kind === "quote");
  const remark = view.blockField(quote.key).tokens().filter(x => x.token.id.startsWith("h:")).map(x => x.token.label);
  assert.deepEqual(remark, ["a ", "remark."], "a comment, its words tokens drawn highlighted");
  assert.equal(find(t, `md-notes-${quote.key}`), null, "no count: the comments are in the margin");
  const card = must(t, `md-card-${quote.key}-0`), written = must(t, "md-card-new");
  assert.ok(find(card, `md-card-${quote.key}-0-time`) && find(card, `md-card-${quote.key}-0-text`), "the quote's comment on its card, with its time");
  assert.equal(all(written, n => n.kind === "textarea")[0].state, view.noteField, "the card of the comment being written");
  const jsCard = must(t, `md-card-${code[0].key}-0`);
  assert.ok(find(jsCard, `md-card-${code[0].key}-0-time`) && textOf(must(jsCard, `md-card-${code[0].key}-0-text`)).trim() === "why 42?", "the js block's comment on its card");
  const table = view.doc.blocks.find(b => b.kind === "table").key, cells = all(must(t, `md-table-${table}`), n => n.kind === "textarea").map(n => n.state);
  assert.deepEqual(cells.map(s => s.value()), ["Column", "Other", "a", "{==b==}{>>2026-11-17 09:00 \\| on a cell<<}"], "the table drawn as a grid of cell fields");
  assert.deepEqual(cells[3].tokens().map(x => [x.token.label, x.token.id]), [["b", "h:1"]], "its cell comment's text highlighted and its markup hidden");
  assert.equal(textOf(must(t, `md-card-${table}-cell-0-text`)).trim(), "on a cell", "and its card");
  audit(t);
});

test("a copy beside another Markdown pane files its own pane and leaves the other one's entry alone", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  state.shared[PANES] = { pa: fileKey(null, "/n/docs/other.md") };
  farFocus("tb1");
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.deepEqual(registry(), { pa: fileKey(null, "/n/docs/other.md"), pb: fileKey(null, FILE) });
  assert.equal(m.view.claimed, "pb");
});

test("two Markdown panes the registry does not know yet cannot be told apart: nothing is filed until one of them is", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  farFocus("tb1");
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.equal(registry(), undefined);
  assert.equal(m.view.claimed, null);
  state.shared[PANES] = { pa: fileKey(null, "/n/docs/other.md") };
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pb", "the other one filed itself, so this one is the one left");
  assert.deepEqual(registry(), { pa: fileKey(null, "/n/docs/other.md"), pb: fileKey(null, FILE) });
});

test("a pane the registry already files under the file (after a restart) is claimed without a write", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  state.shared[PANES] = { pb: fileKey(null, FILE) };
  farFocus("tb1");
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pb");
  assert.deepEqual(claimedWrites(), []);
});

test("once claimed it stops looking while its pane is listed, and looks again when the pane is gone", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main"), tabOf("tb2", "note.md")] })];
  state.panes = [shellPane, mdPane("pa", "tb2")];
  farFocus("tb2");
  const m = await mount({ disk: "x" });
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pa");
  farFocus("tb1");
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pa", "the focus moved to another tab; the pane is still there");
  assert.equal(claimedWrites().length, 1);
  farFocus("tb2");
  state.panes = [shellPane, mdPane("pc", "tb2")];
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pc");
  assert.deepEqual(registry(), { pc: fileKey(null, FILE) }, "the entry of the pane that is gone is dropped with it");
});

test("a file's pane is filed under its machine, and openMarkdown then goes to it instead of opening another", async () => {
  const { openMarkdown } = await import("../mods/potion/open.js");
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main"), tabOf("tb2", "note.md")] })];
  state.panes = [shellPane, mdPaneOf("tb2")];
  farFocus("tb1");
  const m = await mount({ machine: "devbox", disk: "x" });
  farFocus("tb2");
  openMarkdown({ file: FILE, machine: "devbox", place: "tab", space: "s1" });
  assert.deepEqual(calls.run.map(c => c[0]), ["space.select", "tab.select"], "not drawn yet: found by its name");
  calls.run.length = 0;
  m.tree();
  await flush();
  assert.deepEqual(registry(), { "p-tb2": fileKey("devbox", FILE) });
  openMarkdown({ file: FILE, machine: "devbox", place: "tab", space: "s1" });
  assert.deepEqual(calls.run, [["space.select", { id: "s1" }], ["tab.select", { id: "tb2" }]], "found by the registry");
  calls.run.length = 0;
  openMarkdown({ file: FILE, machine: "devbox", place: "pane", pane: "p1" });
  assert.deepEqual(calls.run, [["pane.split", { direction: "right", pane: "p1", mod: "potion", props: { file: FILE, machine: "devbox" } }]], "tb1 does not show it");
  calls.run.length = 0;
  openMarkdown({ file: FILE, machine: null, place: "tab", space: "s1" });
  assert.deepEqual(calls.run.map(c => c[0]), ["tab.new"], "the same path on this computer is another file");
});

test("main.js: a tab (or no props) is the editor, a dialog with action open is the picker; render and close are forwarded; props come from init when props() has none", async () => {
  state.disk.set(FILE, "old");
  state.props = { file: FILE };
  const cx = makeCx();
  cx.settle = flush;
  const tab = new Markdown();
  tab.init({ file: FILE }, cx);
  await flush();
  assert.equal(tab.role.constructor.name, "Editor");
  assert.ok(find(tab.render(cx), "md-root"));
  tab.role.source.edit("changed", cx);
  await tab.close(cx);
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "changed", expected: "old" }], "close reaches the editor");

  reset();
  state.props = undefined;
  state.exec = async () => ({ code: 1, stdout: "", stderr: "" });
  const bare = new Markdown();
  const bcx = makeCx();
  bcx.settle = flush;
  bare.init(undefined, bcx);
  assert.equal(bare.role.constructor.name, "Editor");
  assert.ok(isFixture(bare.render(bcx)));

  reset();
  state.props = { action: "open", space: "s1", folder: "/n", machine: null, overlay: "ov-1" };
  state.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  const dialog = new Markdown();
  const dcx = makeCx();
  dcx.settle = flush;
  dialog.init(undefined, dcx);
  await flush();
  assert.equal(dialog.role.constructor.name, "Picker");
  assert.ok(find(dialog.render(dcx), "mdp-root"), "render reaches the picker");
  assert.equal(state.shared["potion.picker"], "ov-1", "the dialog is the open picker");
  await dialog.close(dcx);
  assert.equal(state.shared["potion.picker"], null, "close reaches the picker, which gives up its place");

  reset();
  state.disk.set(FILE, "x");
  state.props = undefined;
  const late = new Markdown(), lcx = makeCx();
  lcx.settle = flush;
  late.init({ file: FILE }, lcx);
  await flush();
  assert.deepEqual([late.role.file, late.role.mode], [FILE, "reading"], "props come from the init argument when props() has none");
});

// The column's left edge in a 900 px viewport ((900 - 780) / 2 + 32), and block i's top on the screen.
const X = 92;
const topOf = (m, i) => 28 + m.view.sums[i] - m.view.offset;
// The column's left edge wherever the page is drawn: a wide pane, or the margin layout of a file with comments.
const leftOf = m => columnLeft(m.view.viewport?.width ?? 900, m.view.margin);
// Where block `key`'s field is in the window, at zoom 1: the pane is at the window's top-left here.
const originOf = (m, key) => {
  const d = m.view.data.get(key);
  return { x: leftOf(m) + m.view.chromeOf(d, true).x, y: 28 + m.view.sums[m.view.at.get(key)] - m.view.offset + d.space };
};
const fieldOrigin = (m, i) => originOf(m, keyAt(m, i));
// A press on block `key`'s field at `local`, from the field's top-left, as its wrapper hears it: in window pixels, the
// page's scaled by Herdr's zoom `z`.
const fieldPress = (m, key, local, more = {}, z = 1) => {
  const o = originOf(m, key);
  return press({ x: (o.x + local.x) * z, y: (o.y + local.y) * z }, { local_position: { x: local.x * z, y: local.y * z }, ...more });
};
async function page(disk, sizes, viewH = 600, viewW = 900) {
  const m = await mount({ disk });
  viewportOf(m, viewW, viewH);
  await heights(m, sizes);
  return m;
}
const NO_MODS = { shift: false, control: false, alt: false, platform: false };
const keyUp =(m, key, modifiers = {}) => fire(must(m.tree(), `md-field-${m.view.activeKey}`), "on_key_up", { key, keystroke: key, modifiers: { ...NO_MODS, ...modifiers } }, m.cx);
const hover = (m, p) => fire(must(m.tree(), "md-viewport"), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
// Every style measured as drawn by default, but a style `advances` names measured at that advance: arming waits for the
// measurements.
function calibrate(m, advances = {}) {
  const t = m.tree();
  for (const [name, st] of Object.entries(STYLES)) {
    if (!find(t, `md-cal-${name}-tv1`)) continue;
    const row = st.size * st.lh;
    for (const [part, h] of [["tv1", row], ["tv3", 3 * row], ["f1", row], ["f3", 3 * row]]) fire(must(t, `md-cal-${name}-${part}`), "on_size_change", { width: 600, height: h }, m.cx);
    fire(must(t, `md-cal-${name}-adv`), "on_size_change", { width: 40 * (advances[name] ?? st.size * (st.mono ? 0.6 : 0.47)), height: row }, m.cx);
  }
  assert.equal(m.view.calibrating, false);
}

test("Herdr drops the keys mods bound each time it reads keys.json again: a change to keys.json puts the table back, after Herdr has read it, once for all open editors", async () => {
  delete globalThis[INSTALLED];
  delete globalThis[REBOUND];
  const a = await mount({ disk: "x" }), b = await mount({ disk: "y" });
  const bound = () => a.cx.bound.length + b.cx.bound.length;
  assert.equal(bound(), 1);
  assert.deepEqual([a.keyWatches.length, b.keyWatches[0]?.dir], [1, state.appHome], "each editor watches Herdr's folder");
  const change = async name => {
    for (const w of [...a.keyWatches.splice(0), ...b.keyWatches.splice(0)]) w.done([`${state.appHome}/${name}`]);
    await flush();
  };
  const settle = async () => { await fire_timers(a.cx, { ms: KEYS_SETTLE_MS }); await fire_timers(b.cx, { ms: KEYS_SETTLE_MS }); };
  await change("shared.json");
  await settle();
  assert.equal(bound(), 1, "another file of the folder changes nothing");
  await change("keys.json");
  assert.equal(bound(), 1, "not before Herdr has read it");
  await settle();
  assert.equal(bound(), 2, "the table goes in again, once");
  assert.deepEqual([...a.cx.bound, ...b.cx.bound].at(-1), a.cx.bound[0]);
  delete globalThis[REBOUND];
  await change("keys.json");
  await settle();
  assert.equal(bound(), 3, "and again for a later change");
});

test("the key table goes in once per runtime: versioned contexts of the editor's own fields only, mdb-* actions that md-root handles", async () => {
  delete globalThis[INSTALLED];
  const a = await mount({ disk: "x" }), b = await mount({ disk: "y" });
  assert.equal(a.cx.bound.length, 1);
  assert.equal(b.cx.bound.length, 0, "a second editor, or the mod reloaded, adds nothing");
  assert.equal(globalThis[INSTALLED], true);
  const table = a.cx.bound[0];
  for (const { action, context } of table) {
    assert.match(action, /^mdb-[a-z-]+$/);
    assert.match(context, new RegExp(`^(${TEXT}|${RAW}|${SOURCE}|${NOTE}|${LANG})( && (rows == one|menu == open))?( > Input)?$`), "never a bare Input: only inside the editor's fields");
  }
  const contexts = key => table.filter(x => x.keystroke === key).map(x => x.context).sort();
  const actions = key => [...new Set(table.filter(x => x.keystroke === key).map(x => x.action))];
  assert.deepEqual(contexts("enter"), [`${LANG} > Input`, `${NOTE} > Input`, `${RAW} > Input`, `${TEXT} > Input`], "the comment and address boxes save on Enter, which never gets into their field; code keeps its indent; the language menu picks");
  assert.deepEqual(actions("enter"), ["mdb-enter", "mdb-note-save", "mdb-lang-pick"]);
  assert.deepEqual(contexts("shift-enter"), [`${TEXT} > Input`]);
  for (const key of ["up", "down"]) {
    assert.deepEqual(contexts(key), [`${LANG} > Input`, `${RAW} && rows == one > Input`, `${TEXT} && menu == open > Input`, `${TEXT} && rows == one > Input`], `${key}: where the field has one row, in a text field with the slash menu open, and in the language menu's search box`);
    assert.deepEqual(actions(key), [`mdb-${key}`, `mdb-lang-${key}`], `${key}: one action for the block fields, so it does not matter which binding wins; the language menu's own`);
  }
  assert.deepEqual(contexts("cmd-z"), [`${RAW} > Input`, `${SOURCE} > Input`, `${TEXT} > Input`]);
  assert.deepEqual(contexts("cmd-v"), [`${RAW} > Input`, `${TEXT} > Input`]);
  for (const [key, action] of [["alt-up", "mdb-move-up"], ["alt-down", "mdb-move-down"]]) {
    assert.deepEqual(contexts(key), [`${RAW} > Input`, `${TEXT} > Input`], `${key}: moves the block, in both block contexts`);
    assert.deepEqual(actions(key), [action], key);
  }
  assert.deepEqual(table.filter(x => /^cmd-shift-(up|down)$/.test(x.keystroke)), [], "the keys that moved a block before are not bound");
  for (const [key, action] of [
    ["cmd-b", "mdb-bold"], ["cmd-i", "mdb-italic"], ["cmd-u", "mdb-underline"], ["cmd-shift-x", "mdb-strike"], ["cmd-shift-c", "mdb-code"],
    ["cmd-shift-h", "mdb-highlight"], ["cmd-k", "mdb-link"],
  ]) {
    assert.deepEqual(contexts(key), [`${TEXT} > Input`], `${key}: formats the selection in a text block only`);
    assert.deepEqual(actions(key), [action], key);
  }
  assert.deepEqual(contexts("cmd-alt-m"), [`${RAW} > Input`, `${TEXT} > Input`], "a comment on the selection of a text block, or on the code block, diagram or table being edited");
  assert.deepEqual(actions("cmd-alt-m"), ["mdb-comment"]);
  for (const [key, action] of [["cmd-c", "mdb-copy"], ["cmd-x", "mdb-cut"]]) {
    assert.deepEqual(contexts(key), [`${TEXT} > Input`], `${key}: markdown that keeps its formatting, in a text block only; raw blocks keep the field's own`);
    assert.deepEqual(actions(key), [action], key);
  }
  for (const key of ["backspace", "left", "right"]) assert.deepEqual(contexts(key), [RAW, TEXT], `${key}: only when the field gives it away`);
  assert.deepEqual(contexts("escape"), [`${LANG} > Input`, `${NOTE} > Input`, RAW, TEXT], "the comment box and the language menu take Escape whatever their field holds; the block fields only give it away");
  assert.deepEqual(actions("escape"), ["mdb-note-cancel", "mdb-lang-close", "mdb-escape"]);
  for (const key of ["delete", "cmd-a", "home", "end", "shift-up", "alt-left", "cmd-s", "cmd-e", "a"]) assert.deepEqual(contexts(key), [], key);
  const root = must(a.tree(), "md-root");
  for (const name of new Set(table.map(x => x.action))) assert.equal(typeof root.handlers[`on_action:${name}`], "function", name);
});

test("a press on a code block puts the caret on the pressed line and column and moves nothing, its field showing only the code; on a table's grid left of a cell's text, at that cell's start in its field", async () => {
  const code = "const a = 1;\nlet b = 2;\nreturn a + b;", table = "| name | value |\n|------|-------|\n| a    | 12345 |";
  const m = await page(`Intro\n\n\`\`\`js\n${code}\n\`\`\`\n\n${table}\n`, { 0: 24, 1: 14 + 26 + CODE_HEAD + 3 * 19.5, 2: 14 + 26 + 60 }, 150);
  const [codeKey, tableKey] = [keyAt(m, 1), keyAt(m, 2)];
  await clickAt(m, { x: X + 15 + 4 * 7.8 + 1, y: topOf(m, 1) + 14 + 13 + CODE_HEAD + 2 * 19.5 + 5 }); // line 3 of the drawn code, column 4
  assert.equal(m.view.activeKey, codeKey);
  assert.equal(m.view.field.value(), code, "the code alone: no fence lines");
  const third = code.indexOf("return") + 4;
  assert.deepEqual(m.view.field.selection, { start: third, end: third });
  assert.equal(m.view.field.focused, true);
  assert.equal(must(m.tree(), `md-field-${codeKey}`).style.key_context, `${RAW} rows=many`);
  assert.equal(m.view.offset, 0, "the field draws the code's rows where Reading did: the page does not move");
  escape(m);
  await clickAt(m, { x: X + 15 + 4 * 7.8 + 1, y: topOf(m, 1) + 14 + 13 + CODE_HEAD + 19.5 + 5 }); // line 2, column 4
  const second = code.indexOf("let") + 4;
  assert.deepEqual([m.view.activeKey, m.view.field.selection, m.view.offset], [codeKey, { start: second, end: second }, 0]);
  const grid = m.view.data.get(tableKey).grid;
  await clickAt(m, { x: X + 1 + grid.widths[0] + 1 + 5, y: topOf(m, 2) + 14 + 1 + grid.heights[0] + 5 }); // the grid's body row, the second column
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field.value()], [tableKey, { r: 1, c: 1 }, "12345"], "that cell, in its field");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 }, "pressed left of its text: at its start");
  assert.equal(calls.writeTextFile.length, 0, "opening blocks writes nothing");
});

test("typing in block 0 then ticking block 3's box changes only that bracket", async () => {
  const m = await page("Intro\n\nMiddle\n\nThird\n\n- [ ] task\n", { 0: 24, 1: 38, 2: 38, 3: 38 });
  await clickAt(m, { x: X + 30, y: topOf(m, 0) + 10 });
  assert.equal(m.view.activeKey, keyAt(m, 0));
  m.view.field.select(5);
  m.view.field.type("!", m.cx);
  const typed = m.view.text;
  assert.equal(typed, "Intro!\n\nMiddle\n\nThird\n\n- [ ] task\n");
  await clickAt(m, { x: X + 12, y: topOf(m, 3) + 14 + 12 });
  assert.equal(m.view.text, "Intro!\n\nMiddle\n\nThird\n\n- [x] task\n");
  assert.deepEqual([...m.view.text].map((c, i) => (c === typed[i] ? null : i)).filter(i => i !== null), [typed.indexOf("[ ]") + 1], "one byte");
  await flush();
  assert.equal(state.disk.get(FILE), m.view.text, "saved at once");
  assert.equal(m.view.activeKey, keyAt(m, 0), "the paragraph is still the one being edited");
});

test("ticking the box of the item being edited keeps it open, with the caret and the keyboard where they were", async () => {
  const m = await page("- [ ] first\n- [ ] second\n", { 0: 24, 1: 30 });
  await clickAt(m, { x: X + 24 + 20, y: topOf(m, 0) + 10 });
  const key = keyAt(m, 0), field = m.view.field;
  assert.equal(m.view.activeKey, key);
  field.select(3);
  keyUp(m, "right");
  await flush();
  assert.deepEqual(m.view.known, { start: 3, end: 3, valid: true }, "read out after the key that moved it");
  field.focused = false;
  const log = field.log.length, box = { x: X + 12, y: topOf(m, 0) + 12 };
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press(box), m.cx);
  assert.equal(field.focused, true, "a press beside the field gives the keyboard straight back to it");
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(box), m.cx);
  await flush();
  assert.equal(m.view.text, "- [x] first\n- [ ] second\n");
  assert.equal(m.view.activeKey, key);
  assert.deepEqual(field.log.slice(log), [], "the field is not touched");
  assert.deepEqual([field.value(), field.selection], ["first", { start: 3, end: 3 }]);
  assert.ok(must(m.tree(), `md-task-${key}`).kids.length, "its box shows the check");
});

test("a press beside the field being edited that let the root take the keyboard gives it back on the mouse-up: a tick of its own box, or a press that moved", async () => {
  const m = await page("- [ ] first\n- [ ] second\n", { 0: 24, 1: 30 });
  await clickAt(m, { x: X + 24 + 20, y: topOf(m, 0) + 10 });
  const key = keyAt(m, 0), field = m.view.field, box = { x: X + 12, y: topOf(m, 0) + 12 }, vp = () => must(m.tree(), "md-viewport");
  fire(vp(), "on_mouse_down:left", press(box), m.cx);
  field.blur(m.cx); // the root took the keyboard after the press gave it to the field
  fire(vp(), "on_mouse_up:left", press(box), m.cx);
  await flush();
  assert.deepEqual([m.view.text, m.view.activeKey, field.focused], ["- [x] first\n- [ ] second\n", key, true]);
  fire(vp(), "on_mouse_down:left", press(box), m.cx);
  field.blur(m.cx);
  fire(vp(), "on_mouse_up:left", press({ x: box.x + 10, y: box.y }, { click_count: 0 }), m.cx);
  await flush();
  assert.deepEqual([m.view.text, field.focused], ["- [x] first\n- [ ] second\n", true], "no tick, and the keyboard is back");
});

test("an agent ticking the task being edited keeps it open, and what is typed next lands in it", async () => {
  const m = await page("- [ ] task\n\nOther\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 24 + 20, y: topOf(m, 0) + 10 });
  const key = keyAt(m, 0), field = m.view.field;
  field.select(4);
  keyUp(m, "end");
  await flush();
  const log = field.log.length;
  state.disk.set(FILE, "- [x] task\n\nOther\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "- [x] task\n\nOther\n");
  assert.equal(m.view.activeKey, key);
  assert.deepEqual(field.log.slice(log), [], "its field value did not change: the field is left alone");
  assert.ok(must(m.tree(), `md-task-${key}`).kids.length, "the box shows their tick");
  field.type("!", m.cx);
  assert.equal(m.view.text, "- [x] task!\n\nOther\n");
  await m.save();
  assert.equal(state.disk.get(FILE), "- [x] task!\n\nOther\n");
});

test("an agent writing an identical heading beside the one being edited leaves that block open and untouched", async () => {
  const m = await page("Intro\n\n# Title\n\nBody\n", { 0: 24, 1: 67, 2: 38 });
  await clickAt(m, { x: X + 10, y: topOf(m, 1) + 32 + 10 });
  const key = keyAt(m, 1), field = m.view.field;
  assert.equal(m.view.activeKey, key);
  field.select(5);
  keyUp(m, "end");
  await flush();
  const log = field.log.length;
  state.disk.set(FILE, "Intro\n\n# Title\n\n# Title\n\nBody\n");
  await m.touch([FILE]);
  assert.equal(m.view.doc.blocks.filter(b => b.kind === "heading").length, 2);
  assert.equal(m.view.activeKey, key, "the same block");
  assert.deepEqual(field.log.slice(log), []);
  field.type("!", m.cx);
  assert.equal(m.view.text, "Intro\n\n# Title!\n\n# Title\n\nBody\n", "the next letter lands in it");
});

test("an outside change to the block being edited: its new text goes into the field, the caret on the same text; a block taken away is left", async () => {
  const m = await page("Intro\n\nHello world\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 10, y: topOf(m, 1) + 14 + 10 });
  const key = keyAt(m, 1), field = m.view.field;
  field.select(6);
  keyUp(m, "right");
  await flush();
  state.disk.set(FILE, "Intro\n\nOh, hello world\n\nEnd\n");
  await m.touch([FILE]);
  assert.equal(m.view.activeKey, key);
  assert.deepEqual([field.value(), field.selection], ["Oh, hello world", { start: 10, end: 10 }], "still before 'world'");
  field.focused = true;
  m.view.handle.focused = false;
  state.disk.set(FILE, "Intro\n\nEnd\n");
  await m.touch([FILE]);
  assert.equal(m.view.activeKey, null, "not 'End', which only took its place");
  assert.equal(m.view.handle.focused, true);
  assert.equal(shownAt(m, 1), "End");
});

test("Load theirs while typing puts their text in the field and writes nothing of ours", async () => {
  const m = await page("Hello\n", { 0: 24 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 10 });
  const field = m.view.field;
  field.select(5);
  field.type(" world", m.cx);
  state.disk.set(FILE, "Theirs\n");
  await m.touch([FILE]);
  assert.equal(m.status(), "Conflict");
  field.type("!", m.cx);
  assert.equal(m.view.text, "Hello world!\n", "editing goes on while the banner shows");
  await m.click("md-load-theirs");
  assert.deepEqual([m.view.text, field.value(), m.view.disk, m.view.activeKey], ["Theirs\n", "Theirs", "Theirs\n", keyAt(m, 0)]);
  field.handlers.change({}, m.cx); // a change the field reports late
  await m.save();
  await fire_timers(m.cx);
  assert.deepEqual(calls.writeTextFile, []);
  assert.equal(state.disk.get(FILE), "Theirs\n");
  assert.equal(m.status(), "Saved");
});

test("Escape keeps the caret and stops editing; Enter comes back to it, or to the first block on the page when its block is not", async () => {
  const m = await tall(200);
  await clickAt(m, { x: X + 20, y: topOf(m, 1) + 14 + 10 });
  const key = keyAt(m, 1), field = m.view.field;
  field.select(4);
  keyUp(m, "right");
  await flush();
  m.view.handle.focused = false;
  escape(m);
  assert.equal(m.view.activeKey, null);
  assert.equal(m.view.handle.focused, true);
  assert.deepEqual([shownAt(m, 1), m.view.blockField(key)], ["Paragraph 1", field], "drawn by its field, not edited");
  field.focused = false;
  await m.key("enter");
  assert.equal(m.view.activeKey, key);
  assert.deepEqual([field.selection, field.focused], [{ start: 4, end: 4 }, true]);
  escape(m);
  m.view.scrollTo(1000, m.cx); // the last page: block 9 is the first whose row is on it
  await m.key("enter");
  assert.equal(m.view.activeKey, keyAt(m, 9));
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 });
  assert.equal(m.cx.stopped, 2, "Enter is the page's while nothing is open");
});

test("a one-row field crosses at once on mdb-down, keeping the column; the key-up of that press crosses nothing more", async () => {
  const m = await page("- one\n- two\n- three\n\n```\nx\ny\n```\n", { 0: 24, 1: 30, 2: 30, 3: 14 + 26 + 2 * 19.5 });
  await clickAt(m, { x: X + 24 + 15, y: topOf(m, 0) + 10 });
  assert.equal(must(m.tree(), `md-field-${keyAt(m, 0)}`).style.key_context, `${TEXT} rows=one`);
  m.view.field.select(2);
  keyUp(m, "left");
  await flush();
  act(m, "mdb-up");
  assert.equal(m.view.activeKey, keyAt(m, 0), "nothing above the first block");
  act(m, "mdb-down");
  assert.equal(m.view.activeKey, keyAt(m, 1));
  assert.deepEqual(m.view.field.selection, { start: 2, end: 2 });
  assert.equal(must(m.tree(), `md-field-${keyAt(m, 1)}`).style.key_context, `${TEXT} rows=one`);
  act(m, "mdb-down"); // held: the repeats glide on
  act(m, "mdb-down");
  assert.equal(m.view.activeKey, keyAt(m, 3), "into the code block, a field of many rows");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 });
  keyUp(m, "down");
  await flush();
  assert.equal(m.view.activeKey, keyAt(m, 3), "the key-up of a press the table took is no edge signal, though the caret is where we put it");
  keyUp(m, "down"); // a press of its own that left the caret where it was: the edge of the last block, a raw one
  await flush();
  assert.ok(m.view.pending && m.view.activeKey === m.view.pending.key, "an empty paragraph opens below it");
});

test("a multi-row field crosses only when the key-up readout equals a valid known caret, and never right after a click moved it", async () => {
  const code = "alpha\nbeta";
  const m = await page(`\`\`\`\n${code}\n\`\`\`\n\nNext\n`, { 0: 26 + 2 * 19.5, 1: 38 });
  await clickAt(m, { x: X + 15 + 2 * 7.8, y: topOf(m, 0) + 13 + 5 });
  const key = keyAt(m, 0), field = m.view.field, beta = code.indexOf("beta");
  assert.deepEqual(field.selection, { start: 2, end: 2 });
  assert.equal(m.view.rows, "many");
  field.select(beta + 2); // Down moved the caret a row, natively
  keyUp(m, "down");
  await flush();
  assert.equal(m.view.activeKey, key, "the caret moved: no edge");
  assert.deepEqual(m.view.known, { start: beta + 2, end: beta + 2, valid: true });
  keyUp(m, "down"); // on the last row, Down leaves the caret where it was
  await flush();
  assert.equal(m.view.activeKey, keyAt(m, 1), "the edge: the next block");
  act(m, "mdb-up");
  assert.equal(m.view.activeKey, key);
  assert.deepEqual(field.selection, { start: code.length, end: code.length }, "from below: the end of the last line");
  const wrap = () => must(m.tree(), `md-field-${key}`), p = { x: X + 20, y: topOf(m, 0) + 20 };
  fire(wrap(), "on_mouse_down:left", press(p), m.cx);
  field.select(1); // the click put the caret on the first row
  fire(wrap(), "on_mouse_up:left", press(p), m.cx);
  keyUp(m, "up");
  await flush();
  assert.equal(m.view.activeKey, key, "right after the click the caret was not known: no crossing");
  assert.deepEqual(m.view.known, { start: 1, end: 1, valid: true });
});

test("Left at the start and Right at the end cross blocks, rules skipped; a code block is entered at the start of its first line or the end of its last", async () => {
  const code = "first\nsecond";
  const m = await page(`Above\n\n\`\`\`\n${code}\n\`\`\`\n\n---\n\nBelow\n`, { 0: 24, 1: 14 + 26 + 2 * 19.5, 2: 38, 3: 38 });
  await clickAt(m, { x: X + 500, y: topOf(m, 0) + 10 });
  assert.deepEqual(m.view.field.selection, { start: 5, end: 5 }, "a press past the text lands at its end");
  act(m, "mdb-right-end");
  assert.equal(m.view.activeKey, keyAt(m, 1));
  assert.deepEqual([m.view.field.value(), m.view.field.selection], [code, { start: 0, end: 0 }], "from above: the start of the first line");
  act(m, "mdb-left-start");
  assert.equal(m.view.activeKey, keyAt(m, 0));
  assert.deepEqual(m.view.field.selection, { start: 5, end: 5 }, "back: the end of the block before");
  act(m, "mdb-down");
  assert.equal(m.view.activeKey, keyAt(m, 1));
  act(m, "mdb-right-end");
  assert.equal(m.view.activeKey, keyAt(m, 3), "the rule is passed over");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 });
  act(m, "mdb-left-start");
  const end = code.length;
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 1), { start: end, end }], "from below: the end of the last line");
});

test("the key-up of a held key that crossed blocks reads out the caret its repeats moved, and crosses nothing more", async () => {
  const m = await page("Above words\n\nHello world\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 1, y: topOf(m, 1) + 14 + 10 });
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 1), { start: 0, end: 0 }]);
  act(m, "mdb-left-start");
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 0), { start: 11, end: 11 }]);
  m.view.field.select(6); // still held, Left repeats in the block above
  keyUp(m, "left");
  await flush();
  assert.deepEqual([m.view.activeKey, m.view.known], [keyAt(m, 0), { start: 6, end: 6, valid: true }]);
  await m.key("cmd-e");
  assert.deepEqual(m.view.source.selection, { start: 6, end: 6 }, "the source caret goes to the same character");
  reset();
  const g = await page("- one\n- two\n\n```\nx\ny\nz\n```\n\nAfter\n", { 0: 24, 1: 30, 2: 14 + 26 + 3 * 19.5, 3: 38 });
  await clickAt(g, { x: X + 24 + 15, y: topOf(g, 0) + 10 });
  act(g, "mdb-down");
  act(g, "mdb-down"); // a held Down glides into the code block
  assert.deepEqual([g.view.activeKey, g.view.field.selection], [keyAt(g, 2), { start: 0, end: 0 }]);
  g.view.field.select(2); // and its repeats walk on there natively
  keyUp(g, "down");
  await flush();
  assert.deepEqual([g.view.activeKey, g.view.known], [keyAt(g, 2), { start: 2, end: 2, valid: true }]);
  escape(g);
  await g.key("enter");
  assert.deepEqual(g.view.field.selection, { start: 2, end: 2 }, "Escape kept the caret where the repeats left it");
});

test("an empty code block opens as an empty field, front matter with nothing between its dashes on an empty line there; each is written only once something is typed", async () => {
  const doc = "Above\n\n```js\n```\n\nBelow\n";
  const m = await page(doc, { 0: 24, 1: 14 + 26 + 19.5, 2: 38 });
  await clickAt(m, { x: X + 500, y: topOf(m, 0) + 10 });
  act(m, "mdb-right-end");
  const key = keyAt(m, 1), field = m.view.field;
  assert.equal(m.view.activeKey, key);
  assert.deepEqual([field.value(), field.selection], ["", { start: 0, end: 0 }], "from above: no fence and no info string to step over");
  escape(m);
  assert.equal(m.view.text, doc, "opened and left, nothing is written");
  await clickAt(m, { x: X + 1, y: topOf(m, 2) + 14 + 10 });
  act(m, "mdb-left-start");
  assert.deepEqual([m.view.activeKey, field.selection], [key, { start: 0, end: 0 }], "from below: the same place");
  field.type("x", m.cx);
  assert.equal(m.view.text, "Above\n\n```js\nx\n```\n\nBelow\n");
  escape(m);
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "code", "paragraph"]);
  await m.save();
  assert.equal(state.disk.get(FILE), "Above\n\n```js\nx\n```\n\nBelow\n");
  reset();
  const fm = await page("---\n---\n\nText\n", { 0: 2 * 14 + 2 + 18, 1: 38 });
  await clickAt(fm, { x: X + 20, y: topOf(fm, 0) + 14 + 5 });
  assert.deepEqual([fm.view.activeKey, fm.view.field.value(), fm.view.field.selection], [keyAt(fm, 0), "---\n\n---", { start: 4, end: 4 }], "a click lands on it too");
  fm.view.field.type("a: 1", fm.cx);
  assert.equal(fm.view.text, "---\na: 1\n---\n\nText\n");
});

test("a click below the last block opens an empty paragraph there; the first letter writes it after the last top-level block, and left empty it writes nothing", async () => {
  const m = await page("- a\n  - b\n", { 0: 24, 1: 30 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[2] + 40 });
  const key = m.view.activeKey;
  assert.ok(m.view.pending && m.view.pending.key === key);
  assert.deepEqual(m.view.order, [keyAt(m, 0), keyAt(m, 1), key]);
  assert.equal(must(m.tree(), `md-block-${key}`).style.pt, 14);
  assert.equal(m.view.field.focused, true);
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[3] + 40 });
  assert.equal(m.view.activeKey, key, "the same empty paragraph");
  escape(m);
  assert.deepEqual([m.view.order.length, m.view.text], [2, "- a\n  - b\n"]);
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[2] + 40 });
  m.view.field.type("c", m.cx);
  assert.equal(m.view.text, "- a\n  - b\n\nc\n", "a paragraph of its own, not the list's");
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.depth]), [["item", 0], ["item", 1], ["paragraph", 0]]);
  assert.equal(m.view.activeKey, keyAt(m, 2));
  reset();
  const c = await page("Intro\n\n```\ncode\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await clickAt(c, { x: X + 15 + 4 * 7.8, y: topOf(c, 1) + 14 + 13 + 5 });
  act(c, "mdb-right-end");
  assert.ok(c.view.pending, "Right at the end of a raw last block opens a paragraph below it");
  act(c, "mdb-left-start");
  assert.equal(c.view.activeKey, keyAt(c, 1));
  assert.deepEqual([c.view.pending, c.view.text], [null, "Intro\n\n```\ncode\n```\n"], "it went, writing nothing");
});

test("a note with no blocks opens its empty paragraph on a click anywhere in the column, or on Enter, also after its text was deleted", async () => {
  const m = await mount({ disk: "" });
  viewportOf(m, 900, 600);
  const opened = () => Boolean(m.view.pending) && m.view.activeKey === m.view.pending.key;
  escape(m);
  assert.equal(find(m.tree(), "md-note-empty"), null, "an empty page, no placeholder");
  m.view.field.focused = false;
  await clickAt(m, { x: X + 200, y: 300 });
  assert.ok(opened(), "a click on the empty page is a click below the last block");
  assert.equal(m.view.field.focused, true);
  await clickAt(m, { x: 20, y: 300 });
  assert.equal(m.view.activeKey, null, "a click in the side margin still stops editing");
  await clickAt(m, { x: X + 200, y: 5 });
  assert.ok(opened(), "the column's top padding too");
  escape(m);
  await m.key("enter");
  assert.ok(opened(), "Enter resumes into it");
  m.view.field.type("Hi", m.cx);
  assert.equal(m.view.text, "Hi");
  m.view.field.select(0, 2);
  m.view.field.type("", m.cx);
  escape(m);
  assert.deepEqual([m.view.text, m.view.blocks.length], ["", 0], "typed, deleted and left: nothing remains");
  await clickAt(m, { x: X + 200, y: 300 });
  assert.ok(opened());
  escape(m);
  await m.key("enter");
  assert.ok(opened());
});

test("a marker typed first into a new paragraph stays its text until its space: '# Title' is a heading of exactly those bytes, '#tag' and '-5 degrees' stay paragraphs", async () => {
  const typeKeys = (m, text) => { for (const ch of text) m.view.field.type(ch, m.cx); };
  const m = await mount({ disk: "" });
  const pending = m.view.activeKey, field = m.view.field;
  typeKeys(m, "#");
  assert.deepEqual([m.view.text, m.view.pending?.key, field.value()], ["", pending, "#"], "alone, the marker would make an empty heading: not written yet");
  assert.equal(m.view.data.get(pending).kind, "paragraph", "still drawn as the paragraph being typed");
  typeKeys(m, " ");
  const head = m.view.doc.blocks[0];
  assert.deepEqual([m.view.text, head.kind, head.level, m.view.activeKey], ["# ", "heading", 1, head.key], "its space makes the heading");
  assert.deepEqual([field.value(), field.selection], ["", { start: 0, end: 0 }]);
  typeKeys(m, "Title");
  await m.save();
  assert.equal(state.disk.get(FILE), "# Title", "no space the user did not type");
  for (const [typed, kind, value] of [["#tag", "paragraph", "#tag"], ["-5 degrees", "paragraph", "-5 degrees"], ["## Two", "heading", "Two"], ["1) one", "item", "one"]]) {
    reset();
    const n = await page("Intro\n", { 0: 24 });
    await clickAt(n, { x: X + 50, y: 28 + n.view.sums[1] + 40 });
    assert.ok(n.view.pending, typed);
    typeKeys(n, typed);
    await n.save();
    assert.equal(state.disk.get(FILE), `Intro\n\n${typed}\n`, typed);
    assert.deepEqual([n.view.blockByKey(n.view.activeKey)?.kind, n.view.field.value()], [kind, value], typed);
  }
  reset();
  const left = await mount({ disk: "" });
  typeKeys(left, "-");
  escape(left);
  await left.save();
  assert.deepEqual([left.view.text, state.disk.get(FILE)], ["-", "-"], "a marker left on its own is written as it was typed");
});

test("typing changes only the typed bytes of the block and parses nothing until it is left; a block emptied there goes", async () => {
  const m = await page("One\n\nTwo words\n\nThree\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 10, y: topOf(m, 1) + 14 + 10 });
  const doc = m.view.doc, field = m.view.field;
  field.select(3);
  field.type(" more", m.cx);
  assert.equal(m.view.text, "One\n\nTwo more words\n\nThree\n");
  assert.equal(m.view.doc, doc, "nothing parsed while typing");
  await m.save();
  assert.equal(state.disk.get(FILE), "One\n\nTwo more words\n\nThree\n", "saved 700 ms after the key");
  field.select(0, field.value().length);
  field.type("", m.cx);
  assert.equal(m.view.text, "One\n\n\n\nThree\n");
  escape(m);
  assert.equal(m.view.text, "One\n\nThree\n", "left empty, it goes with its blank line");
  assert.deepEqual(m.view.doc.blocks.map(b => b.content), ["One", "Three"]);
});

test("a fence typed at the start of a paragraph is closed when the block is committed, so it does not swallow what follows", async () => {
  const m = await page("Run it\n\nNext\n\nLast\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(0);
  m.view.field.type("```", m.cx);
  assert.equal(m.view.text, "```Run it\n\nNext\n\nLast\n", "typed as it is");
  escape(m);
  assert.equal(m.view.text, "```Run it\n```\n\nNext\n\nLast\n");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["code", "paragraph", "paragraph"]);
  await m.save();
  assert.equal(state.disk.get(FILE), "```Run it\n```\n\nNext\n\nLast\n");
});

test("a diagram opens as its source, without fences, while it is being edited, and is drawn again once left", async () => {
  const m = await page(DOC, { 0: 35, 1: 32, 2: 134, 3: 38 });
  const key = keyAt(m, 2);
  await clickAt(m, { x: X + 100, y: topOf(m, 2) + 14 + 50 });
  assert.equal(m.view.activeKey, key);
  assert.equal(m.view.field.value(), "graph TD\nA-->B");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 }, "at the start of its first line");
  assert.equal(find(m.tree(), `md-diagram-${key}`), null);
  assert.equal(must(m.tree(), `md-field-${key}`).style.key_context, `${RAW} rows=many`);
  escape(m);
  assert.ok(find(m.tree(), `md-diagram-${key}`));
});

test("a space after # at the start of a paragraph makes it a heading with the caret at its start; after [] it makes a task", async () => {
  const m = await page("Title\n\nFix the parser\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  const field = m.view.field;
  field.select(0);
  field.type("#", m.cx);
  field.type(" ", m.cx);
  assert.equal(m.view.text, "# Title\n\nFix the parser\n");
  const head = m.view.doc.blocks[0];
  assert.deepEqual([head.kind, head.level, m.view.activeKey], ["heading", 1, head.key]);
  assert.deepEqual([field.value(), field.selection], ["Title", { start: 0, end: 0 }]);
  field.type("My ", m.cx);
  assert.equal(m.view.text, "# My Title\n\nFix the parser\n");
  await clickAt(m, { x: X + 2, y: topOf(m, 1) + 14 + 10 });
  const second = m.view.field;
  second.select(0);
  second.type("[]", m.cx);
  second.type(" ", m.cx);
  assert.equal(m.view.text, "# My Title\n\n- [ ] Fix the parser\n");
  const task = m.view.doc.blocks[1];
  assert.deepEqual([task.kind, Boolean(task.task), m.view.activeKey], ["item", true, task.key]);
  assert.deepEqual([second.value(), second.selection, m.view.blockField(task.key)], ["Fix the parser", { start: 0, end: 0 }, second], "the field typed in is the task's own now");
  assert.equal(m.view.blockField(head.key), field, "and the heading keeps the one it was typed in");
});

test("resting the pointer on blocks sets and redraws nothing: each is a field already, and a press in a paragraph, a heading or a checked task opens it with the caret its field placed", async () => {
  const m = await page("# Title\n\nPlain words here\n\nA **bold** one\n\n- [x] done\n", { 0: 35, 1: 32, 2: 38, 3: 38 });
  calibrate(m);
  const on = i => ({ x: X + 60, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 });
  const logs = () => [0, 1, 2, 3].map(i => ownField(m, i).log.length), before = logs(), notified = m.cx.notifiedEntities.length;
  for (const i of [1, 2, 3, 0]) hover(m, on(i));
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  assert.deepEqual([logs(), m.cx.notifiedEntities.length], [before, notified]);
  const key = keyAt(m, 1), own = ownField(m, 1), wrap = must(m.tree(), `md-field-${key}`), vp = () => must(m.tree(), "md-viewport");
  fire(wrap, "on_mouse_down:left", press(on(1)), m.cx);
  fire(vp(), "on_mouse_down:left", press(on(1)), m.cx); // the same press, heard by the viewport too
  own.select(6);
  own.handlers.focus({}, m.cx);
  assert.deepEqual([m.view.activeKey, m.view.field, m.view.known.valid], [key, own, false]);
  fire(wrap, "on_mouse_up:left", press(on(1)), m.cx);
  fire(vp(), "on_mouse_up:left", press(on(1)), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual([m.view.known, own.selection], [{ start: 6, end: 6, valid: true }, { start: 6, end: 6 }], "read out 30 ms after the mouse-up");
  assert.equal(must(m.tree(), `md-field-${key}`).style.key_context, `${TEXT} rows=one`);
  own.type("all ", m.cx);
  assert.equal(m.view.text, "# Title\n\nPlain all words here\n\nA **bold** one\n\n- [x] done\n");
  for (const i of [0, 3]) {
    const s = await pressIn(m, i, 2);
    assert.deepEqual([m.view.activeKey, m.view.field], [keyAt(m, i), s], `block ${i}`);
  }
});

test("a drag that starts in a field selects the blocks it reaches; a mouse-up in a field opens its block only when the press began there", async () => {
  const m = await page("Plain words\n\nOther words\n\nThird words\n", { 0: 24, 1: 38, 2: 38 });
  const on = i => ({ x: X + 30, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 });
  const vp = () => must(m.tree(), "md-viewport"), [first, second] = [keyAt(m, 0), keyAt(m, 1)];
  fire(must(m.tree(), `md-field-${first}`), "on_mouse_down:left", press(on(0)), m.cx);
  fire(vp(), "on_mouse_down:left", press(on(0)), m.cx);
  ownField(m, 0).handlers.focus({}, m.cx);
  assert.equal(m.view.activeKey, first);
  hover(m, on(1)); // selecting, the drag runs on over the blocks below
  hover(m, on(2));
  fire(vp(), "on_mouse_up:left", press(on(2), { click_count: 0 }), m.cx);
  await flush();
  assert.deepEqual([m.view.activeKey, [...m.view.selKeys]], [null, [first, second, keyAt(m, 2)]], "the blocks from the one it began in to the one it ended on");
  fire(must(m.tree(), `md-field-${second}`), "on_mouse_up:left", press(on(1), { click_count: 0 }), m.cx);
  await flush();
  assert.equal(m.view.activeKey, null, "a mouse-up whose press began elsewhere opens nothing");
  fire(must(m.tree(), `md-field-${second}`), "on_mouse_down:left", press(on(1)), m.cx);
  fire(vp(), "on_hover", false, m.cx); // released outside the page: only the pointer leaving tells
  hover(m, on(2));
  await flush();
  assert.deepEqual([m.view.sel, m.view.activeKey], [null, null], "a move after that is no drag, and the press cleared the selection");
});

test("an agent rewriting a block not being edited: its field takes their words and tokens, and a press there opens it with the caret the press placed", async () => {
  const m = await page("Plain words here\n\nOther words\n", { 0: 24, 1: 38 });
  const key = keyAt(m, 0), own = ownField(m, 0);
  state.disk.set(FILE, "Plain new **words** here\n\nOther words\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.blockField(key), own.value(), texts(own)], [own, "Plain new **words** here", ["**words**"]], "the same field, with their words");
  const log = own.log.length;
  await pressIn(m, 0, 6);
  assert.deepEqual([m.view.activeKey, own.log.slice(log).filter(([c]) => c === "set_value"), m.view.known], [key, [], { start: 6, end: 6, valid: true }], "nothing set: the caret stays where the press put it");
  own.type("very ", m.cx);
  assert.equal(m.view.text, "Plain very new **words** here\n\nOther words\n");
});

test("the Markdown state and back: the fields show what was typed there", async () => {
  const m = await page("Plain words here\n\nOther words\n", { 0: 24, 1: 38 });
  const own = ownField(m, 0);
  await m.key("cmd-e");
  await m.type("Plain *new* words here\n\nOther words\n");
  m.view.source.select(25);
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, m.view.activeKey], ["reading", keyAt(m, 1)], "the source caret was in the other block");
  assert.deepEqual([shownAt(m, 0), m.view.blockField(keyAt(m, 0)), texts(own)], ["Plain *new* words here", own, ["*new*"]], "block 0's field, with the new words");
});

test("a caret reveal while typing, then a block above the edited one growing: the caret row stays in view and the edited block holds the page", async () => {
  const m = await tall(200);
  calibrate(m);
  await clickAt(m, { x: X + 20, y: topOf(m, 1) + 14 + 10 });
  for (let i = 0; i < 4; i++) act(m, "mdb-shift-enter");
  assert.equal(m.view.offset, 58, "the caret row, four rows down, was kept in view");
  await heights(m, { 4: 76 });
  assert.equal(m.view.offset, 58, "the block being edited holds the page");
});

test("typing on line 25 of a 40-line code block in a 500 px viewport keeps the caret row inside the reveal window", async () => {
  const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  const m = await page(`Intro\n\n\`\`\`\n${code}\n\`\`\`\n\nAfter\n`, { 0: 24, 1: 14 + 26 + CODE_HEAD + 40 * 19.5, 2: 38 }, 500);
  const line25 = 28 + 24 + 14 + 13 + CODE_HEAD + 25 * 19.5;
  m.view.scrollTo(line25 + 19.5 - 490, m.cx); // line 25 drawn 10 px above the bottom: inside the 72 px the caret keeps clear of
  const offset = m.view.offset;
  await clickAt(m, { x: X + 300, y: line25 - offset + 5 });
  const field = m.view.field, end = code.indexOf("line 25") + 7;
  assert.deepEqual(field.selection, { start: end, end }, "past the line's end: its end");
  assert.equal(m.view.offset, offset, "the click moves nothing: the line stays under the pointer");
  const inWindow = () => {
    const row = field.value().slice(0, field.selection.start).split("\n").length - 1, y = 28 + 24 + 14 + 13 + CODE_HEAD + row * 19.5;
    return y >= m.view.offset + 24 && y + 19.5 <= m.view.offset + 500 - 72;
  };
  for (const ch of ["x", "\n", "y", "\n", "\n", "z", "\n", "\n"]) {
    field.type(ch, m.cx);
    assert.ok(inWindow(), `after ${JSON.stringify(ch)}: offset ${m.view.offset}`);
  }
  assert.match(m.view.text, /line 25x\ny\n\nz\n\n\nline 26/);
});

test("a selected_range() that throws leaves the caret unknown: Enter splits nothing, and typing goes on", async () => {
  const m = await page("Hello world\n", { 0: 24 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 10 });
  const field = m.view.field;
  field.selected_range = () => { throw new Error("boom"); };
  field.select(5);
  keyUp(m, "right");
  await flush();
  assert.equal(m.view.known.valid, false, "the caret is not known after a read that failed");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello world\n", "no split at a guessed caret");
  field.type("!", m.cx);
  assert.equal(m.view.text, "Hello! world\n");
});

test("change events arrive in the live order, after the handler: typing is taken in once, our own edit's change adds nothing, a key-up writes nothing", async () => {
  const m = await page("Hello\n", { 0: 24 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 10 });
  liveFields(true, m.cx);
  try {
    const field = m.view.field;
    field.select(5);
    field.type("!", m.cx);
    assert.equal(m.view.text, "Hello\n", "not yet: the change comes after this handler");
    await flush();
    assert.equal(m.view.text, "Hello!\n");
    act(m, "mdb-shift-enter");
    assert.equal(m.view.text, "Hello!\\\n\n", "written at once, from the field's value");
    await flush();
    assert.equal(m.view.text, "Hello!\\\n\n", "its change, arriving later, adds nothing");
    const log = field.log.length;
    keyUp(m, "left");
    await flush();
    assert.deepEqual([m.view.text, field.log.slice(log)], ["Hello!\\\n\n", []]);
  } finally {
    liveFields(false);
  }
});

test("a set_value the field refuses while opening a code block leaves the file read-only, nothing open", async () => {
  const m = await page("```\nx\n```\n", { 0: 70 });
  m.view.loose.set_value = () => { throw new Error("invalid utf-8"); };
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 20 });
  assert.equal(m.view.activeKey, null);
  assert.equal(m.status(), "Read-only: unusual characters");
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 20 });
  assert.equal(m.view.activeKey, null, "a read-only page opens nothing");
});

test("a value a text block's field refuses leaves the file read-only: its text blocks are drawn as text and nothing opens", async () => {
  TextareaState.prototype.set_value = function (next) {
    if ((typeof next === "string" ? next : next.text) === "Hello") throw new Error("invalid utf-8");
    return Object.getPrototypeOf(TextareaState.prototype).set_value.call(this, next);
  };
  let m;
  try { m = await page("Hello\n\nWorld\n", { 0: 24, 1: 38 }); } finally { delete TextareaState.prototype.set_value; }
  assert.equal(m.status(), "Read-only: unusual characters");
  assert.deepEqual([m.view.blockFields.size, viewAt(m, 0)?.markdown, viewAt(m, 1)?.markdown], [0, "Hello", "World"], "drawn as text, fields let go");
  await clickAt(m, { x: X + 20, y: topOf(m, 1) + 20 });
  assert.equal(m.view.activeKey, null, "a read-only page opens nothing");
});

test("a note on another machine draws its text blocks as fields, and a click edits the one clicked", async () => {
  state.disk.set(FILE, "Plain words\n");
  const m = await mount({ machine: "devbox" });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24 });
  calibrate(m);
  assert.equal(inputOf(m, 0).state, m.view.blockField(keyAt(m, 0)));
  hover(m, { x: X + 20, y: topOf(m, 0) + 5 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 5 });
  assert.equal(m.view.activeKey, keyAt(m, 0));
});

test("Cmd+Z on a note on another machine takes back what was typed", async () => {
  const m = await mount({ machine: "devbox", disk: "Intro\n\nEnd\n" });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  typed(m, " text");
  assert.equal(m.view.text, "Intro text\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro\n\nEnd\n");
});

const editing =m => [m.view.activeKey, m.view.field.value(), m.view.field.selection];
// The user moves the caret in the field being edited to `at`, and the key-up reads it out.
async function caretTo(m, at) {
  m.view.field.select(at);
  keyUp(m, "right");
  await flush();
}

test("Cmd+Z right after a typed '# ' gives back #Title, the paragraph open with the caret after the #; Cmd+Shift+Z makes the heading again", async () => {
  const m = await page("Title\n\nBody\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  const field = m.view.field;
  field.select(0);
  field.type("#", m.cx);
  field.type(" ", m.cx);
  assert.equal(m.view.doc.blocks[0].kind, "heading");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "#Title\n\nBody\n");
  assert.equal(m.view.doc.blocks[0].kind, "paragraph");
  assert.deepEqual(editing(m), [keyAt(m, 0), "#Title", { start: 1, end: 1 }]);
  assert.equal(field.focused, true);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Title\n\nBody\n", keyAt(m, 0), "Title", { start: 0, end: 0 }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Title\n\nBody\n", "nothing more to undo");
  act(m, "mdb-redo");
  act(m, "mdb-redo");
  assert.equal(m.view.text, "# Title\n\nBody\n");
  assert.deepEqual([m.view.doc.blocks[0].kind, ...editing(m)], ["heading", keyAt(m, 0), "Title", { start: 0, end: 0 }]);
  await m.save();
  assert.equal(state.disk.get(FILE), "# Title\n\nBody\n");
});

test("Cmd+Z after typing in two blocks walks back across both, the caret in each; Cmd+Shift+Z walks forward again", async () => {
  const m = await page("Alpha\n\nBeta\n\nGamma\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(5);
  m.view.field.type(" one", m.cx);
  await clickAt(m, { x: X + 2, y: topOf(m, 2) + 14 + 10 });
  m.view.field.select(5);
  m.view.field.type(" two", m.cx);
  assert.equal(m.view.text, "Alpha one\n\nBeta\n\nGamma two\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Alpha one\n\nBeta\n\nGamma\n", keyAt(m, 2), "Gamma", { start: 5, end: 5 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Alpha\n\nBeta\n\nGamma\n", keyAt(m, 0), "Alpha", { start: 5, end: 5 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Alpha one\n\nBeta\n\nGamma\n", keyAt(m, 0), "Alpha one", { start: 9, end: 9 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Alpha one\n\nBeta\n\nGamma two\n", keyAt(m, 2), "Gamma two", { start: 9, end: 9 }]);
  m.view.field.type("!", m.cx);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Alpha one\n\nBeta\n\nGamma two\n", "a key typed after a redo is its own entry");
});

test("typing in Markdown, Cmd+E, then Cmd+Z in Reading undoes that typing; with no block open the root takes Cmd+Z and Cmd+Shift+Z", async () => {
  const m = await page("One\n\nTwo\n", { 0: 24, 1: 38 });
  await m.key("cmd-e");
  await m.type("One\n\nTwo more\n");
  await m.key("cmd-e");
  assert.equal(m.view.mode, "reading");
  escape(m);
  const stopped = m.cx.stopped;
  await m.key("cmd-z");
  assert.equal(m.cx.stopped, stopped + 1);
  assert.deepEqual([m.view.text, ...editing(m)], ["One\n\nTwo\n", keyAt(m, 1), "Two", { start: 3, end: 3 }]);
  escape(m);
  await m.key("cmd-shift-z");
  assert.equal(m.view.text, "One\n\nTwo more\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "One\n\nTwo\n", "and from the field, by the key table");
  await m.save();
  assert.equal(state.disk.get(FILE), "One\n\nTwo\n");
});

test("Cmd+Z in Markdown takes the change back in the source by set_selected_range and replace, never set_value; the caret goes where it was", async () => {
  const doc = Array.from({ length: 60 }, (_, i) => `Line ${i}`).join("\n\n") + "\n";
  const m = await mount({ disk: doc });
  await m.click("md-markdown");
  const field = m.view.source, at = doc.indexOf("Line 50") + 7;
  await m.type(`${doc.slice(0, at)} and more${doc.slice(at)}`);
  const log = field.log.length;
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
  assert.equal(field.value(), doc);
  assert.deepEqual(field.log.slice(log), [["set_selected_range", { start: at, end: at + 9 }], ["replace", ""], ["set_selected_range", { start: at, end: at }], ["replace", ""]]);
  assert.deepEqual(field.selection, { start: at, end: at });
  await flush();
  assert.equal(m.view.text, doc, "its change events are ours");
  act(m, "mdb-redo");
  assert.equal(field.value(), `${doc.slice(0, at)} and more${doc.slice(at)}`);
  assert.ok(!field.log.slice(log).some(([call]) => call === "set_value"));
  assert.deepEqual(field.selection, { start: at + 9, end: at + 9 });
});

test("in the live event order, the changes that Cmd+Z's edit of the source and of a block cause later are recognised as ours", async () => {
  const m = await page("One\n\nTwo\n", { 0: 24, 1: 38 });
  await m.click("md-markdown");
  await m.type("One!\n\nTwo\n");
  liveFields(true, m.cx);
  try {
    act(m, "mdb-undo");
    await flush();
    assert.deepEqual([m.view.text, m.view.source.value(), m.view.history.canRedo], ["One\n\nTwo\n", "One\n\nTwo\n", true]);
    act(m, "mdb-redo");
    await flush();
    assert.deepEqual([m.view.text, m.view.source.value(), m.view.history.canUndo, m.view.history.canRedo], ["One!\n\nTwo\n", "One!\n\nTwo\n", true, false]);
    await m.click("md-markdown");
    await flush();
    const field = m.view.field;
    field.select(4);
    field.type("?", m.cx);
    await flush();
    act(m, "mdb-undo");
    await flush();
    assert.deepEqual([m.view.text, field.value(), m.view.history.canRedo], ["One!\n\nTwo\n", "One!", true]);
  } finally {
    liveFields(false);
  }
});

test("a CRLF file: Cmd+Z in Markdown puts back the CRLF bytes, and the field keeps showing \\n", async () => {
  const disk = "# Plan\r\n\r\nstep\r\n";
  const m = await mount({ disk });
  await m.click("md-markdown");
  await m.type("# Plan\n\nstep\nnext\n");
  assert.equal(m.view.text, "# Plan\r\n\r\nstep\r\nnext\r\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.source.value()], [disk, "# Plan\n\nstep\n"]);
  await m.save();
  assert.equal(state.disk.get(FILE), disk);
});

test("pasting '- fix parser / - add test' into an empty task gives two bullet items in its place, one Cmd+Z takes it back", async () => {
  const doc = "Intro\n\n- [ ] \n\nEnd\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 24 + 20, y: topOf(m, 1) + 14 + 10 });
  assert.deepEqual(editing(m).slice(0, 2), [keyAt(m, 1), ""]);
  m.cx.held = "- fix parser\r\n- add test\r\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Intro\n\n- fix parser\n- add test\n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, Boolean(b.task)]), [["paragraph", false], ["item", false], ["item", false], ["paragraph", false]]);
  assert.deepEqual(editing(m), [keyAt(m, 2), "add test", { start: 8, end: 8 }], "the caret at the end of what was pasted");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
  await m.save();
  assert.equal(state.disk.get(FILE), doc);
});

test("a paste into the empty paragraph below the last block writes its lines there; into a paragraph emptied by typing, in its place", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  assert.ok(m.view.pending);
  m.cx.held = "- fix parser\n- add test";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Intro\n\n- fix parser\n- add test\n");
  assert.deepEqual([m.view.pending, ...editing(m)], [null, keyAt(m, 2), "add test", { start: 8, end: 8 }]);
  reset();
  const e = await page("Intro\n\nOld words\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(e, { x: X + 2, y: topOf(e, 1) + 14 + 10 });
  e.view.field.select(0, 9);
  e.view.field.type("", e.cx);
  e.cx.held = "## Notes\nfoo";
  act(e, "mdb-paste");
  assert.equal(e.view.text, "Intro\n\n## Notes\nfoo\n\nEnd\n");
  assert.deepEqual(e.view.doc.blocks.map(b => b.kind), ["paragraph", "heading", "paragraph", "paragraph"]);
  assert.deepEqual(editing(e), [keyAt(e, 2), "foo", { start: 3, end: 3 }]);
  act(e, "mdb-undo");
  assert.equal(e.view.text, "Intro\n\n\n\nEnd\n", "the paste was one entry");
  act(e, "mdb-undo");
  assert.equal(e.view.text, "Intro\n\nOld words\n\nEnd\n");
});

test("pasting three paragraphs and a list into the middle of a paragraph gives those blocks, the text after the caret at the end; '## Notes / foo' at its end, a heading and a paragraph after it", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  await caretTo(m, 6);
  m.cx.held = "First para.\n\nSecond para.\n\nThird para.\n\n- one\n- two\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Hello First para.\n\nSecond para.\n\nThird para.\n\n- one\n- twoworld.\n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "paragraph", "paragraph", "item", "item", "paragraph"]);
  assert.deepEqual(editing(m), [keyAt(m, 4), "twoworld.", { start: 3, end: 3 }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello world.\n\nEnd\n");
  await caretTo(m, 12);
  m.cx.held = "## Notes\nfoo\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Hello world.\n\n## Notes\nfoo\n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "heading", "paragraph", "paragraph"]);
  assert.deepEqual(editing(m), [keyAt(m, 2), "foo", { start: 3, end: 3 }], "at the end: no empty paragraph after it");
});

test("a list pasted into a quote stays in it", async () => {
  const m = await page("> Quoted text here\n\nEnd\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 10 });
  await caretTo(m, 16);
  m.cx.held = "- one\n- two";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "> Quoted text here\n>\n> - one\n> - two\n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["quote", "paragraph"]);
  assert.equal(m.view.activeKey, keyAt(m, 0));
});

test("pasting an image (no text on the clipboard) does nothing; text on one line, or into a raw block, is typed as it is", async () => {
  const m = await page("Hello\n\n```\ncode\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await clickAt(m, { x: X + 20, y: topOf(m, 0) + 10 });
  const field = m.view.field, log = field.log.length;
  m.cx.held = undefined;
  act(m, "mdb-paste");
  assert.deepEqual([m.view.text, field.log.length, m.view.history.canUndo], ["Hello\n\n```\ncode\n```\n", log, false]);
  await caretTo(m, 5);
  m.cx.held = " there\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Hello there\n\n```\ncode\n```\n", "a line break ending the clipboard's text is left out");
  await clickAt(m, { x: X + 15 + 4 * 7.8, y: topOf(m, 1) + 14 + 13 + 5 });
  assert.equal(m.view.activeKey, keyAt(m, 1));
  await caretTo(m, 0);
  m.cx.held = "more\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Hello there\n\n```\nmore\ncode\n```\n", "a raw block takes the clipboard's text exactly");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello there\n\n```\ncode\n```\n", "a paste is an entry of its own");
});

test("after an agent ticks a box elsewhere, Cmd+Z still undoes the user's typing and leaves the tick", async () => {
  const m = await page("Intro\n\n- [ ] task\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(5);
  m.view.field.type(" text", m.cx);
  await m.save();
  state.disk.set(FILE, "Intro text\n\n- [x] task\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "Intro text\n\n- [x] task\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Intro\n\n- [x] task\n", keyAt(m, 0), "Intro", { start: 5, end: 5 }]);
  await m.save();
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "Intro\n\n- [x] task\n", expected: "Intro text\n\n- [x] task\n" });
  act(m, "mdb-redo");
  assert.equal(m.view.text, "Intro text\n\n- [x] task\n");
});

test("an agent's change that overlaps an entry drops that entry and the older ones: Cmd+Z never takes back their text", async () => {
  const m = await page("Intro\n\nBody\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(5);
  m.view.field.type(" text", m.cx);
  await m.save();
  state.disk.set(FILE, "Intro tExt\n\nBody\n");
  await m.touch([FILE]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro tExt\n\nBody\n");
  await m.save();
  assert.equal(state.disk.get(FILE), "Intro tExt\n\nBody\n");
  assert.equal(calls.writeTextFile.length, 1, "only the user's own save");
});

test("a dirty buffer and a disk change elsewhere merge: no banner, the field untouched, saved over their text; Cmd+Z undoes only the user's typing", async () => {
  const m = await page("Intro\n\n- [ ] task\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  const key = keyAt(m, 0), field = m.view.field;
  field.select(5);
  field.type(" typed", m.cx);
  const log = field.log.length;
  state.disk.set(FILE, "Intro\n\n- [x] task\n\nEnd\nAgent line\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "Intro typed\n\n- [x] task\n\nEnd\nAgent line\n");
  assert.equal(m.banner(), "");
  assert.deepEqual([m.view.conflict, m.view.disk, m.status()], [null, "Intro\n\n- [x] task\n\nEnd\nAgent line\n", "Unsaved"]);
  assert.deepEqual([m.view.activeKey, field.log.slice(log)], [key, []], "the block being edited is not touched");
  field.type("!", m.cx);
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "Intro typed!\n\n- [x] task\n\nEnd\nAgent line\n", expected: "Intro\n\n- [x] task\n\nEnd\nAgent line\n" }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro typed\n\n- [x] task\n\nEnd\nAgent line\n", "a change from outside ends the typing run");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro\n\n- [x] task\n\nEnd\nAgent line\n");
});

test("a dirty buffer and a disk change to the same line: the Changed on disk banner, the buffer kept, nothing written", async () => {
  const m = await page("Intro\n\nEnd\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(5);
  m.view.field.type(" mine", m.cx);
  state.disk.set(FILE, "Intro theirs\n\nEnd\n");
  await m.touch([FILE]);
  assert.match(m.banner(), /Changed on disk/);
  assert.deepEqual([m.view.text, m.view.conflict, m.view.disk], ["Intro mine\n\nEnd\n", "Intro theirs\n\nEnd\n", "Intro\n\nEnd\n"]);
  await m.save();
  assert.deepEqual(calls.writeTextFile, []);
  state.disk.set(FILE, "Intro\n\nEnd\nAgent line\n");
  await m.touch([FILE]);
  assert.equal(m.banner(), "", "their next change keeps apart from mine: merged, and the banner goes");
  assert.equal(m.view.text, "Intro mine\n\nEnd\nAgent line\n");
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "Intro mine\n\nEnd\nAgent line\n", expected: "Intro\n\nEnd\nAgent line\n" }]);
});

test("a change elsewhere that the watcher sees while our write is out is merged once the write answers: no banner, the refused write is no error, the buffer is saved over theirs", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.equal(writes.length, 1);
  state.disk.set(FILE, "alpha\nbeta\ngamma\n"); // an agent wrote before our write landed
  await m.touch([FILE]);
  assert.equal(m.banner(), "");
  assert.deepEqual([m.view.conflict, m.view.text, m.view.disk], [null, "alpha!\nbeta\n", "alpha\nbeta\n"], "their text may be built on ours: it waits");
  writes[0].land(); // refused: the file has their text
  await fired;
  await flush();
  assert.deepEqual([m.banner(), m.view.conflict, m.view.saveError, m.status()], ["", null, null, "Unsaved"]);
  assert.deepEqual([m.view.text, m.view.disk], ["alpha!\nbeta\ngamma\n", "alpha\nbeta\ngamma\n"]);
  await m.save();
  assert.deepEqual([writes.length, writes[1].text, writes[1].expected], [2, "alpha!\nbeta\ngamma\n", "alpha\nbeta\ngamma\n"]);
  writes[1].land();
  await flush();
  assert.equal(state.disk.get(FILE), "alpha!\nbeta\ngamma\n");
});

test("a write refused for a change elsewhere in the file merges that change: no banner, and the next write expects their text", async () => {
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  state.disk.set(FILE, "alpha\nbeta\ngamma\n"); // the watcher has not told us yet
  await m.save();
  assert.deepEqual([m.banner(), m.view.conflict, m.view.saveError, m.view.text], ["", null, null, "alpha!\nbeta\ngamma\n"]);
  await m.save();
  assert.deepEqual(calls.writeTextFile, [
    { path: FILE, text: "alpha!\nbeta\n", expected: "alpha\nbeta\n" },
    { path: FILE, text: "alpha!\nbeta\ngamma\n", expected: "alpha\nbeta\ngamma\n" },
  ]);
  assert.equal(state.disk.get(FILE), "alpha!\nbeta\ngamma\n");
});

test("their change on top of our landed write, seen before the write answered, is looked at again after it: merged, no banner", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  await m.type("alpha!\nbeta!\n");
  state.disk.set(FILE, "alpha!\nbeta\ngamma\n"); // our write landed and an agent wrote over it; our answer is not back yet
  await m.touch([FILE]);
  writes[0].answer();
  await fired;
  await flush();
  assert.deepEqual([m.banner(), m.view.conflict, m.view.text, m.view.disk], ["", null, "alpha!\nbeta!\ngamma\n", "alpha!\nbeta\ngamma\n"]);
  await m.save();
  assert.deepEqual([writes.length, writes[1].text, writes[1].expected], [2, "alpha!\nbeta!\ngamma\n", "alpha!\nbeta\ngamma\n"]);
});

test("their change on top of our landed write, seen before its answer, is not merged against the text that write replaced: no line twice, no banner", async () => {
  for (const ending of ["answer", "close"]) {
    reset();
    const writes = slowWrites();
    const m = await mount({ disk: "alpha\nbeta\n" });
    await m.click("md-markdown");
    await m.type("alpha\nbeta\ngamma\n");
    const fired = fire_timers(m.cx, { ms: 700 });
    await flush();
    state.disk.set(FILE, "ALPHA\nbeta\ngamma\n"); // our write landed, and an agent changed line 1 on top of it
    await m.touch([FILE]);
    assert.deepEqual([m.view.text, m.banner()], ["alpha\nbeta\ngamma\n", ""], `${ending}: it waits for the write's answer`);
    if (ending === "close") {
      const closed = m.view.close(m.cx);
      for (let i = 1; i <= 2; i++) {
        await flush();
        writes[i]?.land();
      }
      await closed;
      assert.equal(state.disk.get(FILE), "ALPHA\nbeta\ngamma\n", "closing writes nothing over their line");
      continue;
    }
    writes[0].answer();
    await fired;
    await flush();
    assert.deepEqual([m.view.text, m.view.disk, m.banner(), m.status()], ["ALPHA\nbeta\ngamma\n", "ALPHA\nbeta\ngamma\n", "", "Saved"]);
    await m.save();
    assert.equal(writes.length, 1, "nothing left to write");
  }
});

test("an agent that read the file before our landed write and wrote over it: their text is the file, no line twice, nothing of ours written over it", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  state.disk.set(FILE, "alpha\nbeta\ngamma\n"); // ours landed, then their write from the old text replaced it
  await m.touch([FILE]);
  writes[0].answer();
  await fired;
  await flush();
  assert.deepEqual([m.view.text, m.view.disk, m.view.conflict, m.banner()], ["alpha\nbeta\ngamma\n", "alpha\nbeta\ngamma\n", null, ""]);
  await m.save();
  assert.equal(writes.length, 1, "no write over their text");
});

test("a refused write whose file change merges while the user types in Markdown: the typing whose change event is still on its way is kept", async () => {
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  state.disk.set(FILE, "alpha\nbeta\ngamma\n"); // the watcher has not told us yet
  const reads = [];
  state.readTextFile = () => new Promise(done => reads.push(done));
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  assert.equal(reads.length, 1, "the refused write looks at the file");
  liveFields(true, m.cx);
  try {
    m.view.source.select(11);
    m.view.source.type("?", m.cx);
    reads[0]("alpha\nbeta\ngamma\n");
    await fired;
    await flush();
  } finally {
    liveFields(false);
  }
  assert.deepEqual([m.view.text, m.view.source.value(), m.banner()], ["alpha!\nbeta?\ngamma\n", "alpha!\nbeta?\ngamma\n", ""]);
});

test("the buffer typed back to the file's text while a write is out, and an agent appends a line: refused, their line is taken, no banner", async () => {
  const writes = slowWrites();
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  await m.type("alpha!\nbeta\n");
  const fired = fire_timers(m.cx, { ms: 700 });
  await flush();
  await m.type("alpha\nbeta\n");
  state.disk.set(FILE, "alpha\nbeta\ngamma\n"); // the watcher has not told us yet
  writes[0].land(); // refused: the file has their text
  await fired;
  await flush();
  assert.deepEqual([m.view.text, m.view.disk, m.view.conflict, m.banner(), m.status()], ["alpha\nbeta\ngamma\n", "alpha\nbeta\ngamma\n", null, "", "Saved"]);
  await m.save();
  assert.equal(writes.length, 1);
});

test("a merged change inside the block being edited: the field takes the merged text with the caret on its text, and typing goes on in it", async () => {
  const m = await page("Line one\nline two\n\nEnd\n", { 0: 48, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  const field = m.view.field;
  field.select(17);
  field.type(" typed", m.cx);
  assert.equal(m.view.text, "Line one\nline two typed\n\nEnd\n");
  state.disk.set(FILE, "Line ONE\nline two\n\nEnd\n");
  await m.touch([FILE]);
  assert.equal(m.banner(), "");
  assert.equal(m.view.text, "Line ONE\nline two typed\n\nEnd\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "Line ONE line two typed", { start: 23, end: 23 }]);
  field.type("!", m.cx);
  await m.save();
  assert.deepEqual(calls.writeTextFile, [{ path: FILE, text: "Line ONE\nline two typed!\n\nEnd\n", expected: "Line ONE\nline two\n\nEnd\n" }]);
});

test("a merge in Markdown goes into the source as an edit of the field; its caret stays on its text", async () => {
  const m = await mount({ disk: "alpha\nbeta\n" });
  await m.click("md-markdown");
  const field = m.view.source;
  await m.type("alpha!\nbeta\n");
  assert.deepEqual(field.selection, { start: 6, end: 6 });
  const log = field.log.length;
  state.disk.set(FILE, "intro\nalpha\nbeta\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "intro\nalpha!\nbeta\n");
  assert.equal(m.banner(), "");
  const applied = field.log.slice(log).map(([call]) => call);
  assert.ok(applied.includes("replace") && !applied.includes("set_value"), "an edit of the field, never set_value, which would scroll it to the top");
  assert.deepEqual(field.selection, { start: 12, end: 12 });
  await m.save();
  assert.deepEqual(calls.writeTextFile.at(-1), { path: FILE, text: "intro\nalpha!\nbeta\n", expected: "intro\nalpha\nbeta\n" });
});

test("typing a new paragraph below the last block is one Cmd+Z: the paragraph goes, and the caret goes back to the block above", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  for (const c of "Hello") m.view.field.type(c, m.cx);
  assert.equal(m.view.text, "Intro\n\nHello\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Intro\n", keyAt(m, 0), "Intro", { start: 5, end: 5 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Intro\n\nHello\n", keyAt(m, 1), "Hello", { start: 5, end: 5 }]);
});

test("Cmd+Z discards an empty paragraph opened below the last block, with the newest entry; with nothing to undo it stays", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  act(m, "mdb-undo");
  assert.ok(m.view.pending, "nothing to undo: the paragraph stays open");
  escape(m);
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(5);
  m.view.field.type("!", m.cx);
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  assert.ok(m.view.pending);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.pending, m.view.text, ...editing(m)], [null, "Intro\n", keyAt(m, 0), "Intro", { start: 5, end: 5 }]);
});

test("a fence typed and closed on leaving is one Cmd+Z with the fence it closed", async () => {
  const m = await page("Run it\n\nNext\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  m.view.field.select(0);
  m.view.field.type("```", m.cx);
  escape(m);
  assert.equal(m.view.text, "```Run it\n```\n\nNext\n");
  await m.key("cmd-z");
  assert.equal(m.view.text, "Run it\n\nNext\n");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "paragraph"]);
});

test("ticking a box is an entry of its own, and the box is ticked back by Cmd+Z", async () => {
  const m = await page("Intro\n\n- [ ] task\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 12, y: topOf(m, 1) + 14 + 12 });
  assert.equal(m.view.text, "Intro\n\n- [x] task\n");
  await m.key("cmd-z");
  assert.equal(m.view.text, "Intro\n\n- [ ] task\n");
  await flush();
  await m.save();
  assert.equal(state.disk.get(FILE), "Intro\n\n- [ ] task\n");
});

test("Cmd+Z changes nothing on a page that cannot be written: a typed note that went read-only", async () => {
  const m = await page("Intro\n\nEnd\n", { 0: 24, 1: 38 });
  await clickAt(m, { x: X + 2, y: topOf(m, 0) + 10 });
  const field = m.view.field, setValue = field.set_value.bind(field);
  field.select(5);
  field.type(" text", m.cx);
  await m.save();
  field.set_value = value => { if (/[\ud800-\udbff](?![\udc00-\udfff])/.test(value)) throw new Error("invalid utf-8"); setValue(value); };
  state.disk.set(FILE, "\ud800Intro text\n\nEnd\n");
  await m.touch([FILE]);
  assert.equal(m.status(), "Read-only: unusual characters");
  assert.ok(m.view.history.canUndo, "the user's typing is still in the history");
  act(m, "mdb-undo");
  await m.key("cmd-z");
  await m.save();
  assert.equal(m.view.text, "\ud800Intro text\n\nEnd\n");
  assert.equal(calls.writeTextFile.length, 1, "only the save before it went read-only");
});

async function openBlock(m, i, caret) {
  const d = m.view.data.get(keyAt(m, i)), boxed = ["code", "mermaid", "table", "html", "frontmatter"].includes(d.kind) ? 13 : 0;
  await clickAt(m, { x: leftOf(m) + d.depth * 24 + (d.kind === "item" ? 24 : 0) + boxed + 4, y: topOf(m, i) + d.space + boxed + 5 });
  assert.equal(m.view.activeKey, keyAt(m, i), `block ${i} opened`);
  if (caret !== undefined) await caretTo(m, caret);
}
const pendingOf = m => (m.view.pending && m.view.activeKey === m.view.pending.key ? m.view.data.get(m.view.pending.key) : null);
// What the field reports for forward Delete at its end: a change that leaves the value as it was.
const forwardDeleteAtEnd = m => m.view.field.handlers.change({}, m.cx);
const rootKey = (m, keystroke, more = {}) => fire(must(m.tree(), "md-root"), "on_key_down", { keystroke, key: keystroke, modifiers: { ...NO_MODS }, ...more }, m.cx);
const replaces = (state, from) => state.log.slice(from).filter(([call]) => call === "replace");

test("reading the caret writes nothing to the field and adds nothing to its undo: a key-up, a mouse-up, a crossing, Enter, Cmd+E and back", async () => {
  const m = await page("Hello world\n\nSecond line\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 0);
  const field = m.view.field, source = m.view.source, from = field.log.length, undos = field.undos.length;
  field.select(5);
  keyUp(m, "right");
  await flush();
  const wrap = must(m.tree(), `md-field-${keyAt(m, 0)}`), p = { x: X + 20, y: topOf(m, 0) + 10 };
  fire(wrap, "on_mouse_down:left", press(p), m.cx);
  field.select(3);
  fire(wrap, "on_mouse_up:left", press(p), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual(m.view.known, { start: 3, end: 3, valid: true }, "read 30 ms after the mouse-up");
  assert.deepEqual([field.log.slice(from), field.undos.length], [[], undos], "a key-up and a mouse-up: nothing written, nothing to undo");
  act(m, "mdb-down");
  const second = m.view.field, crossed = second.log.length;
  assert.deepEqual([m.view.activeKey, second.selection], [keyAt(m, 1), { start: 3, end: 3 }], "crossed at the column read");
  second.select(6);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello world\n\nSecond\n\nline\n\nEnd\n");
  const third = m.view.field, opened = third.log.length;
  await m.key("cmd-e");
  const back = source.log.length;
  await m.key("cmd-e");
  const writes = (state, at) => state.log.slice(at).filter(([c]) => c !== "set_selected_range");
  assert.deepEqual([replaces(field, from), replaces(second, crossed), writes(third, opened), source.log.slice(back)], [[], [], [], []], "no field is written to read its caret");
  assert.deepEqual(third.log.filter(([c]) => c === "set_value"), [["set_value", "line"]], "the new block's field got its value once, when it was made");
});

test("Enter, Up and Cmd+E act on a caret the mod was not told of (no event reached it), read without writing to the field", async () => {
  const m = await page("Hello world\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 2);
  const field = m.view.field, from = field.log.length;
  field.select(5);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello\n\nworld\n\nNext\n", "Enter splits there");
  assert.deepEqual(replaces(field, from), []);
  reset();
  const u = await page("Above words\n\nHello world\n", { 0: 24, 1: 38 });
  await openBlock(u, 1, 0);
  u.view.field.select(4);
  act(u, "mdb-up");
  assert.deepEqual([u.view.activeKey, u.view.field.selection], [keyAt(u, 0), { start: 4, end: 4 }], "Up crosses at its column");
  await openBlock(u, 1, 0);
  const second = u.view.field, read = second.log.length;
  second.select(6);
  await u.key("cmd-e");
  const at = u.view.text.indexOf("world");
  assert.deepEqual([u.view.mode, u.view.source.selection], ["markdown", { start: at, end: at }], "Cmd+E puts the source caret there");
  assert.deepEqual(second.log.slice(read), []);
  u.view.source.select(2);
  await u.key("cmd-e");
  assert.deepEqual([u.view.mode, u.view.activeKey, u.view.field.selection], ["reading", keyAt(u, 0), { start: 2, end: 2 }], "and back");
});

test("offsets after an astral character map to the right place in the file: Cmd+E there and back, then Enter", async () => {
  const doc = "Intro 😀\n\nHi 😀 there\n";
  const m = await page(doc, { 0: 24, 1: 38 });
  await openBlock(m, 1, 0);
  const field = m.view.field, from = field.log.length, after = "Hi 😀 ".length, at = doc.indexOf("there");
  assert.equal(after, 6, "the emoji is two UTF-16 units");
  field.select(after);
  await m.key("cmd-e");
  assert.deepEqual(m.view.source.selection, { start: at, end: at });
  await m.key("cmd-e");
  assert.deepEqual([m.view.activeKey, field.selection], [keyAt(m, 1), { start: after, end: after }]);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro 😀\n\nHi 😀\n\nthere\n");
  assert.deepEqual(replaces(field, from), []);
});

test("Enter at the end of an item continues the list; on the empty item it moves out a level, then out of the list; empty blocks write nothing", async () => {
  const m = await page("- a\n  - b\n\nEnd\n", { 0: 24, 1: 30, 2: 38 });
  await openBlock(m, 1, 1);
  act(m, "mdb-enter");
  const p = m.view.pending, d = pendingOf(m);
  assert.ok(d, "an empty item, not written yet, being edited");
  assert.deepEqual(m.view.order, [keyAt(m, 0), keyAt(m, 1), p.key, keyAt(m, 2)], "drawn under b, before End");
  assert.deepEqual([d.kind, d.depth, d.marker, d.space], ["item", 1, "ring", 6]);
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.focused], ["- a\n  - b\n\nEnd\n", "", true]);
  m.view.field.type("c", m.cx);
  assert.equal(m.view.text, "- a\n  - b\n  - c\n\nEnd\n", "the list goes on");
  assert.deepEqual(editing(m), [keyAt(m, 2), "c", { start: 1, end: 1 }]);
  act(m, "mdb-enter");
  act(m, "mdb-enter");
  assert.deepEqual([pendingOf(m).kind, pendingOf(m).depth, pendingOf(m).marker], ["item", 0, "dot"], "the empty item moved out a level");
  act(m, "mdb-enter");
  assert.deepEqual([pendingOf(m).kind, pendingOf(m).depth, pendingOf(m).marker], ["paragraph", 0, null], "and out of the list");
  assert.equal(m.view.text, "- a\n  - b\n  - c\n\nEnd\n", "nothing written for them");
  m.view.field.type("d", m.cx);
  assert.equal(m.view.text, "- a\n  - b\n  - c\n\nd\n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.depth]), [["item", 0], ["item", 1], ["item", 1], ["paragraph", 0], ["paragraph", 0]]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["- a\n  - b\n  - c\n\nEnd\n", keyAt(m, 2), "c", { start: 1, end: 1 }], "one Cmd+Z takes the paragraph away");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["- a\n  - b\n\nEnd\n", keyAt(m, 1), "b", { start: 1, end: 1 }], "and one the item");
  act(m, "mdb-enter");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.pending, ...editing(m)], [null, keyAt(m, 1), "b", { start: 1, end: 1 }], "Cmd+Z right after Enter goes back to where it was pressed");
  assert.equal(m.view.history.canRedo, true, "and leaves the history as it was");
});

test("Enter at the end of a 'Phase 2' item with two sub-steps puts the new item first among them", async () => {
  const doc = "- [ ] Phase 2\n  - [ ] write tests\n  - [ ] run tests\n- [ ] Phase 3\n";
  const m = await page(doc, { 0: 24, 1: 30, 2: 30, 3: 30 });
  await openBlock(m, 0, 7);
  act(m, "mdb-enter");
  const d = pendingOf(m);
  assert.deepEqual([d.kind, d.depth, d.marker, d.checked], ["item", 1, "task", false]);
  assert.deepEqual(m.view.order, [keyAt(m, 0), m.view.pending.key, keyAt(m, 1), keyAt(m, 2), keyAt(m, 3)]);
  for (const ch of "plan") m.view.field.type(ch, m.cx);
  assert.equal(m.view.text, "- [ ] Phase 2\n  - [ ] plan\n  - [ ] write tests\n  - [ ] run tests\n- [ ] Phase 3\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 0), "Phase 2", { start: 7, end: 7 }], "one Cmd+Z");
});

test("Enter in the middle of a paragraph splits it with exactly one blank line, the caret at the start of the right part", async () => {
  const m = await page("Intro\n\nHello world\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1, 5);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\nHello\n\nworld\n\nEnd\n");
  assert.deepEqual(editing(m), [keyAt(m, 2), "world", { start: 0, end: 0 }]);
  m.view.field.type("big ", m.cx);
  assert.equal(m.view.text, "Intro\n\nHello\n\nbig world\n\nEnd\n");
  act(m, "mdb-undo");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Intro\n\nHello world\n\nEnd\n", keyAt(m, 1), "Hello world", { start: 5, end: 5 }], "the split is one Cmd+Z");
});

test("Enter at the start of a block opens an empty one above it, of the same kind (a paragraph above a heading)", async () => {
  const m = await page("# Title\n\n- one\n- two\n", { 0: 35, 1: 38, 2: 30 });
  await openBlock(m, 2, 0);
  act(m, "mdb-enter");
  assert.deepEqual([pendingOf(m).kind, pendingOf(m).marker], ["item", "dot"]);
  assert.deepEqual(m.view.order, [keyAt(m, 0), keyAt(m, 1), m.view.pending.key, keyAt(m, 2)]);
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "# Title\n\n- one\n- x\n- two\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["# Title\n\n- one\n- two\n", keyAt(m, 2), "two", { start: 0, end: 0 }]);
  await openBlock(m, 0, 0);
  act(m, "mdb-enter");
  assert.deepEqual([pendingOf(m).kind, m.view.order[0]], ["paragraph", m.view.pending.key]);
  m.view.field.type("Above", m.cx);
  assert.equal(m.view.text, "Above\n\n# Title\n\n- one\n- two\n");
});

test("an empty block not written yet, drawn between blocks, leaves the space above each block after it as it was", async () => {
  const m = await page("Intro\n\n- x\n  - y\n", { 0: 24, 1: 38, 2: 30 });
  const spaces = () => m.view.order.map(k => m.view.data.get(k).space);
  assert.deepEqual(spaces(), [0, 14, 6]);
  await openBlock(m, 0, 5);
  act(m, "mdb-enter");
  assert.deepEqual(spaces(), [0, 14, 14, 6], "y is still in x's list");
});

test("Shift+Enter writes a backslash and the line end, which the page draws as a line break; in a heading it is Enter", async () => {
  const m = await page("Hello world\n\n# Head line\n", { 0: 24, 1: 67 });
  await openBlock(m, 0, 5);
  act(m, "mdb-shift-enter");
  assert.equal(m.view.text, "Hello\\\n world\n\n# Head line\n", "in the middle of a paragraph, the rest of it goes below the break");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello world\n\n# Head line\n");
  await openBlock(m, 0, 11);
  act(m, "mdb-shift-enter");
  assert.equal(m.view.text, "Hello world\\\n\n\n# Head line\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Hello world\n\n# Head line\n", keyAt(m, 0), "Hello world", { start: 11, end: 11 }], "one Cmd+Z");
  act(m, "mdb-shift-enter");
  m.view.field.type("again", m.cx);
  assert.equal(m.view.text, "Hello world\\\nagain\n\n# Head line\n");
  assert.equal(m.view.field.value(), "Hello world\\\nagain", "the break shows in the field with its backslash");
  escape(m);
  assert.deepEqual([shownAt(m, 0), texts(ownField(m, 0))], ["Hello world\\\nagain", ["world\\"]], "a hard break, its backslash hidden in the word before it");
  await openBlock(m, 1, 4);
  act(m, "mdb-shift-enter");
  assert.equal(m.view.text, "Hello world\\\nagain\n\n# Head\n\nline\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello world\\\nagain\n\n# Head line\n");
});

test("Backspace at the start: an item becomes a paragraph, a paragraph joins the one above with the caret at the join, below a code block it lands at the end of its last line", async () => {
  const doc = "First\n\n- item\n\nSecond\n\n```\ncode\nmore\n```\n\nAfter\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38, 3: 14 + 26 + 2 * 19.5, 4: 38 });
  await openBlock(m, 1, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "First\n\nitem\n\nSecond\n\n```\ncode\nmore\n```\n\nAfter\n");
  assert.deepEqual([m.view.doc.blocks[1].kind, ...editing(m)], ["paragraph", keyAt(m, 1), "item", { start: 0, end: 0 }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc, "one Cmd+Z");
  await openBlock(m, 2, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "First\n\n- itemSecond\n\n```\ncode\nmore\n```\n\nAfter\n");
  assert.deepEqual(editing(m), [keyAt(m, 1), "itemSecond", { start: 4, end: 4 }], "the caret at the join");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc, "one Cmd+Z");
  await openBlock(m, 4, 0);
  act(m, "mdb-backspace-start");
  const end = "code\nmore".length;
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 3), "code\nmore", { start: end, end }], "into the code, nothing changed");
});

test("Backspace at the start of a heading or quote makes it a paragraph; of a nested item, moves it out; of an emptied paragraph, removes it", async () => {
  const m = await page("## Head\n\n> said\n\n- a\n  - b\n\nLast\n", { 0: 31, 1: 38, 2: 38, 3: 30, 4: 38 });
  await openBlock(m, 0, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "Head\n\n> said\n\n- a\n  - b\n\nLast\n");
  await openBlock(m, 1, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "Head\n\nsaid\n\n- a\n  - b\n\nLast\n");
  await openBlock(m, 3, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "Head\n\nsaid\n\n- a\n- b\n\nLast\n");
  assert.deepEqual(editing(m), [keyAt(m, 3), "b", { start: 0, end: 0 }]);
  await openBlock(m, 4, 0);
  m.view.field.select(0, 4);
  m.view.field.type("", m.cx);
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, ...editing(m)], ["Head\n\nsaid\n\n- a\n- b\n", keyAt(m, 3), "b", { start: 1, end: 1 }], "gone, the caret at the end of the block above");
});

test("Delete at the end merges the next paragraph; our own readouts' changes are no Delete; before a rule it removes the rule", async () => {
  const m = await page("First\n\nSecond\n\n***\n\nThird\n", { 0: 24, 1: 38, 2: 38, 3: 38 });
  liveFields(true, m.cx);
  try {
    await openBlock(m, 0, 5);
    await flush();
    assert.equal(m.view.text, "First\n\nSecond\n\n***\n\nThird\n", "the readout's two changes arrived and merged nothing");
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "FirstSecond\n\n***\n\nThird\n");
    assert.deepEqual(editing(m), [keyAt(m, 0), "FirstSecond", { start: 5, end: 5 }]);
    await caretTo(m, 11);
    await flush();
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "FirstSecond\n\nThird\n", "the rule goes");
    assert.deepEqual(editing(m), [keyAt(m, 0), "FirstSecond", { start: 11, end: 11 }]);
    act(m, "mdb-undo");
    assert.equal(m.view.text, "FirstSecond\n\n***\n\nThird\n");
    act(m, "mdb-undo");
    assert.equal(m.view.text, "First\n\nSecond\n\n***\n\nThird\n", "each a single Cmd+Z");
    await flush();
    await caretTo(m, 2);
    await flush();
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "First\n\nSecond\n\n***\n\nThird\n", "not at the end: nothing to join");
    await caretTo(m, 5);
    await flush();
    act(m, "mdb-shift-enter");
    await flush();
    assert.equal(m.view.text, "First\\\n\n\nSecond\n\n***\n\nThird\n", "the change our own line break causes, the caret at the end, is no Delete");
  } finally {
    liveFields(false);
  }
});

test("Down from a one-row block into a one-row code block keeps the column; into a longer one it lands at the start of its first line", async () => {
  const m = await page("Intro\n\n```js\nlet a\n```\n\n```\nx\ny\n```\n", { 0: 24, 1: 14 + 26 + 19.5, 2: 14 + 26 + 2 * 19.5 });
  await openBlock(m, 0, 2);
  act(m, "mdb-down");
  assert.deepEqual(editing(m), [keyAt(m, 1), "let a", { start: 2, end: 2 }]);
  assert.equal(must(m.tree(), `md-field-${keyAt(m, 1)}`).style.key_context, `${RAW} rows=one`, "one line of code is one row: Down crosses at once");
  act(m, "mdb-down");
  assert.deepEqual(editing(m), [keyAt(m, 2), "x\ny", { start: 0, end: 0 }]);
});

test("Tab under a sibling nests the item with its children, Shift+Tab takes it back; each is a single Cmd+Z", async () => {
  const doc = "- a\n- b\n  - b1\n- c\n";
  const m = await page(doc, { 0: 24, 1: 30, 2: 30, 3: 30 });
  await openBlock(m, 1, 1);
  act(m, "mdb-tab");
  assert.equal(m.view.text, "- a\n  - b\n    - b1\n- c\n");
  assert.deepEqual([m.view.doc.blocks[1].depth, m.view.doc.blocks[2].depth, ...editing(m)], [1, 2, keyAt(m, 1), "b", { start: 1, end: 1 }]);
  act(m, "mdb-shift-tab");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "b", { start: 1, end: 1 }]);
  act(m, "mdb-tab");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "b", { start: 1, end: 1 }]);
  await openBlock(m, 0, 0);
  act(m, "mdb-tab");
  assert.equal(m.view.text, doc, "the first item has no sibling to go under");
});

test("Tab on a paragraph after an item makes it the item's continuation, Shift+Tab moves it out again; a heading takes no Tab", async () => {
  const doc = "- item\n\npara\n\n# Head\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 67 });
  await openBlock(m, 1, 2);
  act(m, "mdb-tab");
  assert.equal(m.view.text, "- item\n\n  para\n\n# Head\n");
  assert.deepEqual([m.view.doc.blocks[1].depth, ...editing(m)], [1, keyAt(m, 1), "para", { start: 2, end: 2 }]);
  act(m, "mdb-shift-tab");
  assert.equal(m.view.text, doc);
  act(m, "mdb-tab");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc, "one Cmd+Z");
  await openBlock(m, 2, 0);
  act(m, "mdb-tab");
  assert.equal(m.view.text, doc);
});

test("Tab in the source of a table kept as source selects the next cell and Shift+Tab the one before; past the last cell nothing; Tab in code with nothing indented types four spaces", async () => {
  const table = "| name | value |\n|------|-------|\n| a    | 12345 | 9 |", code = "```\nx\n```";
  const m = await page(`${table}\n\n${code}\n`, { 0: 26 + 60, 1: 14 + 26 + 19.5 });
  await openBlock(m, 0, 2);
  assert.equal(m.view.field.value(), table, "its source");
  const sel = (word, from = 0) => ({ start: table.indexOf(word, from), end: table.indexOf(word, from) + word.length });
  const a = sel("a", table.lastIndexOf("|------|"));
  act(m, "mdb-tab");
  assert.deepEqual(m.view.field.selection, sel("value"));
  act(m, "mdb-tab");
  assert.deepEqual(m.view.field.selection, a, "the first cell of the next row, past the delimiter row");
  act(m, "mdb-tab");
  assert.deepEqual(m.view.field.selection, sel("12345"));
  act(m, "mdb-tab");
  act(m, "mdb-tab");
  assert.deepEqual(m.view.field.selection, sel("9"), "past the last cell: nothing");
  act(m, "mdb-shift-tab");
  act(m, "mdb-shift-tab");
  assert.deepEqual([m.view.field.selection, m.view.known], [a, { ...a, valid: true }]);
  assert.equal(m.view.text, `${table}\n\n${code}\n`);
  await openBlock(m, 1, 0);
  act(m, "mdb-tab");
  assert.equal(m.view.text, `${table}\n\n\`\`\`\n    x\n\`\`\`\n`);
});

test("```js then Enter gives a closed code block with the caret in its empty field; one Cmd+Z gives the paragraph back", async () => {
  const m = await page("Intro\n\nx\n\nNext\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1);
  m.view.field.select(0, 1);
  m.view.field.type("```js", m.cx);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\n```js\n```\n\nNext\n");
  assert.deepEqual([m.view.doc.blocks.map(b => b.kind), ...editing(m)], [["paragraph", "code", "paragraph"], keyAt(m, 1), "", { start: 0, end: 0 }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro\n\nx\n\nNext\n", "one Cmd+Z");
  act(m, "mdb-redo");
  await openBlock(m, 1, 0);
  m.view.field.type("let a", m.cx);
  assert.equal(m.view.text, "Intro\n\n```js\nlet a\n```\n\nNext\n");
  reset();
  const e = await page("Intro\n", { 0: 24 });
  await clickAt(e, { x: X + 50, y: 28 + e.view.sums[1] + 40 });
  for (const ch of "~~~") e.view.field.type(ch, e.cx);
  act(e, "mdb-enter");
  assert.deepEqual([e.view.text, ...editing(e)], ["Intro\n\n~~~\n~~~\n", keyAt(e, 1), "", { start: 0, end: 0 }], "at the end of the file too");
});

test("Enter on an empty item at the top of a list leaves an empty paragraph in its place; one Cmd+Z brings the item back", async () => {
  const doc = "- a\n- \n- c\n";
  const m = await page(doc, { 0: 24, 1: 30, 2: 30 });
  await openBlock(m, 1);
  assert.equal(m.view.field.value(), "");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "- a\n- c\n");
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 1]);
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "- a\n\nx\n\n- c\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "- a\n- c\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "", { start: 0, end: 0 }]);
});

test("Enter in a paragraph emptied by typing leaves an empty paragraph in its place, written once something is typed", async () => {
  const m = await page("One\n\nTwo\n\nThree\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1);
  m.view.field.select(0, 3);
  m.view.field.type("", m.cx);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "One\n\nThree\n");
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 1]);
  m.view.field.type("New", m.cx);
  assert.equal(m.view.text, "One\n\nNew\n\nThree\n");
});

test("a list pasted into the empty task that Enter opened arrives as blocks in its place; one Cmd+Z takes it back", async () => {
  const m = await page("- [ ] first\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  act(m, "mdb-enter");
  m.cx.held = "- fix parser\n- add test\n";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "- [ ] first\n- fix parser\n- add test\n\nEnd\n");
  assert.deepEqual([m.view.pending, ...editing(m)], [null, keyAt(m, 2), "add test", { start: 8, end: 8 }]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "- [ ] first\n\nEnd\n");
});

test("--- then Enter gives a rule and an empty paragraph below it", async () => {
  const m = await page("Intro\n\nx\n\nNext\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1);
  m.view.field.select(0, 1);
  m.view.field.type("---", m.cx);
  act(m, "mdb-enter");
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "hr", "paragraph"]);
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 2]);
  m.view.field.type("after", m.cx);
  assert.equal(m.view.text, "Intro\n\n---\n\nafter\n\nNext\n");
});

test("Option+Up moves an item with its subtree, the caret staying in it; Option+Down moves it back; each is a single Cmd+Z", async () => {
  const doc = "- a\n- b\n  - b1\n- c\n";
  const m = await page(doc, { 0: 24, 1: 30, 2: 30, 3: 30 });
  await openBlock(m, 1, 1);
  act(m, "mdb-move-up");
  assert.equal(m.view.text, "- b\n  - b1\n- a\n- c\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "b", { start: 1, end: 1 }]);
  act(m, "mdb-move-up");
  assert.equal(m.view.text, "- b\n  - b1\n- a\n- c\n", "nothing above it at its level");
  act(m, "mdb-move-down");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "b", { start: 1, end: 1 }]);
  act(m, "mdb-move-up");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "b", { start: 1, end: 1 }]);
});

test("a drag from block 2 to block 4 selects them whole, with 4's sub-items; Cmd+C copies their source, and Backspace removes them in one splice, one Cmd+Z", async () => {
  const doc = "Zero\n\nOne\n\nTwo\n\nThree\n\n- four\n  - sub\n\nFive\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38, 3: 38, 4: 38, 5: 30, 6: 38 });
  const on = i => ({ x: X + 60, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 }), vp = () => must(m.tree(), "md-viewport");
  const began = ownField(m, 2);
  fire(must(m.tree(), `md-field-${keyAt(m, 2)}`), "on_mouse_down:left", press(on(2)), m.cx);
  fire(vp(), "on_mouse_down:left", press(on(2)), m.cx);
  began.select(1, 2);
  began.handlers.focus({}, m.cx);
  hover(m, on(2));
  assert.equal(m.view.sel, null, "inside one block its field selects its own text");
  hover(m, on(3));
  hover(m, on(4));
  fire(vp(), "on_mouse_up:left", press(on(4), { click_count: 0 }), m.cx);
  await flush();
  const t = m.tree(), selected = [0, 1, 2, 3, 4, 5, 6].filter(i => blockAt(m, i, t).style.bg === "selection");
  assert.deepEqual(selected, [2, 3, 4, 5], "block 4's sub-item goes with it");
  assert.deepEqual([blockAt(m, 2, t).style.rounded, m.view.activeKey, m.view.handle.focused], [4, null, true]);
  assert.equal(began.selection.start, began.selection.end, "the field the drag began in shows no selection");
  rootKey(m, "cmd-c");
  assert.equal(m.cx.clipboard.at(-1), "Two\n\nThree\n\n- four\n  - sub");
  const writes = calls.writeTextFile.length;
  rootKey(m, "backspace");
  assert.equal(m.view.text, "Zero\n\nOne\n\nFive\n");
  assert.equal(m.view.history.entries.length, 1, "one splice, one entry");
  assert.equal(m.view.sel, null);
  await m.save();
  assert.equal(calls.writeTextFile.length, writes + 1);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 2), "Two", { start: 0, end: 0 }]);
});

test("Shift+click selects from the block being edited; Escape, a click or a typed character clears it; Cmd+X cuts", async () => {
  const doc = "Zero\n\nOne\n\nTwo\n\nThree\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38, 3: 38 });
  const on = i => ({ x: X + 60, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 }), vp = () => must(m.tree(), "md-viewport");
  const shiftClick = i => {
    fire(vp(), "on_mouse_down:left", press(on(i), { modifiers: { ...NO_MODS, shift: true } }), m.cx);
    fire(vp(), "on_mouse_up:left", press(on(i), { modifiers: { ...NO_MODS, shift: true } }), m.cx);
  };
  await openBlock(m, 1, 1);
  shiftClick(2);
  assert.deepEqual([m.view.sel, m.view.activeKey], [{ from: keyAt(m, 1), to: keyAt(m, 2) }, null]);
  shiftClick(3);
  assert.deepEqual([...m.view.selKeys], [keyAt(m, 1), keyAt(m, 2), keyAt(m, 3)], "a second Shift+click moves the end");
  rootKey(m, "escape");
  assert.equal(m.view.sel, null);
  assert.equal(m.view.stored, null);
  await openBlock(m, 0, 0);
  escape(m);
  shiftClick(1);
  assert.deepEqual(m.view.sel, { from: keyAt(m, 0), to: keyAt(m, 1) }, "after Escape, from the block it left");
  rootKey(m, "x", { key_char: "x" });
  assert.deepEqual([m.view.sel, m.view.text], [null, doc], "a typed character only clears it");
  shiftClick(2);
  await clickAt(m, on(3));
  assert.deepEqual([m.view.sel, m.view.activeKey], [null, keyAt(m, 3)], "a click clears it and acts as usual");
  await openBlock(m, 0, 0);
  shiftClick(1);
  rootKey(m, "cmd-x");
  assert.deepEqual([m.cx.clipboard.at(-1), m.view.text], ["Zero\n\nOne", "Two\n\nThree\n"]);
  rootKey(m, "cmd-z");
  assert.equal(m.view.text, doc);
  await openBlock(m, 2, 0);
  shiftClick(3);
  rootKey(m, "delete");
  assert.equal(m.view.text, "Zero\n\nOne\n", "Delete removes them too");
  rootKey(m, "cmd-z");
  assert.equal(m.view.text, doc);
});

test("a Shift+press in the field of a block not being edited selects blocks; the field's focus does not open it", async () => {
  const m = await page("Zero words\n\nOne words\n\nTwo words\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 0, 2);
  const on = i => ({ x: X + 30, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 });
  const shifted = press(on(2), { modifiers: { ...NO_MODS, shift: true } });
  fire(must(m.tree(), `md-field-${keyAt(m, 2)}`), "on_mouse_down:left", shifted, m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", shifted, m.cx);
  ownField(m, 2).handlers.focus({}, m.cx);
  fire(must(m.tree(), `md-field-${keyAt(m, 2)}`), "on_mouse_up:left", shifted, m.cx);
  await flush();
  assert.deepEqual([m.view.sel, m.view.activeKey, m.view.handle.focused], [{ from: keyAt(m, 0), to: keyAt(m, 2) }, null, true]);
});

test("an empty block not written yet survives an agent's change elsewhere, and is written where it was opened", async () => {
  const m = await page("One\n\nTwo\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 3);
  act(m, "mdb-enter");
  const key = m.view.pending.key;
  state.disk.set(FILE, "One\n\nTwo\n\nTheirs\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.activeKey, m.view.order.indexOf(key), m.view.text], [key, 1, "One\n\nTwo\n\nTheirs\n"]);
  m.view.field.type("Mine", m.cx);
  assert.equal(m.view.text, "One\n\nMine\n\nTwo\n\nTheirs\n");
});

test("a file that can't be edited selects whole blocks for copying, and never removes them", async () => {
  const m = await mountReadOnly({ disk: "Zero\n\nOne\n\nTwo\n" });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24, 1: 38, 2: 38 });
  const on = i => ({ x: X + 60, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 }), vp = () => must(m.tree(), "md-viewport");
  fire(vp(), "on_mouse_down:left", press(on(0)), m.cx);
  hover(m, on(1));
  fire(vp(), "on_mouse_up:left", press(on(1), { click_count: 0 }), m.cx);
  rootKey(m, "cmd-x");
  rootKey(m, "backspace");
  assert.deepEqual([m.cx.clipboard.at(-1), m.view.text, calls.writeTextFile.length], ["Zero\n\nOne", "Zero\n\nOne\n\nTwo\n", 0]);
});

test("Page Down while editing moves the page by its height less 40 and keeps a caret on screen; Page Up comes back", async () => {
  const m = await tall(200);
  await openBlock(m, 1, 3);
  const caretOnScreen = () => {
    const i = m.view.at.get(m.view.activeKey), y = 28 + m.view.caretTop(i) - m.view.offset;
    return y >= 0 && y + 24 <= 200;
  };
  act(m, "mdb-pagedown");
  assert.equal(m.view.offset, 160);
  assert.equal(m.view.activeKey, keyAt(m, 5), "the block now where the caret was on the screen");
  assert.deepEqual(m.view.field.selection, { start: 0, end: 0 }, "at the start of that row");
  assert.ok(caretOnScreen());
  act(m, "mdb-pagedown");
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 9), { start: 0, end: 0 }]);
  assert.ok(caretOnScreen());
  act(m, "mdb-pagedown");
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 9), { start: 11, end: 11 }], "a page past the last block: its end");
  assert.ok(caretOnScreen());
  act(m, "mdb-pageup");
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 5), { start: 0, end: 0 }]);
  assert.ok(caretOnScreen());
  assert.equal(m.view.text, TEN);
});

test("Cmd+Enter ticks the box of the task being edited; in a code block it leaves for an empty paragraph below", async () => {
  const m = await page("- [ ] task\n\n```\ncode\n```\n\nEnd\n", { 0: 24, 1: 14 + 26 + 19.5, 2: 38 });
  await openBlock(m, 0, 2);
  act(m, "mdb-cmd-enter");
  assert.deepEqual([m.view.text, ...editing(m)], ["- [x] task\n\n```\ncode\n```\n\nEnd\n", keyAt(m, 0), "task", { start: 2, end: 2 }]);
  await openBlock(m, 1, 4);
  act(m, "mdb-cmd-enter");
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 2]);
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "- [x] task\n\n```\ncode\n```\n\nx\n\nEnd\n");
});

test("an empty item not written yet: Tab nests it under the item above and Shift+Tab takes that back; typing writes it there", async () => {
  const m = await page("- a\n- b\n\nEnd\n", { 0: 24, 1: 30, 2: 38 });
  await openBlock(m, 1, 1);
  act(m, "mdb-enter");
  act(m, "mdb-tab");
  assert.deepEqual([pendingOf(m).depth, pendingOf(m).marker], [1, "ring"]);
  act(m, "mdb-shift-tab");
  assert.deepEqual([pendingOf(m).depth, m.view.pending.steps], [0, []]);
  act(m, "mdb-tab");
  m.view.field.type("c", m.cx);
  assert.equal(m.view.text, "- a\n- b\n  - c\n\nEnd\n");
  assert.deepEqual(editing(m), [keyAt(m, 2), "c", { start: 1, end: 1 }]);
});

test("an empty block not written yet in the middle of the page goes when left, writing nothing, and the block clicked stays under the pointer", async () => {
  const m = await tall(200);
  await openBlock(m, 4, 11);
  act(m, "mdb-enter");
  const key = m.view.pending.key, drawn = m.view.order.indexOf(keyAt(m, 7));
  assert.equal(drawn, 8, "the empty paragraph is drawn after block 4");
  m.view.scrollTo(200, m.cx);
  const screenY = () => 28 + m.view.sums[m.view.at.get(keyAt(m, 7))] - m.view.offset, before = screenY();
  await clickAt(m, { x: X + 20, y: before + 14 + 10 });
  assert.deepEqual([m.view.activeKey, m.view.pending, m.view.text, m.view.order.includes(key)], [keyAt(m, 7), null, TEN, false]);
  assert.equal(screenY(), before, "the clicked block did not move");
  assert.equal(m.view.offset, 200 - 38);
});

test("Enter in a quote: a new quoted paragraph at the caret; at the end of an empty last paragraph, out of the quote", async () => {
  const m = await page("> said\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 4);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "> said\n>\n> \n\nEnd\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "said\n\n", { start: 6, end: 6 }]);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "> said\n\nEnd\n");
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 1]);
  m.view.field.type("out", m.cx);
  assert.equal(m.view.text, "> said\n\nout\n\nEnd\n");
  act(m, "mdb-undo");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "> said\n>\n> \n\nEnd\n");
});

test("a page that grows shorter under a resting pointer pulls the offset back; the block now under it is drawn by its own field", async () => {
  const m = await tall(200);
  calibrate(m);
  m.view.scrollTo(1000, m.cx);
  const pointer = { x: X + 30, y: 10 }, offset = m.view.offset;
  hover(m, pointer);
  state.disk.set(FILE, TEN.replace("\n\nParagraph 8\n\nParagraph 9", ""));
  await m.touch([FILE]);
  assert.ok(m.view.offset < offset, "the offset was pulled back");
  assert.deepEqual([m.view.hit(pointer).block.key, inputOf(m, 7)?.state.value()], [keyAt(m, 7), "Paragraph 7"]);
});

test("leaving a block (Escape, Cmd+E there and back) leaves no change event owed: the next forward Delete at a block's end merges at once", async () => {
  const m = await page("First\n\nSecond\n\nThird\n\nFourth\n", { 0: 24, 1: 38, 2: 38, 3: 38 });
  liveFields(true, m.cx);
  try {
    await openBlock(m, 0, 5);
    await flush();
    m.view.field.type("!", m.cx);
    await flush();
    keyUp(m, "1", { shift: true });
    await flush();
    escape(m);
    await flush();
    await openBlock(m, 1, 6);
    await flush();
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "First!\n\nSecondThird\n\nFourth\n", "the first Delete merges");
    keyUp(m, "left", { shift: true });
    await flush();
    await m.key("cmd-e");
    assert.equal(m.view.mode, "markdown");
    await m.key("cmd-e");
    assert.deepEqual([m.view.mode, m.view.activeKey], ["reading", keyAt(m, 1)]);
    await caretTo(m, 11);
    await flush();
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "First!\n\nSecondThirdFourth\n", "and after Cmd+E there and back");
  } finally {
    liveFields(false);
  }
});

test("a press in the field of a block below an empty block not written yet: that block goes and the pressed line stays under the pointer", async () => {
  const m = await tall(200);
  calibrate(m);
  await openBlock(m, 4, 11);
  act(m, "mdb-enter");
  const pend = m.view.pending.key, key = keyAt(m, 6);
  m.view.scrollTo(140, m.cx);
  const screenY = () => 28 + m.view.sums[m.view.at.get(key)] - m.view.offset, before = screenY();
  const p = { x: X + 20, y: before + 14 + 10 };
  assert.ok(28 + m.view.sums[m.view.at.get(pend)] - m.view.offset > 0 && p.y < 200, "both on the page");
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_down:left", press(p), m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press(p), m.cx);
  m.view.blockField(key).handlers.focus({}, m.cx);
  assert.deepEqual([m.view.activeKey, m.view.pending, m.view.order.includes(pend), m.view.text], [key, null, false, TEN]);
  assert.equal(screenY(), before, "the pressed block did not move");
});

test("'# ' typed into an empty item that Tab nested is written where it is drawn, as a heading in that item, not at the end of the note", async () => {
  const m = await page("Intro\n\n- a\n- b\n\nEnd\n", { 0: 24, 1: 38, 2: 30, 3: 38 });
  await openBlock(m, 2, 1);
  act(m, "mdb-enter");
  act(m, "mdb-tab");
  assert.equal(pendingOf(m).depth, 1);
  m.view.field.type("#", m.cx);
  assert.equal(m.view.text, "Intro\n\n- a\n- b\n\nEnd\n", "a marker alone writes nothing yet");
  m.view.field.type(" ", m.cx);
  assert.equal(m.view.text, "Intro\n\n- a\n- b\n  - # \n\nEnd\n");
  const head = m.view.doc.blocks.find(b => b.kind === "heading");
  assert.deepEqual([head.depth, ...editing(m)], [2, head.key, "", { start: 0, end: 0 }]);
  m.view.field.type("Title", m.cx);
  assert.equal(m.view.text, "Intro\n\n- a\n- b\n  - # Title\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro\n\n- a\n- b\n\nEnd\n", "one Cmd+Z");
});

test("Backspace at the start of an empty heading, quote or item leaves an empty paragraph in its place, with the caret in it", async () => {
  const typeKeys = (m, text) => { for (const ch of text) m.view.field.type(ch, m.cx); };
  const m = await page("Intro\n\nEnd\n", { 0: 24, 1: 38 });
  for (const marker of ["- ", "# ", "> "]) {
    await clickAt(m, { x: X + 50, y: 28 + m.view.sums[2] + 40 });
    typeKeys(m, marker);
    assert.equal(m.view.text, `Intro\n\nEnd\n\n${marker}\n`, `${marker}: written`);
    act(m, "mdb-backspace-start");
    assert.equal(m.view.text, "Intro\n\nEnd\n", `${marker}: the marker goes`);
    assert.deepEqual([pendingOf(m)?.kind, m.view.order.indexOf(m.view.pending?.key), m.view.field.value(), m.view.field.selection], ["paragraph", 2, "", { start: 0, end: 0 }], `${marker}: an empty paragraph where it was, being edited`);
    escape(m);
  }
  m.view.field.focused = false;
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[2] + 40 });
  typeKeys(m, "# ");
  typeKeys(m, "x");
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "Intro\n\nEnd\n\nx\n", "with text, Backspace at its start makes the heading a paragraph");
  reset();
  const h = await page("Intro\n\n## Head\n\nEnd\n", { 0: 24, 1: 60, 2: 32 });
  await openBlock(h, 1);
  h.view.field.select(0, 4);
  h.view.field.type("", h.cx);
  act(h, "mdb-backspace-start");
  assert.equal(h.view.text, "Intro\n\nEnd\n");
  assert.deepEqual([pendingOf(h)?.kind, h.view.order.indexOf(h.view.pending?.key), h.view.field.value()], ["paragraph", 1, ""], "in its place, between the two");
  h.view.field.type("Body", h.cx);
  assert.equal(h.view.text, "Intro\n\nBody\n\nEnd\n");
});

test("Page Down whose row falls on a rule that ends the note puts the caret in the block before it, with the page moved", async () => {
  const doc = Array.from({ length: 6 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n\n***\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38, 3: 38, 4: 38, 5: 38, 6: 38 }, 200);
  await openBlock(m, 2, 3);
  assert.equal(m.view.doc.blocks.at(-1).kind, "hr");
  act(m, "mdb-pagedown");
  assert.deepEqual([m.view.offset, m.view.activeKey, m.view.field.selection], [160, keyAt(m, 5), { start: 0, end: 0 }]);
  const y = 28 + m.view.caretTop(m.view.at.get(m.view.activeKey)) - m.view.offset;
  assert.ok(y >= 0 && y + 24 <= 200, "the caret on the page");
});

test("a press that moves less than a click's slop across a block's edge is no drag: the click or the editing goes on, nothing is selected", async () => {
  const m = await page("Plain words\n\nA **bold** one\n\nThird words\n", { 0: 24, 1: 38, 2: 38 });
  calibrate(m);
  const vp = () => must(m.tree(), "md-viewport"), [first, second, third] = [0, 1, 2].map(i => keyAt(m, i));
  const low = i => ({ x: X + 30, y: topOf(m, i + 1) - 2 }), nudged = p => ({ x: p.x, y: p.y + 3 });
  fire(must(m.tree(), `md-field-${first}`), "on_mouse_down:left", press(low(0)), m.cx);
  fire(vp(), "on_mouse_down:left", press(low(0)), m.cx);
  ownField(m, 0).handlers.focus({}, m.cx);
  hover(m, nudged(low(0)));
  assert.equal(m.view.hit(nudged(low(0))).block.key, second, "the pointer crossed into the next block");
  assert.deepEqual([m.view.activeKey, m.view.sel], [first, null], "still editing, nothing selected");
  fire(must(m.tree(), `md-field-${first}`), "on_mouse_up:left", press(nudged(low(0))), m.cx);
  fire(vp(), "on_mouse_up:left", press(nudged(low(0))), m.cx);
  await flush();
  fire(vp(), "on_mouse_down:left", press(low(1)), m.cx);
  hover(m, nudged(low(1)));
  assert.equal(m.view.sel, null);
  fire(vp(), "on_mouse_up:left", press(nudged(low(1))), m.cx);
  await flush();
  assert.deepEqual([m.view.activeKey, m.view.sel], [third, null], "the press on the page is a click, where the button came up");
  escape(m);
  fire(vp(), "on_mouse_down:left", press(low(1)), m.cx);
  hover(m, { x: low(1).x, y: low(1).y + 12 });
  assert.deepEqual([...m.view.selKeys], [second, third], "further, it is a drag");
});

test("Page Down after a selection the mod was not told of: the page is measured from the caret's row", async () => {
  const code = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  const m = await page(`\`\`\`\n${code.join("\n")}\n\`\`\`\n\n${TEN}`, { 0: 26 + 30 * 19.5, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, 38])) }, 200);
  await openBlock(m, 0);
  const lineStart = k => m.view.field.value().split("\n").slice(0, k).join("\n").length + 1;
  await caretTo(m, lineStart(20));
  m.view.field.select(lineStart(21), lineStart(21) + 4);
  act(m, "mdb-pagedown");
  assert.equal(m.view.activeKey, keyAt(m, 0), "a page below row 21 is still in the code block");
  assert.deepEqual(m.view.field.selection, { start: lineStart(29), end: lineStart(29) }, "160 px below the caret's row, not below the block's first row");
});

test("Backspace at the start of a raw block whose text was all deleted: it goes, the caret at the end of the block above; as the first block, an empty paragraph takes its place", async () => {
  const doc = "Above\n\n```\ncode\n```\n\nBelow\n";
  const m = await page(doc, { 0: 24, 1: 14 + 26 + 19.5, 2: 38 });
  await openBlock(m, 1);
  m.view.field.select(0, m.view.field.value().length);
  m.view.field.type("", m.cx);
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, ...editing(m)], ["Above\n\nBelow\n", keyAt(m, 0), "Above", { start: 5, end: 5 }]);
  act(m, "mdb-undo");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
  reset();
  const first = await page("```\ncode\n```\n\nBelow\n", { 0: 26 + 19.5, 1: 38 });
  await openBlock(first, 0);
  first.view.field.select(0, first.view.field.value().length);
  first.view.field.type("", first.cx);
  act(first, "mdb-backspace-start");
  assert.equal(first.view.text, "Below\n");
  assert.ok(pendingOf(first), "an empty paragraph not written yet, being edited");
  assert.equal(first.view.blocks[0], first.view.pending.block, "where the code block was");
  first.view.field.type("x", first.cx);
  assert.equal(first.view.text, "x\n\nBelow\n");
  reset();
  const fences = await page("```\n```\n\nBelow\n", { 0: 26 + 19.5, 1: 38 });
  await openBlock(fences, 0);
  act(fences, "mdb-backspace-start");
  assert.deepEqual([fences.view.text, Boolean(pendingOf(fences))], ["Below\n", true], "nothing between its fences: the same");
});

// n one-line paragraphs: block 0 is estimated at 24 px, every other block at 38 (14 above its row).
const paragraphs = n => Array.from({ length: n }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
const columnKids = (m, t = m.tree()) => must(t, "md-column").kids;
const mountedEntities =(m, t) => columnKids(m, t).flatMap(k => (k.id === "md-above" ? k.kids[0].kids : [k])).filter(k => k.kind === "entity");
const mountedOf = (m, t) => mountedEntities(m, t).map(k => m.view.at.get(k.entity.props.key));
const blockViews = m => m.cx.entities.filter(e => e.view.constructor.name === "Block");
async function measureMounted(m, h) {
  const t = m.tree();
  for (const i of mountedOf(m, t)) if (!m.view.heights.has(keyAt(m, i))) fire(blockAt(m, i, t), "on_size_change", { width: 716, height: h }, m.cx);
  await flush();
}
const firstVisible = m => {
  const s = m.view.sums, top = m.view.offset - 28;
  let i = 0;
  while (s[i + 1] <= top) i++;
  return keyAt(m, i);
};
const screenTop = (m, key) => 28 + m.view.sums[m.view.at.get(key)] - m.view.offset;
// The Column draws each mounted block where the page's tops put it (spacers stand for the blocks between; blocks drawn
// upward fill a box up from the top of the block below), mounts every block within 750 px of the page, and no other
// beyond its margin: 1500 px when the window was made, grown by blocks that measured taller, plus the 750 px it may lag.
function assertWindow(m) {
  const s = m.view.sums, n = m.view.blocks.length, top = m.view.offset - 28, bottom = top + m.view.viewH(), active = m.view.at.get(m.view.activeKey);
  let y = 0;
  const on = new Set();
  for (const k of columnKids(m)) {
    if (k.id === "md-above") {
      const run = k.kids[0];
      assert.deepEqual([run.style.absolute, run.style.left, run.style.right, run.style.bottom], [true, 0, 0, 0], "drawn from the box's bottom up");
      let b = y + k.style.h;
      for (const e of [...run.kids].reverse()) {
        const i = m.view.at.get(e.entity.props.key);
        assert.equal(b, s[i + 1], `block ${i} drawn up to the top of the next`);
        b -= s[i + 1] - s[i];
        on.add(i);
      }
      assert.equal(b, y, "the box is as tall as its blocks");
      y += k.style.h;
      continue;
    }
    if (k.kind !== "entity") { y += k.style.h; continue; }
    const i = m.view.at.get(k.entity.props.key);
    assert.equal(y, s[i], `block ${i} drawn at its top`);
    y += s[i + 1] - s[i];
    on.add(i);
  }
  assert.equal(y, s[n], "the spacers and blocks are as tall as the page");
  for (let i = 0; i < n; i++) {
    if (s[i + 1] > top - 750 && s[i] < bottom + 750) assert.ok(on.has(i), `block ${i} is near the page`);
    if (on.has(i) && i !== active) assert.ok(s[i + 1] > top - 4000 && s[i] < bottom + 4000, `block ${i} is far from the page`);
  }
  return on;
}

test("a note of 2000 blocks mounts the blocks near the page, with spacers for the rest, and makes a block's view when it first comes near; 400 blocks are all mounted", async () => {
  const few = await mount({ disk: paragraphs(400) });
  viewportOf(few, 900, 600);
  assert.equal(mountedOf(few).length, 400);
  assert.equal(columnKids(few).length, 400, "no spacers");
  const m = await mount({ disk: paragraphs(2000) });
  assert.ok(blockViews(m).length < 120, "before the viewport is measured, a window for a page of 1200 px");
  viewportOf(m, 900, 600);
  assert.equal(m.view.blocks.length, 2000);
  let on = assertWindow(m);
  assert.ok(on.has(0) && on.size < 120);
  assert.equal(blockViews(m).length, mountedOf(m).length, "views only for the blocks that were near");
  const made = blockViews(m).length;
  m.cx.notifiedEntities.length = 0;
  await m.key("end");
  assert.ok(m.cx.notifiedEntities.includes(m.view.column), "the Column draws the new window");
  on = assertWindow(m);
  assert.ok(on.has(1999) && !on.has(0));
  assert.equal(blockViews(m).length, made + on.size, "views for the blocks that came near; the others are kept");
  assert.ok(blockViews(m).every(e => !e.released));
  const key = firstVisible(m), y = screenTop(m, key);
  state.disk.set(FILE, `A new first paragraph\nthat runs over\nthree lines\n\n${paragraphs(2000)}`);
  await m.touch([FILE]);
  assert.equal(screenTop(m, key), y, "a block far above grew: the page keeps its place");
  assertWindow(m);
});

test("scrolling up through blocks not measured yet keeps the first visible block's screen y as they are measured", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await m.key("end");
  await measureMounted(m, 62);
  const measured = m.view.heights.size;
  for (let step = 0; step < 30; step++) {
    wheel(m, 400);
    assertWindow(m);
    const key = firstVisible(m), y = screenTop(m, key);
    await measureMounted(m, 62);
    assert.equal(screenTop(m, key), y, `step ${step}`);
    assertWindow(m);
  }
  assert.ok(m.view.heights.size > measured + 100, "blocks were measured on the way up, each two rows where one was estimated");
});

test("the block being edited stays mounted however far the page scrolls, and a Cmd+Z that opens a block far away mounts it in the same handler", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await openBlock(m, 3, 0);
  m.view.field.type("New ", m.cx);
  wheel(m, -40000);
  let t = m.tree();
  assert.ok(mountedOf(m, t).includes(3), "mounted, away from the others");
  assert.ok(find(t, `md-field-${keyAt(m, 3)}`), "with its field");
  assertWindow(m);
  escape(m);
  assert.ok(!mountedOf(m).includes(3), "once left, it goes with the blocks far away");
  rootKey(m, "cmd-z");
  t = m.tree();
  assert.ok(mountedOf(m, t).includes(3));
  assert.deepEqual(editing(m), [keyAt(m, 3), "Paragraph 3", { start: 0, end: 0 }]);
  const caret = 28 + m.view.caretTop(3) - m.view.offset;
  assert.ok(caret >= 0 && caret < 600, "on the page");
  assertWindow(m);
});

test("Markdown to Reading in a long note mounts the blocks around the source caret at once: deep in it, at its top, on a blank line", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await m.click("md-markdown");
  const at = m.view.text.indexOf("Paragraph 1500") + 3;
  m.view.source.set_selected_range({ start: at, end: at });
  await m.click("md-markdown");
  assert.equal(m.view.activeKey, keyAt(m, 1500));
  const on = assertWindow(m);
  assert.ok(on.has(1500) && !on.has(0));
  escape(m);
  await m.click("md-markdown");
  m.view.source.set_selected_range({ start: 3, end: 3 });
  await m.click("md-markdown");
  assert.ok(assertWindow(m).has(0), "and back at the top");
  escape(m);
  await m.click("md-markdown");
  const blank = m.view.text.indexOf("Paragraph 1700") - 1;
  m.view.source.set_selected_range({ start: blank, end: blank });
  await m.click("md-markdown");
  assert.equal(m.view.activeKey, null, "a blank line opens nothing");
  assert.ok(assertWindow(m).has(1700), "the block after it, put a third of the way down");
});

test("with no nested views the root draws the blocks itself, at any length only those within 800 px of the page", async () => {
  state.disk.set(FILE, paragraphs(200));
  const cx = makeCx();
  cx.settle = flush;
  cx.new = () => { throw new Error("no nested views here"); };
  const view = new Editor();
  view.init({ file: FILE }, cx);
  await flush();
  assert.equal(view.inline, true);
  fire(must(view.render(cx), "md-viewport"), "on_size_change", { width: 900, height: 600 }, cx);
  const drawn = () => all(must(view.render(cx), "md-column"), n => n.id?.startsWith("md-block-")).map(n => view.at.get(n.id.slice(9)));
  let on = drawn();
  assert.ok(on.includes(0) && on.length < 60 && !on.includes(70), `${on.length} blocks`);
  const before = cx.notified;
  fire(must(view.render(cx), "md-viewport"), "on_scroll_wheel", { delta: { x: 0, y: -3000 }, touch_phase: "moved" }, cx);
  assert.ok(cx.notified > before);
  on = drawn();
  assert.ok(!on.includes(0) && on.includes(80), "the window moved with the page");
  const s = view.sums, top = view.offset - 28, gaps = all(must(view.render(cx), "md-column"), n => n.id?.startsWith("md-gap-")).map(n => n.style.h);
  assert.deepEqual(gaps, [s[Math.min(...on)], s[200] - s[Math.max(...on) + 1]]);
  assert.ok(s[Math.min(...on)] <= top - 400 && s[Math.max(...on) + 1] >= top + 600 + 400);
});

test("a block not measured yet is estimated at the rows its lines wrap to in its column, worked out once for what it draws", async () => {
  const long = "word ".repeat(60).trim(); // 299 characters at 7.05 px: 101 to a 716 px row, 98 beside a marker
  const m = await mount({ disk: `Short\n\n${long}\n\n- ${long}\n\n| a |\n|---|\n| ${long} |\n` });
  viewportOf(m, 900, 600);
  const h = i => m.view.sums[i + 1] - m.view.sums[i];
  const cellRow = STYLES.cell.size * STYLES.cell.lh, cellPad = 2 * GRID.padY;
  assert.deepEqual([0, 1, 2, 3].map(h), [24, 14 + 3 * 24, 14 + 4 * 24, 14 + (cellRow + cellPad + 1) + (6 * cellRow + cellPad) + 2], "a grid's rows wrap in their cells: 10 words a row in a 360 px column");
  let worked = 0;
  const real = m.view.estimateOf.bind(m.view);
  m.view.estimateOf = (...args) => { worked++; return real(...args); };
  m.view.layout(null);
  m.view.rebuild(m.cx, null);
  assert.equal(worked, 0, "the same drawing, the same estimates");
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 600, height: 700 }, m.cx);
  assert.equal(worked, 4, "a narrower column: once each");
  assert.equal(h(1), 14 + 4 * 24, "536 px: 76 characters a row");
});

test("an offset the Column was not told about is taken to it right after the next draw, which notifies nothing itself", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  m.view.offset = 40000;
  m.cx.notifiedEntities.length = 0;
  m.tree();
  m.tree();
  assert.deepEqual(m.cx.notifiedEntities, []);
  assert.equal(m.cx.timers.filter(t => t.ms === 0 && !t.ran).length, 1, "one timer for both draws");
  await fire_timers(m.cx, { ms: 0 });
  const told = m.cx.notifiedEntities;
  assert.equal(told.filter(e => e === m.view.column).length, 1, "the Column once");
  assert.ok(told.every(e => e === m.view.column || m.view.blockField(e.props.key) || !m.view.at.has(e.props.key) || m.view.data.get(e.props.key).mode === "rendered"), "and the blocks whose field came or went");
  assertWindow(m);
});

test("a note over 200 KB is parsed in slices of 20 ms with Loading… until it is done, and opens as one parse would", async () => {
  const big = bigDocument(), realNow = Date.now;
  let clock = 0;
  Date.now = () => (clock += 5);
  try {
    const m = await mount({ disk: big });
    assert.equal(m.view.loaded, false);
    assert.match(textOf(m.tree()), /Loading…/);
    let slices = 0;
    while (!m.view.loaded && slices < 5000) {
      await fire_timers(m.cx, { ms: 0 });
      if (++slices === 50) {
        state.disk.set(FILE, `${big}An agent's last line.\n`);
        await m.touch([FILE]);
      }
    }
    assert.ok(m.view.loaded && slices > 100, `${slices} slices`);
    await flush();
    assert.equal(m.view.text, `${big}An agent's last line.\n`, "the change seen while loading is looked at once loaded");
    assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.start, b.end]), parse(m.view.text).blocks.map(b => [b.kind, b.start, b.end]));
    assert.ok(find(m.tree(), "md-page"));
    assert.equal(calls.writeTextFile.length, 0);
  } finally { Date.now = realNow; }
  const small = await mount({ disk: paragraphs(10) });
  assert.equal(small.view.loaded, true, "a short note in one parse");
});

test("a theme switch draws every block again, mounted or not, and measures the samples again in it; diagrams keep their pictures and are not asked for again", async () => {
  const version = renderer();
  const m = await mount({ disk: `${DOC}\n${paragraphs(500)}` });
  viewportOf(m, 900, 600);
  await drawn(m);
  calibrate(m);
  const key = keyAt(m, 2), source = "graph TD\nA-->B", first = imageOf(m.tree(), `md-diagram-${key}`).path;
  assert.ok(blockViews(m).length < m.view.blocks.length);
  await m.key("end");
  assert.ok(!mountedOf(m).includes(2), "the diagram is far above the page");
  const views = blockViews(m), runs = calls.exec.length;
  m.cx.notifiedEntities.length = 0;
  state.theme = { ...theme(), foreground: "light", surface: "dark" };
  m.tree();
  assert.deepEqual(m.cx.notifiedEntities, [], "the draw that sees it notifies nothing");
  await fire_timers(m.cx, { ms: 0 });
  for (const e of views) assert.ok(m.cx.notifiedEntities.includes(e), "every block, mounted or not");
  assert.equal(m.view.calibrating, true);
  let t = m.tree();
  assert.equal(find(t, "md-cal"), null);
  assert.ok(find(t, "md-cal1"), "the samples again, as elements of their own");
  const last = m.view.blocks.length - 1;
  assert.equal(all(blockAt(m, last, t), n => n.style.text_color)[0].style.text_color, "light");
  await m.key("home");
  t = m.tree();
  const kept = imageOf(t, `md-diagram-${key}`);
  assert.deepEqual([kept.path, kept.style.opacity], [first, undefined], "the same image, not dimmed: its key does not follow the theme");
  assert.equal(all(find(t, `md-diagram-${key}`), n => n.style.bg === "dark").length, 0);
  await fire_timers(m.cx, { ms: 400 });
  const now = imageOf(m.tree(), `md-diagram-${key}`);
  assert.deepEqual([now.path, now.style.opacity], [`data/potion/diagrams/${keyOf(source, version)}.png`, undefined]);
  assert.equal(now.path, first);
  assert.equal(calls.exec.length, runs, "the renderer is not run again");
  t = m.tree();
  for (const [name, st] of Object.entries(STYLES)) {
    if (!find(t, `md-cal1-${name}-tv1`)) continue;
    const row = name === "p" ? 25 : st.size * st.lh;
    for (const [part, h] of [["tv1", row], ["tv3", 3 * row], ["f1", row], ["f3", 3 * row]]) fire(must(t, `md-cal1-${name}-${part}`), "on_size_change", { width: 600, height: h }, m.cx);
    fire(must(t, `md-cal1-${name}-adv`), "on_size_change", { width: 300, height: row }, m.cx);
  }
  assert.equal(m.view.calibrating, false);
  assert.equal(m.view.data.get(keyAt(m, 1)).row, 25, "the page takes the new measurements");
});

test("a font or zoom change runs the same refresh; samples that never report give up and keep the measurements there were", async () => {
  const m = await mount({ disk: "Text\n\n```\ncode\n```\n" });
  viewportOf(m, 900, 600);
  calibrate(m);
  const cal = m.view.cal, views = blockViews(m);
  m.cx.notifiedEntities.length = 0;
  state.settings = { ...state.settings, font_family: "Other Mono" };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  assert.ok(views.every(e => m.cx.notifiedEntities.includes(e)));
  assert.equal(all(blockAt(m, 1), n => n.style.font_family === "Other Mono").length > 0, true, "the code in the new font");
  assert.equal(m.view.calibrating, true);
  await fire_timers(m.cx, { ms: 2000 });
  assert.deepEqual([m.view.calibrating, m.view.cal], [false, cal]);
  m.cx.notifiedEntities.length = 0;
  state.settings = { ...state.settings, zoom: 1.25 };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  assert.ok(views.every(e => m.cx.notifiedEntities.includes(e)));
  assert.ok(find(m.tree(), "md-cal2"));
  m.cx.notifiedEntities.length = 0;
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  assert.deepEqual(m.cx.notifiedEntities, [], "nothing changed since: nothing again");
});

// The samples of calibration run `gen` report the default type's sizes, the paragraph's rows `row` px tall.
function calibrateRun(m, gen, row) {
  const t = m.tree(), base = gen ? `md-cal${gen}` : "md-cal";
  for (const [name, st] of Object.entries(STYLES)) {
    if (!find(t, `${base}-${name}-tv1`)) continue;
    const r = name === "p" ? row : st.size * st.lh;
    for (const [part, h] of [["tv1", r], ["tv3", 3 * r], ["f1", r], ["f3", 3 * r]]) fire(must(t, `${base}-${name}-${part}`), "on_size_change", { width: 600, height: h }, m.cx);
    fire(must(t, `${base}-${name}-adv`), "on_size_change", { width: 300, height: r }, m.cx);
  }
}

test("a theme change while the source shows measures the samples once Reading shows, however long after; so does a note that opened as its source", async () => {
  const m = await mount({ disk: "Text\n\nMore\n" });
  viewportOf(m, 900, 600);
  calibrate(m);
  await m.click("md-markdown");
  state.theme = { ...theme(), foreground: "light" };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  await fire_timers(m.cx, { ms: 2000 });
  assert.equal(m.view.calibrating, true, "its samples were never drawn: it has not given up");
  await m.click("md-markdown");
  assert.ok(find(m.tree(), "md-cal1"), "Reading draws them");
  calibrateRun(m, 1, 25);
  assert.deepEqual([m.view.calibrating, m.view.data.get(keyAt(m, 0)).row], [false, 25]);
  reset();
  state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
  const src = await mount({ disk: "Text\n" });
  src.tree();
  state.theme = { ...theme(), foreground: "dark" };
  src.tree();
  await fire_timers(src.cx, { ms: 0 });
  await fire_timers(src.cx, { ms: 2000 });
  await src.key("cmd-e");
  viewportOf(src, 900, 600);
  calibrateRun(src, 1, 25);
  assert.deepEqual([src.view.calibrating, src.view.cal.p?.row], [false, 25], "measured on its first Reading");
});

test("Backspace at the start of an emptied raw block with only rules above it: the block goes and an empty paragraph takes its place; with a block above the rules, the caret goes there", async () => {
  for (const [doc, emptied] of [["***\n\n```\ncode\n```\n", true], ["***\n\n```\n```\n", false]]) {
    reset();
    const m = await page(doc, { 0: 24, 1: 14 + 26 + 19.5 });
    await openBlock(m, 1);
    if (emptied) {
      m.view.field.select(0, m.view.field.value().length);
      m.view.field.type("", m.cx);
    }
    act(m, "mdb-backspace-start");
    assert.deepEqual([m.view.text, Boolean(pendingOf(m)), m.view.blocks.at(-1) === m.view.pending?.block], ["***\n", true, true], doc);
    m.view.field.type("x", m.cx);
    assert.equal(m.view.text, "***\n\nx\n", doc);
  }
  for (const emptied of [true, false]) {
    reset();
    const m = await page(`Para\n\n***\n\n\`\`\`\n${emptied ? "code\n" : ""}\`\`\`\n`, { 0: 24, 1: 38, 2: 14 + 26 + 19.5 });
    await openBlock(m, 2);
    if (emptied) {
      m.view.field.select(0, m.view.field.value().length);
      m.view.field.type("", m.cx);
    }
    act(m, "mdb-backspace-start");
    assert.deepEqual([m.view.text, ...editing(m)], ["Para\n\n***\n", keyAt(m, 0), "Para", { start: 4, end: 4 }], `emptied: ${emptied}`);
  }
});

test("a long note that opens as its source is parsed in the background; Cmd+E before that is done shows Loading… until it is, and a second Cmd+E goes back", async () => {
  const big = bigDocument(), realNow = Date.now;
  let clock = 0;
  Date.now = () => (clock += 5);
  try {
    state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
    const m = await mount({ disk: big });
    assert.equal(m.view.mode, "markdown");
    assert.ok(find(m.tree(), "md-source"), "the source shows at once");
    assert.equal(m.view.doc, null, "its page is still being parsed");
    await fire_timers(m.cx, { ms: 0 });
    await m.key("cmd-e");
    assert.deepEqual([m.view.mode, find(m.tree(), "md-source")], ["markdown", null]);
    assert.match(textOf(m.tree()), /Loading…/);
    await m.key("cmd-e");
    assert.ok(find(m.tree(), "md-source"), "back to the source");
    await m.key("cmd-e");
    let slices = 0;
    while (m.view.mode !== "reading" && slices < 5000) {
      await fire_timers(m.cx, { ms: 0 });
      slices++;
    }
    assert.ok(m.view.mode === "reading" && slices > 50, `${slices} slices`);
    assert.ok(find(m.tree(), "md-page"));
    assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.start, b.end]), parse(big).blocks.map(b => [b.kind, b.start, b.end]));
  } finally { Date.now = realNow; }
});

test("while Loading… hides the source, md-root takes the keyboard from it, so that Cmd+E and Cmd+S reach md-root; the focus command gives it md-root too", async () => {
  const big = bigDocument(), realNow = Date.now;
  let clock = 0;
  Date.now = () => (clock += 5);
  try {
    state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
    const m = await mount({ disk: big });
    await fire_timers(m.cx, { ms: 0 });
    m.view.handle.focused = false;
    await m.key("cmd-e");
    assert.match(textOf(m.tree()), /Loading…/);
    assert.equal(m.view.handle.focused, true, "the root, which draws Loading…");
    m.view.handle.focused = false;
    await m.send("focus");
    assert.equal(m.view.handle.focused, true);
    m.view.source.focused = false;
    await m.key("cmd-e");
    assert.deepEqual([Boolean(find(m.tree(), "md-source")), m.view.source.focused], [true, true], "back to the source, which takes the keyboard");
  } finally { Date.now = realNow; }
});

test("a parse in the background that ends after Reading made a page of its own leaves that page alone: the text got short meanwhile", async () => {
  const big = bigDocument(), realNow = Date.now;
  let clock = 0;
  Date.now = () => (clock += 5);
  try {
    state.shared["potion.modes"] = { [fileKey(null, FILE)]: "markdown" };
    const m = await mount({ disk: big });
    await fire_timers(m.cx, { ms: 0 });
    assert.equal(m.view.parsing, true);
    await m.type("# Short\n\nNow a short note.\n");
    await m.key("cmd-e");
    assert.equal(m.view.mode, "reading", "a short text opens its page at once");
    viewportOf(m, 900, 600);
    await heights(m, { 0: 30, 1: 38 });
    const doc = m.view.doc;
    for (let slices = 0; m.view.parsing && slices < 5000; slices++) await fire_timers(m.cx, { ms: 0 });
    assert.equal(m.view.parsing, false);
    assert.deepEqual([m.view.doc === doc, m.view.doc.text === m.view.text], [true, true]);
    await openBlock(m, 1, 0);
    act(m, "mdb-move-up");
    assert.equal(m.view.text, "Now a short note.\n# Short\n\n", "the block moves within the text there is");
  } finally { Date.now = realNow; }
});

// Where the Column draws each mounted block, by key, in a frame where block k lays out h(k) px tall: the spacers take
// their own heights, and the box of blocks drawn upward fills from its bottom.
function drawnTops(m, h) {
  const tops = new Map();
  let y = 0;
  for (const k of columnKids(m)) {
    if (k.id === "md-above") {
      let b = y + k.style.h;
      for (const e of [...k.kids[0].kids].reverse()) { b -= h(e.entity.props.key); tops.set(e.entity.props.key, b); }
      y += k.style.h;
    } else if (k.kind === "entity") {
      tops.set(k.entity.props.key, y);
      y += h(k.entity.props.key);
    } else y += k.style.h;
  }
  return tops;
}
const boxed = m => columnKids(m).find(k => k.id === "md-above")?.kids[0].kids.map(e => e.entity.props.key) ?? [];
// What a frame draws before the size task has the heights: blocks with heights at them, the others at the 62 px
// they report once drawn, and block `key` `grow` px taller.
const frame = (m, key = null, grow = 0) => drawnTops(m, k => (m.view.heights.get(k) ?? 62) + (k === key ? grow : 0));

test("the blocks a window mounts above the page are drawn upward from the first visible block: their heights, not measured yet, move nothing on the page", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await m.key("end");
  await measureMounted(m, 62);
  let moves = 0;
  for (let step = 0; step < 30; step++) {
    const was = m.view.win;
    wheel(m, 400);
    if (m.view.win.from === was.from) continue;
    moves++;
    const key = firstVisible(m);
    assert.ok(mountedOf(m).some(i => i < m.view.at.get(key) && !m.view.heights.has(keyAt(m, i))), "blocks above it never drawn before");
    assert.equal(frame(m).get(key), m.view.sums[m.view.at.get(key)], `step ${step}: drawn where the page has it, before they are measured`);
    await measureMounted(m, 62);
    assert.equal(frame(m).get(key), m.view.sums[m.view.at.get(key)], `step ${step}: and after`);
    assertWindow(m);
  }
  assert.ok(moves >= 3, `${moves} windows`);
});

test("a block that has its height keeps its top as it grows before the size task, and so does everything above it: only blocks drawn for the first time are drawn upward", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await m.key("end");
  assert.ok(boxed(m).length > 10 && boxed(m).every(k => !m.view.heights.has(k)), "blocks drawn for the first time, upward");
  await measureMounted(m, 62);
  assert.deepEqual(boxed(m), [], "measured, they are drawn from their tops");
  const win = m.view.win;
  wheel(m, 300);
  assert.equal(m.view.win.from, win.from, "the window holds");
  const key = firstVisible(m), i = m.view.at.get(key);
  assert.ok(i + 1 < m.view.win.held, "the first visible blocks are above the one the window held");
  const still = (before, after, upTo, what) => {
    for (const [k, y] of before) if (m.view.at.get(k) <= upTo) assert.equal(after.get(k), y, `${what}: block ${m.view.at.get(k)}`);
  };
  still(frame(m), frame(m, key, 24), i, "a row wraps on the first visible block");
  await openBlock(m, i + 1);
  assert.ok(!boxed(m).includes(keyAt(m, i + 1)));
  m.view.field.type(" and more", m.cx);
  still(frame(m), frame(m, keyAt(m, i + 1), 24), i + 1, "typing wraps the block being edited");
  escape(m);
  let was;
  do { was = m.view.win; wheel(m, 300); } while (m.view.win.from === was.from);
  assert.ok(boxed(m).length > 0 && boxed(m).every(k => !m.view.heights.has(k)), "a new window: only the blocks never drawn before are in the box");
  const top = firstVisible(m);
  assert.ok(m.view.heights.has(top) && !boxed(m).includes(top), "the first visible block, measured, is drawn from its top");
  still(frame(m), frame(m, top, 24), m.view.at.get(top), "it grows before the size task");
  await measureMounted(m, 62);
  assert.deepEqual(boxed(m), []);
  assertWindow(m);
});

test("a flick that brings blocks drawn upward onto the page before they are measured: they stay where they were drawn as they are measured", async () => {
  const m = await mount({ disk: paragraphs(2000) });
  viewportOf(m, 900, 600);
  await m.key("end");
  await measureMounted(m, 62);
  const measuredFrom = m.view.sums[m.view.win.from], pageTop = () => m.view.offset - 28;
  wheel(m, pageTop() - (measuredFrom + 400));
  const win = m.view.win;
  assert.ok(m.view.sums[win.from] < measuredFrom, "a new window, above the measured blocks");
  wheel(m, pageTop() - (measuredFrom - 40));
  assert.equal(m.view.win.from, win.from, "the window holds");
  const key = firstVisible(m), y = frame(m).get(key) - m.view.offset;
  assert.ok(boxed(m).includes(key), "the first visible block is drawn upward, not measured yet");
  await measureMounted(m, 62);
  assert.equal(frame(m).get(key) - m.view.offset, y);
  assertWindow(m);
});

test("typing that an action takes in before its change event comes is no forward Delete when the event comes, nor is a readout's change that brings later typing: the heading below stays", async () => {
  const m = await page("Some text\n\n## Phase 2\n", { 0: 24, 1: 28 + 28.6 });
  liveFields(true, m.cx);
  try {
    await openBlock(m, 0, 9);
    await flush();
    m.view.field.type("!", m.cx);
    act(m, "mdb-cmd-enter");
    await flush();
    assert.equal(m.view.text, "Some text!\n\n## Phase 2\n", "taken in by the action, its event merges nothing");
    act(m, "mdb-tab");
    m.view.field.type("?", m.cx);
    await flush();
    assert.equal(m.view.text, "Some text!?\n\n## Phase 2\n", "a readout's changes carry the next letter in");
    assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "heading"]);
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.doc.blocks.length, 1, "every event owed was paid: a real Delete at the end still merges");
  } finally {
    liveFields(false);
  }
});

test("a press beside the field that leaves the editing where it was gives the field the keyboard back: another block's task box, the toolbar", async () => {
  const m = await page("Note\n\n- [ ] Task\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 4);
  m.view.field.type("s", m.cx);
  const box = { x: X + 12, y: topOf(m, 1) + 14 + 12 };
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press(box), m.cx);
  m.view.field.blur(m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(box), m.cx);
  assert.deepEqual([m.view.text, m.view.activeKey, m.view.field.focused], ["Notes\n\n- [x] Task\n", keyAt(m, 0), true], "ticked, still typing in Note");
  m.view.field.blur(m.cx);
  fire(must(m.tree(), "md-root"), "on_mouse_up:left", press({ x: 300, y: 10 }), m.cx);
  assert.equal(m.view.field.focused, true, "a press on the toolbar");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Notes\n\n- [ ] Task\n");
});

test("a drag inside another paragraph while one is edited opens that one with the words it crossed selected; the first keeps what was typed", async () => {
  const m = await page("First words\n\nSecond words\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  m.view.field.type("!", m.cx);
  const from = { x: X + 10, y: topOf(m, 1) + 14 + 10 }, to = { x: X + 60, y: topOf(m, 1) + 14 + 10 };
  const second = ownField(m, 1), wrap = () => must(m.tree(), `md-field-${keyAt(m, 1)}`);
  fire(wrap(), "on_mouse_down:left", press(from), m.cx);
  m.view.field.blur(m.cx);
  second.focused = true;
  second.handlers.focus({}, m.cx);
  second.select(0, 12); // the field selects as the drag runs
  fire(must(m.tree(), "md-viewport"), "on_mouse_move", { position: to, local_position: to, modifiers: NO_MODS, pressed_button: "left" }, m.cx);
  fire(wrap(), "on_mouse_up:left", press(to, { click_count: 0 }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual([m.view.activeKey, m.view.sel, selectedText(m)], [keyAt(m, 1), null, "Second words"], "nothing selected as blocks");
  assert.deepEqual([m.view.field, m.view.field.focused], [second, true], "its own field has the keyboard");
  assert.ok(barOf(m));
  assert.equal(m.view.text, "First! words\n\nSecond words\n");
});

test("Enter, a paste and Cmd+Shift+Down act on the caret the field has now, not on one that a native move left behind before its key-up", async () => {
  const m = await page("Install deps\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 11);
  m.view.field.select(12);
  act(m, "mdb-enter");
  assert.deepEqual([m.view.text, Boolean(pendingOf(m))], ["Install deps\n\nNext\n", true], "the caret at the end: an empty block below, nothing split");
  escape(m);
  await openBlock(m, 0, 11);
  m.view.field.select(12);
  m.cx.held = "a\nb";
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Install depsa\nb\n\nNext\n");
  act(m, "mdb-undo");
  await openBlock(m, 0, 11);
  m.view.field.select(12);
  act(m, "mdb-move-down");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["Next\n\nInstall deps\n\n", "Install deps", { start: 12, end: 12 }]);
});

test("a marker typed alone into a block not written yet is written as typed on Enter, an empty paragraph opening below, and on leaving the block by any way", async () => {
  const typeKeys = (m, text) => { for (const ch of text) m.view.field.type(ch, m.cx); };
  const m = await page("Intro\n", { 0: 24 });
  await openBlock(m, 0, 5);
  act(m, "mdb-enter");
  typeKeys(m, "-");
  assert.equal(m.view.text, "Intro\n", "held back");
  act(m, "mdb-enter");
  assert.deepEqual([m.view.text, Boolean(pendingOf(m))], ["Intro\n\n-\n", true]);
  typeKeys(m, "next");
  assert.equal(m.view.text, "Intro\n\n-\n\nnext\n");
  for (const [marker, leave] of [[">", m => escape(m)], ["*", m => clickAt(m, { x: X + 10, y: topOf(m, 0) + 10 })], ["#", m => m.key("cmd-e")], ["+", m => m.view.close(m.cx)]]) {
    reset();
    const n = await page("Intro\n", { 0: 24 });
    await openBlock(n, 0, 5);
    act(n, "mdb-enter");
    typeKeys(n, marker);
    await leave(n);
    await n.save();
    assert.equal(state.disk.get(FILE), `Intro\n\n${marker}\n`, marker);
  }
});

const THREE = "Intro\n\nWords\n\nOutro\n";
const typed =(m, text) => { for (const ch of text) m.view.field.type(ch, m.cx); };
const menuOf = m => find(m.tree(), "md-slash");
const slashRows = (m, t = m.tree()) => all(find(t, "md-slash"), n => /^md-slash-/.test(n.id ?? "")).map(n => n.id.slice("md-slash-".length));
const highlighted = m => all(menuOf(m), n => /^md-slash-/.test(n.id ?? "") && n.style.bg === "hover").map(n => n.id.slice("md-slash-".length));
const contextOf = m => must(m.tree(), `md-field-${m.view.activeKey}`).style.key_context;
async function emptied(m, i) {
  await openBlock(m, i);
  m.view.field.select(0, m.view.field.value().length);
  m.view.field.type("", m.cx);
}
async function slashed(m, i, query, at) {
  await openBlock(m, i, at ?? m.view.openedValue(m.view.doc.blocks[i]).length);
  typed(m, query);
  act(m, "mdb-enter");
}

test(`typing / at the start of a paragraph opens the menu under the caret row, its first row highlighted, and the field's wrapper declares '${TEXT} rows=one menu=open'`, async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  assert.equal(menuOf(m), null);
  assert.equal(contextOf(m), `${TEXT} rows=one`);
  typed(m, "/");
  const menu = menuOf(m);
  assert.ok(menu, "the menu");
  assert.deepEqual(highlighted(m), ["text"], "the first row highlighted");
  assert.deepEqual([menu.style.top, menu.style.left], [fieldOrigin(m, 1).y + 24 + 6, X], "6 px under the caret row, at the field's left");
  assert.equal(contextOf(m), `${TEXT} rows=one menu=open`);
  assert.deepEqual([m.view.text, m.view.field.value()], ["Intro\n\n/\n\nOutro\n", "/"], "the slash is typed text");
  const t = m.tree(), vp = must(t, "md-viewport");
  assert.deepEqual(vp.kids.map(k => k.id), ["md-scroller", "md-slash", "md-cal"], "over the page, before the calibration strip");
  audit(t);
});

test("/ after a space opens the menu; / mid-word, before a word, inside backticks, in a code block, a table or a mermaid source, and a pasted /, do not", async () => {
  const doc = "Hello\n\nand\n\nword\n\nrun `ls\n\n```\nx\n```\n\n| a |\n|---|\n| b |\n\n```mermaid\ngraph TD\n```\n\nPaste here\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38, 3: 38, 4: 14 + 26 + 3 * 19.5, 5: 14 + 26 + 60, 6: 134, 7: 38 });
  // The carets: the end of each text block, the end of the code's line, of the diagram's line; the table's last cell's.
  const attempts = [[0, 5, " /", true], [1, 3, "/", false], [2, 0, "/", false], [3, 7, " /", false], [4, 1, " /", false], [6, 8, " /", false]];
  for (const [i, at, keys, opens] of attempts) {
    await openBlock(m, i, at);
    typed(m, keys);
    assert.equal(Boolean(menuOf(m)), opens, `block ${i}: ${JSON.stringify(m.view.field.value())}`);
    escape(m);
    escape(m);
  }
  await pressCell(m, keyAt(m, 5), 1, 0, 1);
  typed(m, " /");
  assert.equal(menuOf(m), null, `the table's cell: ${JSON.stringify(m.view.field.value())}`);
  escape(m);
  await openBlock(m, 7, 10);
  typed(m, " ");
  m.cx.held = "/";
  act(m, "mdb-paste");
  assert.equal(m.view.field.value(), "Paste here /");
  assert.equal(menuOf(m), null, "pasted");
});

test("letters after the slash filter the rows with the first one highlighted; a query with no match shows a No results row", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/h");
  assert.deepEqual(slashRows(m).slice(0, 4), ["h1", "h2", "h3", "hr"]);
  assert.deepEqual(highlighted(m), ["h1"]);
  typed(m, "2");
  assert.deepEqual([slashRows(m), highlighted(m)], [["h2"], ["h2"]]);
  typed(m, "z");
  assert.deepEqual(slashRows(m), ["none"]);
  assert.equal(textOf(must(m.tree(), "md-slash-none")).trim(), "No results");
  m.view.field.select(3, 4);
  m.view.field.type("", m.cx);
  assert.deepEqual(slashRows(m), ["h2"], "Backspace widens it again");
});

test("mdb-down and mdb-up move the highlight with wrap in a one-row and in a three-row paragraph; the field's value, caret and block do not change, and their key-ups read nothing out", async () => {
  const long = "word ".repeat(40).trim();
  const m = await page(`Intro\n\n${long}\n`, { 0: 24, 1: 14 + 3 * 24 });
  for (const [i, rows] of [[0, "one"], [1, "many"]]) {
    await openBlock(m, i, m.view.openedValue(m.view.doc.blocks[i]).length);
    typed(m, " /");
    assert.equal(contextOf(m), `${TEXT} rows=${rows} menu=open`);
    const before = editing(m), log = m.view.field.log.length;
    const press = async key => { act(m, `mdb-${key}`); keyUp(m, key); await flush(); };
    await press("down");
    assert.deepEqual(highlighted(m), ["h1"]);
    await press("up");
    await press("up");
    assert.deepEqual(highlighted(m), ["hr"], `${rows}: up from the first row wraps to the last`);
    await press("down");
    assert.deepEqual(highlighted(m), ["text"]);
    assert.deepEqual(editing(m), before, `${rows}: the field, its caret and the block stay`);
    assert.deepEqual(m.view.field.log.slice(log), [], `${rows}: nothing read out`);
    escape(m);
    escape(m);
  }
});

test("Enter and Tab pick the highlighted row; with No results Enter closes the menu and splits the block as Enter does", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1, 5);
  typed(m, " /");
  act(m, "mdb-down");
  act(m, "mdb-down");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\n## Words \n\nOutro\n");
  assert.equal(menuOf(m), null);
  await openBlock(m, 2, 5);
  typed(m, " /qu");
  act(m, "mdb-tab");
  assert.equal(m.view.text, "Intro\n\n## Words \n\n> Outro \n");
  await openBlock(m, 0, 5);
  typed(m, " /zz");
  act(m, "mdb-enter");
  assert.equal(menuOf(m), null);
  assert.ok(pendingOf(m), "Enter at the end opened an empty paragraph below");
  assert.equal(m.view.text, "Intro /zz\n\n## Words \n\n> Outro \n");
});

test("a press on a row picks it and the pointer moving over a row highlights it; neither reaches md-viewport's handlers", async () => {
  const m = await page("Plain words\n\nIntro\n\nMore plain words\n", { 0: 24, 1: 38, 2: 38 });
  calibrate(m);
  await openBlock(m, 1, 5);
  typed(m, " /");
  const stopped = m.cx.stopped, p = { x: X + 30, y: topOf(m, 2) + 14 + 5 };
  fire(must(m.tree(), "md-slash-h3"), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
  assert.deepEqual(highlighted(m), ["h3"]);
  fire(must(m.tree(), "md-slash"), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
  fire(must(m.tree(), "md-slash"), "on_mouse_down:left", press(p), m.cx);
  assert.ok(menuOf(m), "a press on the menu's padding picks nothing");
  assert.equal(m.cx.stopped - stopped, 3, "none of them goes on to the page");
  fire(must(m.tree(), "md-slash-quote"), "on_mouse_down:left", press(p), m.cx);
  assert.equal(m.cx.stopped - stopped, 4);
  assert.equal(m.view.text, "Plain words\n\n> Intro \n\nMore plain words\n");
  assert.deepEqual([m.view.press, menuOf(m)], [null, null]);
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(p), m.cx);
  await flush();
  assert.equal(m.view.activeKey, keyAt(m, 1), "the mouse-up after the pick lands nowhere");
});

test("'Hello /h2' then Enter makes a heading 2 holding 'Hello ' with the caret where the slash was; one Cmd+Z gives back 'Hello /h2' with the caret after it and no menu; a second removes '/h2'", async () => {
  const m = await page("Hello\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  typed(m, " /h2");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "## Hello \n\nNext\n");
  assert.deepEqual([m.view.doc.blocks[0].kind, m.view.doc.blocks[0].level], ["heading", 2]);
  assert.deepEqual(editing(m), [keyAt(m, 0), "Hello", { start: 5, end: 5 }], "a heading's trailing space is not its text: the caret where the slash was, at its end");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello /h2\n\nNext\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "Hello /h2", { start: 9, end: 9 }]);
  assert.equal(menuOf(m), null);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello \n\nNext\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "Hello ", { start: 6, end: 6 }]);
  act(m, "mdb-redo");
  act(m, "mdb-redo");
  assert.equal(m.view.text, "## Hello \n\nNext\n", "redo applies the command again");
});

test("/text in a quote opening with '<div>', which as a paragraph would be HTML, is refused by retype: the menu closes and the quote stays as typed with '/text' in it and no entry for the pick", async () => {
  const m = await page("> <div>\n> foo\n\nNext\n", { 0: 60, 1: 38 });
  await openBlock(m, 0, 9);
  typed(m, " /text");
  assert.ok(menuOf(m));
  const entries = m.view.history.entries.length;
  act(m, "mdb-enter");
  assert.equal(m.view.text, "> <div>\n> foo /text\n\nNext\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "<div>\nfoo /text", { start: 15, end: 15 }]);
  assert.equal(m.view.blockByKey(m.view.activeKey).kind, "quote");
  assert.deepEqual([m.view.history.entries.length, menuOf(m)], [entries, null]);
});

test("after a Shift key-up ('/' is Shift+7 on some keyboard layouts, a capital in the query), a pick by Enter or a row press still has one Cmd+Z put the caret back after the query", async () => {
  const pickH2 = { enter: m => { for (let i = slashRows(m).indexOf("h2"); i > 0; i--) act(m, "mdb-down"); act(m, "mdb-enter"); }, row: m => fire(must(m.tree(), "md-slash-h2"), "on_mouse_down:left", press({ x: X + 30, y: topOf(m, 1) + 5 }), m.cx) };
  for (const [query, shifted, pick] of [[" /", "7", "enter"], [" /", "7", "row"], [" /H", "h", "enter"]]) {
    reset();
    const m = await page("Hello\n\nNext\n", { 0: 24, 1: 38 });
    const where = `${JSON.stringify(query)} ${pick}`, value = `Hello${query}`;
    await openBlock(m, 0, 5);
    typed(m, query);
    keyUp(m, shifted, { shift: true });
    await flush();
    pickH2[pick](m);
    assert.equal(m.view.text, "## Hello \n\nNext\n", where);
    act(m, "mdb-undo");
    assert.deepEqual(editing(m), [keyAt(m, 0), value, { start: value.length, end: value.length }], `${where}: the caret after the query`);
  }
});

test("/todo on a bullet item makes it '- [ ] ', /ol makes it '1. ' with its sub-item still under it, /quote on a heading makes a quote, /text on a heading makes a paragraph; each is one splice and one Cmd+Z", async () => {
  const doc = "- buy milk\n  - sub\n\n# Title\n";
  for (const [i, query, want, kind] of [
    [0, " /todo", "- [ ] buy milk \n  - sub\n\n# Title\n", "item"],
    [0, " /ol", "1. buy milk \n   - sub\n\n# Title\n", "item"],
    [2, " /quote", "- buy milk\n  - sub\n\n> Title \n", "quote"],
    [2, " /text", "- buy milk\n  - sub\n\nTitle \n", "paragraph"],
  ]) {
    reset();
    const m = await page(doc, { 0: 24, 1: 30, 2: 38 });
    await openBlock(m, i, m.view.openedValue(m.view.doc.blocks[i]).length);
    typed(m, query);
    const entries = m.view.history.entries.length, before = m.view.text;
    act(m, "mdb-enter");
    assert.equal(m.view.text, want, query);
    assert.equal(m.view.history.entries.length, entries + 1, `${query}: one entry`);
    assert.equal(m.view.blockByKey(m.view.activeKey).kind, kind, query);
    assert.equal(m.view.field.value(), i ? "Title " : "buy milk ", `${query}: the text stays`);
    assert.deepEqual(m.view.field.selection, { start: m.view.field.value().length, end: m.view.field.value().length }, `${query}: the caret where the slash was`);
    if (query === " /ol") assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.depth, b.ordered]), [["item", 0, true], ["item", 1, false], ["heading", 0, false]]);
    act(m, "mdb-undo");
    assert.equal(m.view.text, before, `${query}: one Cmd+Z`);
  }
});

test("/h1 alone in a paragraph leaves an empty heading with the caret in it, which goes when it is left without typing", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/h1");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\n# \n\nOutro\n");
  assert.deepEqual(editing(m), [keyAt(m, 1), "", { start: 0, end: 0 }]);
  assert.equal(m.view.doc.blocks[1].kind, "heading");
  escape(m);
  assert.equal(m.view.text, "Intro\n\nOutro\n", "left empty, it goes");
});

test("/text alone in a heading leaves an empty paragraph in its place, written once something is typed", async () => {
  const m = await page("Intro\n\n# Title\n\nOutro\n", { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/text");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\nOutro\n");
  const p = pendingOf(m);
  assert.ok(p, "an empty paragraph not written yet");
  assert.deepEqual([p.kind, m.view.blocks.map(b => b.key).indexOf(m.view.activeKey)], ["paragraph", 1], "in the heading's place");
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\nx\n\nOutro\n");
});

test("/code alone in a paragraph replaces it with a closed empty code block, caret in its empty field; in 'Run this /code' the code block follows the paragraph, which keeps 'Run this'", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/code");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\n```\n\n```\n\nOutro\n");
  assert.deepEqual(editing(m), [keyAt(m, 1), "", { start: 0, end: 0 }]);
  assert.equal(contextOf(m), `${RAW} rows=one`);
  m.view.field.type("ls", m.cx);
  assert.equal(m.view.text, "Intro\n\n```\nls\n```\n\nOutro\n");
  reset();
  const r = await page("Run this\n\nOutro\n", { 0: 24, 1: 38 });
  await slashed(r, 0, " /code");
  assert.equal(r.view.text, "Run this\n\n```\n\n```\n\nOutro\n");
  assert.deepEqual(editing(r), [keyAt(r, 1), "", { start: 0, end: 0 }]);
  act(r, "mdb-undo");
  assert.equal(r.view.text, "Run this /code\n\nOutro\n", "one Cmd+Z");
});

test("a pick in a paragraph that its commit parses as a fence, HTML or indented code writes nothing: the raw block stays as typed, '/code' in its source, with the menu closed", async () => {
  for (const [line, text, value, kind, caret] of [
    ["~~~ /code", "~~~ /code\n~~~", "", "code", 0],
    ["<div> /code", "<div> /code", "<div> /code", "html", 11],
    ["    /code", "    /code", "/code", "code", 5],
  ]) {
    reset();
    const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
    await emptied(m, 1);
    typed(m, line);
    assert.ok(menuOf(m), `${line}: open while the block is still a paragraph`);
    const entries = m.view.history.entries.length;
    act(m, "mdb-enter");
    assert.equal(m.view.text, `Intro\n\n${text}\n\nOutro\n`, line);
    assert.deepEqual(editing(m), [keyAt(m, 1), value, { start: caret, end: caret }], `${line}: the caret after the query, or in the code of the fence it opened`);
    assert.equal(m.view.blockByKey(m.view.activeKey).kind, kind, line);
    assert.equal(m.view.history.entries.length, entries, `${line}: no entry for the pick`);
    assert.equal(menuOf(m), null, line);
  }
});

test("/mermaid writes the starter flowchart, the block shows its source without fences, the caret at the end of its last line, and Escape asks for the diagram", async () => {
  renderer();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/mer");
  act(m, "mdb-enter");
  const source = "flowchart TD\n  A[Start] --> B[End]";
  assert.equal(m.view.text, `Intro\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nOutro\n`);
  const key = m.view.activeKey;
  assert.equal(m.view.blockByKey(key).kind, "mermaid");
  assert.deepEqual(editing(m), [key, source, { start: source.length, end: source.length }]);
  assert.equal(find(m.tree(), `md-diagram-${key}`), null, "its source while it is open");
  escape(m);
  await flush();
  assert.ok(find(m.tree(), `md-diagram-${key}`), "drawn once left");
  assert.ok(m.view.shown.has(key), "the diagram was asked for");
});

const noDialog = () => { state.exec = async () => { throw new Error("spawn osascript ENOENT"); }; };

test("without osascript /img writes an empty picture, picks it and opens the address box, saying nothing; the address typed there is drawn", async () => {
  noDialog();
  files.set(`${DIR}/a.png`, SHOT);
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/img");
  assert.deepEqual(slashRows(m), ["image"]);
  act(m, "mdb-enter");
  await flush();
  await polled(m);
  assert.equal(m.view.text, "Intro\n\n![]()\n\nOutro\n");
  const key = keyAt(m, 1);
  assert.deepEqual([m.view.blockByKey(key).image, m.view.activeKey, pickedNow(m), calls.notify], [true, null, [key, 0], []]);
  assert.ok(find(m.tree(), "md-picture-box"));
  assert.deepEqual([m.view.addressField.value(), m.view.addressField.focused], ["", true]);
  m.view.addressField.set_value("a.png");
  act(m, "mdb-note-save");
  await flush();
  assert.equal(m.view.text, "Intro\n\n![](a.png)\n\nOutro\n");
  assert.deepEqual([pickedNow(m), find(m.tree(), "md-picture-box")], [[key, 0], null]);
  assert.equal(imageOf(m.tree(), `md-pictures-${key}`).path, cached(SHOT));
});

test("an image left without an address is drawn as a box called Picture: Escape in the address box leaves it picked", async () => {
  noDialog();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/image");
  act(m, "mdb-enter");
  await flush();
  const key = keyAt(m, 1);
  act(m, "mdb-note-cancel");
  await flush();
  assert.deepEqual([m.view.text, pickedNow(m), Boolean(floatOf(m)), find(m.tree(), "md-picture-box")], ["Intro\n\n![]()\n\nOutro\n", [key, 0], true, null]);
  assert.equal(textOf(must(m.tree(), `md-pictures-${key}`)).trim(), "Picture: No picture address");
});

const DESKTOP = "/home/user/Desktop", PICS = "/Users/me/pics", IMAGE_FOLDER = "potion.imageFolder", OTHER = png(41, 31);
const OK = { code: 0, stdout: "", stderr: "" };
const PID = "4242";
// What exec answers while pictures are chosen. `dialog` is how osascript ends ({ code, stdout, stderr }, a promise of that, a
// function of sh's arguments returning either), or an Error that `sh` is refused with. `sh` answers the pid and the answer
// files appear as the detached script leaves them; mkdir does nothing, cp copies in the in-memory files, kill says the
// process lives.
function dialogShows(dialog) {
  state.exec = async (command, args) => {
    if (command === "sh") {
      const answer = typeof dialog === "function" ? dialog(args) : dialog;
      if (answer instanceof Error) throw answer;
      Promise.resolve(answer).then(({ code, stdout, stderr }) => {
        files.set(`${args[3]}.txt`, stdout);
        files.set(`${args[3]}.err`, stderr);
        files.set(`${args[3]}.code`, `${code}\n`);
      });
      return { code: 0, stdout: `${PID}\n`, stderr: "" };
    }
    if (command === "cp") files.set(args[1], files.get(args[0]));
    return OK;
  };
}
const chosen = (...paths) => ({ code: 0, stdout: `${paths.join("\n")}\n`, stderr: "" });
const CANCELLED = { code: 1, stdout: "", stderr: "0:90: execution error: User canceled. (-128)\n" };
const ran = command => calls.exec.filter(c => c.command === command);
// The dialog stays open until `answer(result)` is called.
function dialogHeld() {
  const held = {};
  dialogShows(() => new Promise(done => { held.answer = done; }));
  return held;
}
// One look at the answer files, 300 ms later.
const polled = async m => {
  await fire_timers(m.cx, { ms: 300 });
  await flush();
};
async function pickImage(m, query = "/img") {
  typed(m, query);
  act(m, "mdb-enter");
  await flush();
  await polled(m);
}

test("/img opens the file dialog at the Desktop; the pictures it answers are written where the slash was, the caret goes to a new paragraph below, and one Cmd+Z takes them away", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  files.set(`${DESKTOP}/shot 1.png`, OTHER);
  dialogShows(chosen(`${DIR}/a.png`, `${DESKTOP}/shot 1.png`));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/img");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\nOutro\n", "the query and the paragraph it was in are gone while the dialog is open");
  await flush();
  await polled(m);
  assert.equal(ran("sh").length, 1);
  assert.equal(ran("sh")[0].args.at(-1), DESKTOP);
  assert.equal(m.view.text, "Intro\n\n![a](a.png)\n![shot 1](images/shot-1.png)\n\nOutro\n");
  assert.deepEqual(ran("mkdir").map(c => c.args), [["-p", `${DIR}/images`]]);
  assert.deepEqual(ran("cp").map(c => c.args), [[`${DESKTOP}/shot 1.png`, `${DIR}/images/shot-1.png`]]);
  assert.deepEqual(m.view.doc.blocks.map(b => b.image === true), [false, true, false]);
  assert.ok(pendingOf(m), "an empty paragraph below the pictures");
  assert.equal(m.view.blocks[2].key, m.view.activeKey);
  assert.equal(m.view.field.value(), "");
  await flush();
  const shown = all(must(m.tree(), picsOf(m)), n => n.kind === "image").map(n => n.path);
  assert.deepEqual(shown, [cached(SHOT), cached(OTHER)], "drawn at once");
  assert.equal(state.shared[IMAGE_FOLDER], DIR, "the next dialog opens where the first picture came from");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Intro\n\nOutro\n");
  assert.equal(ran("cp").length, 1, "the copy stays");
});

test("the dialog opens at the folder the last picture came from; the caret is in the paragraph below, where the next /img goes", async () => {
  files.set(`${PICS}/a.png`, SHOT);
  files.set(`${PICS}/b.png`, OTHER);
  dialogShows(chosen(`${PICS}/a.png`));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.equal(state.shared[IMAGE_FOLDER], PICS);
  dialogShows(chosen(`${PICS}/b.png`));
  await pickImage(m);
  assert.deepEqual(ran("sh").map(c => c.args.at(-1)), [DESKTOP, PICS]);
  assert.equal(m.view.text, "Intro\n\n![a](images/a.png)\n\n![b](images/b.png)\n\nOutro\n");
});

test("cancelling the dialog writes nothing and says nothing: the emptied paragraph is still there to type in; a block with other text is as it was before the slash, still being edited", async () => {
  dialogShows(CANCELLED);
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.equal(m.view.text, "Intro\n\nOutro\n");
  assert.ok(pendingOf(m));
  assert.deepEqual([calls.notify, ran("mkdir"), ran("cp"), state.shared[IMAGE_FOLDER]], [[], [], [], undefined]);
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\nx\n\nOutro\n", "in its own place");
  reset();
  dialogShows(CANCELLED);
  const w = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await openBlock(w, 1, 5);
  await pickImage(w, " /img");
  assert.equal(w.view.text, "Intro\n\nWords \n\nOutro\n");
  assert.deepEqual([...editing(w), calls.notify], [keyAt(w, 1), "Words ", { start: 6, end: 6 }, []]);
});

test("a dialog that fails gives a notice with the reason and writes nothing", async () => {
  dialogShows({ code: 1, stdout: "", stderr: "execution error: Not allowed to send keystrokes. (-1743)\n" });
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.equal(m.view.text, "Intro\n\nOutro\n");
  assert.deepEqual(calls.notify, [{ title: "Can't choose pictures", body: "execution error: Not allowed to send keystrokes. (-1743)", level: "error" }]);
});

test("a picture whose name images/ holds with other bytes is written as -2, one with the same bytes as the file there, and nothing is copied", async () => {
  for (const [held, address, copies] of [[OTHER, "images/shot-2.png", 1], [SHOT, "images/shot.png", 0]]) {
    reset();
    files.set(`${DESKTOP}/shot.png`, SHOT);
    files.set(`${DIR}/images/shot.png`, held);
    dialogShows(chosen(`${DESKTOP}/shot.png`));
    const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
    await emptied(m, 1);
    await pickImage(m);
    assert.equal(m.view.text, `Intro\n\n![shot](${address})\n\nOutro\n`);
    assert.equal(ran("cp").length, copies, address);
  }
});

test("a picture that cannot be copied is left out with a notice naming it; the others are written, and if none is left nothing is", async () => {
  files.set(`${DESKTOP}/a.png`, SHOT);
  files.set(`${DESKTOP}/b.png`, OTHER);
  dialogShows(chosen(`${DESKTOP}/a.png`, `${DESKTOP}/b.png`));
  const run = state.exec;
  state.exec = async (command, args) => (command === "cp" && args[0].endsWith("a.png") ? { code: 1, stdout: "", stderr: "cp: no space left\n" } : run(command, args));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.equal(m.view.text, "Intro\n\n![b](images/b.png)\n\nOutro\n");
  assert.deepEqual(calls.notify, [{ title: "Couldn't copy a.png", body: "cp: no space left", level: "error" }]);
  reset();
  files.set(`${DESKTOP}/a.png`, SHOT);
  dialogShows(chosen(`${DESKTOP}/a.png`));
  const only = state.exec;
  state.exec = async (command, args) => (command === "cp" ? { code: 1, stdout: "", stderr: "cp: no space left\n" } : only(command, args));
  const n = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(n, 1);
  await pickImage(n);
  assert.deepEqual([n.view.text, calls.notify.length], ["Intro\n\nOutro\n", 1], "every picture failing writes nothing");
});

test("Image writes the pictures where its block was: in the empty paragraph Enter opened, the caret going to a new paragraph below them; below a block with other text; after the list item an empty item followed", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  dialogShows(chosen(`${DIR}/a.png`));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1, 5);
  act(m, "mdb-enter");
  assert.ok(pendingOf(m));
  await pickImage(m);
  assert.equal(m.view.text, "Intro\n\nWords\n\n![a](a.png)\n\nOutro\n");
  assert.ok(pendingOf(m), "a new empty paragraph");
  assert.equal(m.view.blocks[3].key, m.view.activeKey);
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\nWords\n\n![a](a.png)\n\nx\n\nOutro\n");
  reset();
  files.set(`${DIR}/a.png`, SHOT);
  dialogShows(chosen(`${DIR}/a.png`));
  const w = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await openBlock(w, 1, 5);
  await pickImage(w, " /img");
  assert.deepEqual([w.view.text, Boolean(pendingOf(w))], ["Intro\n\nWords \n\n![a](a.png)\n\nOutro\n", true], "in a block with other text: below it, the query gone and the text kept");
  reset();
  files.set(`${DIR}/a.png`, SHOT);
  dialogShows(chosen(`${DIR}/a.png`));
  const item = await page("- one\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(item, 0, 3);
  act(item, "mdb-enter");
  assert.equal(pendingOf(item).kind, "item");
  await pickImage(item);
  assert.equal(item.view.text, "- one\n\n![a](a.png)\n\nEnd\n", "in the empty item Enter opened: a paragraph after the list item");
  assert.deepEqual(item.view.doc.blocks.map(b => [b.kind, b.image === true]), [["item", false], ["paragraph", true], ["paragraph", false]]);
});

test("a second pick while the dialog is open does nothing; the first still writes its pictures", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const held = dialogHeld();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.equal(ran("sh").length, 1);
  typed(m, "/img");
  act(m, "mdb-enter");
  await flush();
  assert.equal(ran("sh").length, 1, "no second dialog");
  assert.equal(m.view.field.value(), "/img", "and nothing happened to the block");
  held.answer(chosen(`${DIR}/a.png`));
  await polled(m);
  assert.match(m.view.text, /^Intro\n\n!\[a\]\(a\.png\)\n\n/);
  typed(m, "/img");
  dialogShows(CANCELLED);
  act(m, "mdb-enter");
  await flush();
  assert.equal(ran("sh").length, 2, "once the dialog has answered, Image asks again");
});

test("a dialog browsed in for minutes writes its pictures when it ends: the answer is waited for every 300 ms, the process looked at on the way, nothing happens meanwhile", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const held = dialogHeld();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  for (let i = 0; i < 400; i++) await polled(m);
  assert.equal(m.view.text, "Intro\n\nOutro\n", "two minutes on, nothing is written");
  assert.deepEqual([ran("sh").length, calls.notify.length], [1, 0]);
  assert.ok(ran("kill").length > 50 && ran("kill").every(c => c.args.join(" ") === `-0 ${PID}`), "only looks at the process");
  held.answer(chosen(`${DIR}/a.png`));
  await polled(m);
  assert.equal(m.view.text, "Intro\n\n![a](a.png)\n\nOutro\n");
  assert.equal(m.view.picking, false);
});

test("a dialog whose process is gone with no answer gives the notice 'The picture dialog closed unexpectedly', and Image works again", async () => {
  const held = dialogHeld();
  const run = state.exec;
  state.exec = async (command, args) => (command === "kill" && args[0] === "-0" ? { code: 1, stdout: "", stderr: "" } : run(command, args));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  for (let i = 0; i < 7; i++) await polled(m);
  assert.deepEqual(calls.notify, [{ title: "Can't choose pictures", body: "The picture dialog closed unexpectedly", level: "error" }]);
  assert.equal(m.view.text, "Intro\n\nOutro\n");
  assert.equal(m.view.picking, false);
  assert.ok(held.answer);
});

test("closing the pane while the dialog is open kills its process and writes and copies nothing, however late an answer comes", async () => {
  files.set(`${DESKTOP}/a.png`, SHOT);
  const held = dialogHeld();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  assert.deepEqual(ran("kill"), []);
  await m.view.close(m.cx);
  assert.deepEqual(ran("kill").map(c => c.args), [[PID]]);
  held.answer(chosen(`${DESKTOP}/a.png`));
  await polled(m);
  assert.deepEqual([ran("cp"), ran("mkdir"), calls.notify, m.view.text], [[], [], [], "Intro\n\nOutro\n"]);
  assert.equal(m.view.picking, false);
});

test("the pictures go where the slash was even when the page changed while the dialog was open: after the block above, else at the end", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const held = dialogHeld();
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\nx\n\nOutro\n", "typed into the paragraph that took the slash's place");
  held.answer(chosen(`${DIR}/a.png`));
  await polled(m);
  assert.equal(m.view.text, "Intro\n\n![a](a.png)\n\nx\n\nOutro\n");

  reset();
  files.set(`${DIR}/a.png`, SHOT);
  const slow = dialogHeld();
  const n = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(n, 1);
  await pickImage(n);
  await n.save();
  state.disk.set(FILE, "# Other\n");
  await n.touch([FILE]);
  assert.equal(n.view.text, "# Other\n", "a page with no paragraph: the one the pictures were to follow is gone");
  slow.answer(chosen(`${DIR}/a.png`));
  await polled(n);
  assert.equal(n.view.text, "# Other\n\n![a](a.png)\n");
});

test("a pane switched to Markdown while the dialog is open copies nothing and says why", async () => {
  files.set(`${DESKTOP}/a.png`, SHOT);
  const held = dialogHeld();
  const switched = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(switched, 1);
  await pickImage(switched);
  await switched.click("md-markdown");
  held.answer(chosen(`${DESKTOP}/a.png`));
  await polled(switched);
  assert.equal(switched.view.text, "Intro\n\nOutro\n");
  assert.deepEqual([ran("cp"), calls.notify.map(n => n.title)], [[], ["The pictures weren't added"]]);
});

const drop = (m, paths) => fire(must(m.tree(), "md-viewport"), "on_drop", { paths }, m.cx);

test("a drop of two images and a text file writes the two, one linked and one copied, below the last block when nothing was pointed at", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  files.set(`${DESKTOP}/b 2.png`, OTHER);
  dialogShows(CANCELLED);
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  drop(m, [`${DIR}/a.png`, `${DESKTOP}/notes.txt`, `${DESKTOP}/b 2.png`]);
  await flush();
  assert.equal(m.view.text, "Intro\n\nWords\n\nOutro\n\n![a](a.png)\n![b 2](images/b-2.png)\n");
  assert.deepEqual(ran("cp").map(c => c.args), [[`${DESKTOP}/b 2.png`, `${DIR}/images/b-2.png`]]);
  assert.deepEqual(ran("sh"), []);
  assert.equal(m.view.activeKey, null, "no block is being edited after a drop");
});

test("a drop goes below the block the pointer was last over, else below the block being edited", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  hover(m, { x: X + 10, y: topOf(m, 0) + 5 });
  drop(m, [`${DIR}/a.png`]);
  await flush();
  assert.equal(m.view.text, "Intro\n\n![a](a.png)\n\nWords\n\nOutro\n");

  reset();
  files.set(`${DIR}/a.png`, SHOT);
  const n = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await openBlock(n, 1, 2);
  fire(must(n.tree(), "md-viewport"), "on_hover", false, n.cx);
  drop(n, [`${DIR}/a.png`]);
  await flush();
  assert.equal(n.view.text, "Intro\n\nWords\n\n![a](a.png)\n\nOutro\n");
  assert.equal(n.view.activeKey, null, "no block is open after a drop");
});

test("a drop with no picture in it gives a notice and changes nothing", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  drop(m, [`${DESKTOP}/notes.txt`, `${DESKTOP}/photo.heic`]);
  await flush();
  assert.equal(m.view.text, THREE);
  assert.deepEqual(calls.notify, [{ title: "Only pictures can be dropped here (PNG, JPEG, GIF, WebP, BMP, SVG)", level: "info" }]);
  assert.deepEqual(calls.exec, []);
});

test("a drop on a page that cannot be edited does nothing: no notice, no copy", async () => {
  const m = await mountReadOnly({ disk: THREE });
  viewportOf(m, 900, 600);
  files.set(`${DESKTOP}/a.png`, SHOT);
  drop(m, [`${DESKTOP}/a.png`]);
  await flush();
  assert.deepEqual([m.view.text, calls.notify, calls.exec], [THREE, [], []]);
});

test("a picture dropped on a note on another machine is not copied onto this computer: a notice says it can't be dropped there yet", async () => {
  const m = await mount({ file: "/home/dev/n.md", machine: "devbox", disk: THREE });
  viewportOf(m, 900, 600);
  files.set(`${DESKTOP}/a.png`, SHOT);
  drop(m, [`${DESKTOP}/a.png`]);
  await flush();
  assert.deepEqual([m.view.text, calls.exec, log.mkdir, log.writeFile], [THREE, [], [], []]);
  assert.deepEqual(calls.notify, [{ title: "Pictures can't be dropped on a note on another machine yet", level: "info" }]);
});

test("/img on a note on another machine opens no file dialog: it writes an empty picture with its address box open", async () => {
  const m = await mount({ file: "/home/dev/n.md", machine: "devbox", disk: THREE });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/img");
  act(m, "mdb-enter");
  await flush();
  assert.equal(m.view.text, "Intro\n\n![]()\n\nOutro\n");
  assert.deepEqual([calls.exec, calls.notify], [[], []]);
  assert.ok(find(m.tree(), "md-picture-box"));
  assert.equal(m.view.addressField.focused, true);
});

test("Change picture on a note on another machine opens the address box, not the file dialog", async () => {
  const m = await pictured(PICDOC, { file: "/home/dev/n.md", machine: "devbox" });
  await clickAt(m, onPicture(m));
  pictureButton(m, "change");
  await flush();
  assert.deepEqual(calls.exec.filter(c => c.command === "sh"), []);
  assert.ok(find(m.tree(), "md-picture-box"));
  assert.deepEqual([m.view.addressField.value(), m.view.addressField.focused], ["a.png", true]);
});

test("/table writes a 3-column table with one empty row and puts the caret in the first header cell's field, 'Column 1' selected; Tab then selects 'Column 2'", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/table");
  act(m, "mdb-enter");
  const table = "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |";
  assert.equal(m.view.text, `Intro\n\n${table}\n\nOutro\n`);
  const key = m.view.activeKey;
  assert.deepEqual([m.view.blockByKey(key).kind, m.view.cell, m.view.field, m.view.field.value(), m.view.field.selection], ["table", { r: 0, c: 0 }, m.view.cellField(key, 0, 0), "Column 1", { start: 0, end: 8 }]);
  act(m, "mdb-tab");
  assert.deepEqual([m.view.cell, m.view.field.value(), m.view.field.selection], [{ r: 0, c: 1 }, "Column 2", { start: 0, end: 8 }]);
});

test("/divider writes a rule and opens an empty paragraph below it that takes the caret; nothing is written for that paragraph until typing", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/divider");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Intro\n\n---\n\nOutro\n");
  assert.ok(pendingOf(m), "an empty paragraph below the rule");
  assert.deepEqual(m.view.blocks.map(b => b.kind), ["paragraph", "hr", "paragraph", "paragraph"]);
  assert.equal(m.view.blocks[2].key, m.view.activeKey);
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\n---\n\nx\n\nOutro\n");
});

test("in the empty paragraph Enter opened, '/h2' writes nothing; picking Heading 2 writes '## ', and one Cmd+Z goes back to the block where Enter was pressed", async () => {
  const m = await page("Alpha\n\nOmega\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  act(m, "mdb-enter");
  assert.ok(pendingOf(m));
  typed(m, "/h2");
  assert.deepEqual([m.view.text, slashRows(m)], ["Alpha\n\nOmega\n", ["h2"]], "held back while the menu is open");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Alpha\n\n## \n\nOmega\n");
  assert.deepEqual(editing(m), [keyAt(m, 1), "", { start: 0, end: 0 }]);
  assert.equal(m.view.doc.blocks[1].kind, "heading");
  typed(m, "Plan");
  assert.equal(m.view.text, "Alpha\n\n## Plan\n\nOmega\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Alpha\n\nOmega\n", "the heading and its typing in one");
  assert.deepEqual(editing(m), [keyAt(m, 0), "Alpha", { start: 5, end: 5 }]);
});

test("in the empty item Enter opened at the end of a list, /h1 writes the heading after the list, not inside the item", async () => {
  const m = await page("- one\n- two\n\nEnd\n", { 0: 24, 1: 30, 2: 38 });
  await openBlock(m, 1, 3);
  act(m, "mdb-enter");
  assert.equal(pendingOf(m).kind, "item");
  typed(m, "/h1");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "- one\n- two\n\n# \n\nEnd\n");
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.depth]), [["item", 0], ["item", 0], ["heading", 0], ["paragraph", 0]]);
  assert.equal(m.view.activeKey, keyAt(m, 2));
  reset();
  const n = await page("- one\n- two\n\nEnd\n", { 0: 24, 1: 30, 2: 38 });
  await openBlock(n, 1, 3);
  act(n, "mdb-enter");
  typed(n, "/ul");
  act(n, "mdb-enter");
  assert.deepEqual([n.view.text, pendingOf(n)?.kind, n.view.field.value()], ["- one\n- two\n\nEnd\n", "item", ""], "the same list: the item stays, nothing written");
  typed(n, "/text");
  act(n, "mdb-enter");
  assert.deepEqual([n.view.text, pendingOf(n)?.kind], ["- one\n- two\n\nEnd\n", "paragraph"], "Text: an empty paragraph after the list");
  escape(n);
  await openBlock(n, 1, 3);
  act(n, "mdb-enter");
  act(n, "mdb-enter");
  assert.equal(pendingOf(n)?.kind, "paragraph", "Enter on the empty top-level item it opened leaves the list too");
});

test("Escape closes the menu and keeps '/qu' in the open block; in an Enter-opened paragraph the next letter writes '/qu' and that letter; a second Escape stops editing", async () => {
  const m = await page("Hello\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  typed(m, " /qu");
  escape(m);
  assert.equal(menuOf(m), null);
  assert.deepEqual(editing(m), [keyAt(m, 0), "Hello /qu", { start: 9, end: 9 }]);
  assert.equal(contextOf(m), `${TEXT} rows=one`);
  escape(m);
  assert.equal(m.view.activeKey, null);
  assert.equal(m.view.text, "Hello /qu\n\nNext\n");
  reset();
  const n = await page("Hello\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(n, 0, 5);
  act(n, "mdb-enter");
  typed(n, "/qu");
  escape(n);
  assert.deepEqual([menuOf(n), n.view.text, Boolean(pendingOf(n))], [null, "Hello\n\nNext\n", true], "still held back");
  typed(n, "x");
  assert.equal(n.view.text, "Hello\n\n/qux\n\nNext\n");
  assert.equal(menuOf(n), null);
});

test("the menu closes when Backspace deletes the slash, a key-up readout or a mouse-up readout finds the caret outside the query, a space follows a query with no match, the wheel moves, Cmd+E switches state, or the block is left", async () => {
  const m = await page("Hello\n\nNext\n", { 0: 24, 1: 38 }, 200);
  const open = async () => {
    await openBlock(m, 0, 5);
    if (m.view.field.value().length > 5) {
      m.view.field.select(5, m.view.field.value().length);
      m.view.field.type("", m.cx);
    }
    typed(m, " /h");
    assert.ok(menuOf(m), "open");
  };
  await open();
  const field = m.view.field;
  field.select(6, 7);
  field.type("", m.cx);
  assert.equal(menuOf(m), null, "Backspace over the slash");
  await open();
  field.select(7);
  keyUp(m, "left");
  await flush();
  assert.ok(menuOf(m), "the caret moved inside the query");
  field.select(2);
  keyUp(m, "left");
  await flush();
  assert.equal(menuOf(m), null, "a key-up readout outside the query");
  await open();
  keyUp(m, "a", { shift: true });
  await flush();
  assert.ok(menuOf(m), "a capital typed with Shift moves no caret");
  keyUp(m, "left", { shift: true });
  await flush();
  assert.equal(menuOf(m), null, "Shift+Left selects: the caret is not known");
  await open();
  fire(must(m.tree(), `md-field-${m.view.activeKey}`), "on_mouse_up:left", press({ x: X + 2, y: topOf(m, 0) + 5 }), m.cx);
  field.select(1);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.equal(menuOf(m), null, "a mouse-up readout outside the query");
  await open();
  typed(m, "zz ");
  assert.equal(menuOf(m), null, "a space after a query with no match");
  await open();
  wheel(m, -10);
  assert.equal(menuOf(m), null, "the wheel");
  await open();
  await m.key("cmd-e");
  assert.equal(m.view.mode, "markdown");
  await m.key("cmd-e");
  assert.equal(menuOf(m), null, "Cmd+E and back");
  await open();
  await clickAt(m, { x: X + 2, y: topOf(m, 1) + 14 + 5 });
  assert.equal(m.view.activeKey, keyAt(m, 1));
  assert.equal(menuOf(m), null, "another block opened");
});

test("Cmd+Up and Cmd+Down, which the field keeps, are read out on key-up: a caret moved out of the query closes the menu, so a letter typed there is text and Enter splits the block or opens one below", async () => {
  const START = "x\n\nHello /h world\n\nNext\n", END = "Hello /h worldx\n\nNext\n";
  for (const [key, mods, caret, want] of [["up", { platform: true }, 0, START], ["down", { platform: true }, 14, END]]) {
    reset();
    const m = await page("Hello world\n\nNext\n", { 0: 24, 1: 38 });
    const where = `${key} ${JSON.stringify(mods)}`;
    await openBlock(m, 0, 5);
    typed(m, " /h");
    assert.equal(m.view.field.value(), "Hello /h world");
    assert.ok(menuOf(m), where);
    m.view.field.select(caret);
    keyUp(m, key, mods);
    await flush();
    assert.equal(menuOf(m), null, `${where}: closed`);
    assert.deepEqual(m.view.known, { start: caret, end: caret, valid: true }, `${where}: the caret read out`);
    typed(m, "x");
    act(m, "mdb-enter");
    assert.deepEqual([m.view.text, Boolean(pendingOf(m))], [want, caret > 0], `${where}: Enter as with the menu shut`);
  }
});

test("a disk change elsewhere keeps the menu open on the same query; one that rewrites the block being edited closes it", async () => {
  const m = await page("Hello\n\nOther\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  typed(m, " /h");
  state.disk.set(FILE, "Hello\n\nOther\nAgent line\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "Hello /h\n\nOther\nAgent line\n");
  assert.deepEqual([slashRows(m).slice(0, 3), m.view.slash.query], [["h1", "h2", "h3"], "h"], "still open on 'h'");
  state.disk.set(FILE, "Oh Hello\n\nOther\nAgent line\n");
  await m.touch([FILE]);
  assert.equal(m.view.text, "Oh Hello /h\n\nOther\nAgent line\n");
  assert.equal(m.view.field.value(), "Oh Hello /h");
  assert.equal(menuOf(m), null, "their change inside the block closed it");
});

test("with the menu shut, Enter splits, Escape stops editing, Tab nests, mdb-down crosses a one-row field, and a three-row field crosses only on the key-up edge, as before; mdb-down arriving in a three-row field with the menu shut does nothing", async () => {
  const m = await page("- a\n\nab\n", { 0: 30, 1: 38 });
  await openBlock(m, 1, 2);
  typed(m, " /");
  escape(m);
  assert.equal(menuOf(m), null);
  await caretTo(m, 1);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "- a\n\na\n\nb /\n", "Enter splits");
  escape(m);
  assert.equal(m.view.activeKey, null, "Escape stops editing");
  await openBlock(m, 1, 1);
  act(m, "mdb-tab");
  assert.equal(m.view.text, "- a\n\n  a\n\nb /\n", "Tab nests");
  reset();
  const long = "word ".repeat(40).trim();
  const n = await page(`Intro\n\n${long}\n\nEnd\n`, { 0: 24, 1: 14 + 3 * 24, 2: 38 });
  await openBlock(n, 0, 5);
  typed(n, " /");
  escape(n);
  act(n, "mdb-down");
  assert.equal(n.view.activeKey, keyAt(n, 1), "a one-row field crosses on mdb-down");
  assert.equal(n.view.rows, "many");
  act(n, "mdb-down");
  assert.equal(n.view.activeKey, keyAt(n, 1), "a three-row field: mdb-down from a context a frame old does nothing");
  n.view.field.select(long.length);
  keyUp(n, "right");
  await flush();
  keyUp(n, "down");
  await flush();
  assert.equal(n.view.activeKey, keyAt(n, 2), "the key-up edge crosses");
});

test("the slash menu opens on a note on another machine", async () => {
  const m = await mount({ machine: "devbox", disk: THREE });
  viewportOf(m, 900, 600);
  await heights(m, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/");
  assert.ok(menuOf(m));
});

test("no menu after the file went read-only, in the Markdown state, or when the key table could not be installed", async () => {
  const m = await page("Hello\n\nNext\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 5);
  typed(m, " /");
  assert.ok(menuOf(m));
  m.view.locked = "Read-only: unusual characters";
  assert.equal(menuOf(m), null, "read-only: the menu goes at once");
  act(m, "mdb-down");
  m.view.locked = null;
  assert.deepEqual(highlighted(m), ["text"], "and takes no keys");
  escape(m);
  escape(m);
  await m.key("cmd-e");
  m.view.source.type("/", m.cx);
  assert.equal(menuOf(m), null, "Markdown");
  reset();
  delete globalThis[INSTALLED];
  state.disk.set(FILE, "Hello\n\nNext\n");
  const cx = makeCx(), commands = [], watching = [];
  cx.settle = flush;
  cx.bind_keys = () => { throw new Error("unknown context"); };
  state.nextCommand = () => new Promise(done => commands.push(done));
  state.watchFolder = () => new Promise(done => watching.push(done));
  const view = new Editor();
  view.init({ file: FILE }, cx);
  await flush();
  fire(must(view.render(cx), "md-viewport"), "on_size_change", { width: 900, height: 600 }, cx);
  view.activate(view.doc.blocks[0].key, 5, cx);
  view.field.type(" ", cx);
  view.field.type("/", cx);
  assert.equal(view.slash, null, "no key table: Enter would be the field's own");
  delete globalThis[INSTALLED];
});

test("the pane header's Markdown toggle switches this pane's copy at every press, and a press for another pane does not", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  state.shared[PANES] = { pa: fileKey(null, FILE) };
  farFocus("tb1", "pa");
  const m = await mount({ disk: "# Hi\n\nText.\n" });
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pa");
  const press = async (pane, n) => {
    state.shared["potion.toggle"] = { pane, n };
    m.tree();
    await fire_timers(m.cx, { ms: 0 });
    m.tree();
    await flush();
  };
  await press("pa", 1);
  assert.equal(m.view.mode, "markdown", "first press");
  await press("pa", 2);
  assert.equal(m.view.mode, "reading", "second press");
  await press("pb", 3);
  assert.equal(m.view.mode, "reading", "a press for another pane");
  await press("pa", 4);
  assert.equal(m.view.mode, "markdown", "fourth press");
  assert.deepEqual(state.shared["potion.heads"]?.pa, { name: "note.md", mode: "markdown" });
});

async function paneAOf(file, disk, machine = null) {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1"), mdPane("pb", "tb1")];
  state.shared[PANES] = { pa: fileKey(machine, file) };
  farFocus("tb1", "pa");
  const m = await mount({ file, machine, disk });
  m.tree();
  await flush();
  assert.equal(m.view.claimed, "pa");
  const goto = async (pane, line, n) => {
    state.shared["potion.goto"] = { pane, line, n };
    m.tree();
    await fire_timers(m.cx, { ms: 0 });
    m.tree();
    await flush();
  };
  return { m, goto };
}

test("a potion.goto request for this pane takes the page to its line, each request once; one for another pane, or made before the copy started, does not", async () => {
  state.shared["potion.goto"] = { pane: "pa", line: paragraphLine(10), n: 4 };
  const { m, goto } = await paneAOf(FILE, TWELVE);
  viewportOf(m, 900, 300);
  await twelveHeights(m);
  assert.equal(m.view.offset, 0, "a request older than the copy");
  await goto("pa", paragraphLine(8), 5);
  assert.equal(m.view.offset, PARAGRAPH_8_AT_A_THIRD);
  wheel(m, 10000);
  assert.equal(m.view.offset, 0);
  await goto("pa", paragraphLine(8), 5);
  assert.equal(m.view.offset, 0, "the same request again");
  await goto("pb", paragraphLine(8), 6);
  assert.equal(m.view.offset, 0, "a request for another pane");
  await goto("pa", 0, 7);
  assert.equal(m.view.offset, 0, "line 0 is no line");
  await goto("pa", 999, 8);
  assert.equal(m.view.reveal?.key, keyAt(m, 11), "past the end: the last block");
});

test("a potion.goto request in Markdown puts the source caret at the start of its line", async () => {
  const { m, goto } = await paneAOf(FILE, TWELVE);
  await m.click("md-markdown");
  assert.equal(m.view.mode, "markdown");
  await goto("pa", paragraphLine(2), 1);
  const at = TWELVE.indexOf("Paragraph 2");
  assert.deepEqual(m.view.source.selection, { start: at, end: at });
});

test("a potion.goto request for a file on another machine: the page scrolls, and in Markdown the source caret goes to the line", async () => {
  const { m, goto } = await paneAOf(FILE, TWELVE, "devbox");
  viewportOf(m, 900, 300);
  await twelveHeights(m);
  await goto("pa", paragraphLine(8), 1);
  assert.equal(m.view.offset, PARAGRAPH_8_AT_A_THIRD);
  await m.click("md-markdown");
  assert.equal(m.view.mode, "markdown");
  await goto("pa", paragraphLine(2), 2);
  const at = TWELVE.indexOf("Paragraph 2");
  assert.deepEqual(m.view.source.selection, { start: at, end: at });
});

test("a potion.goto request that comes before the file is read takes the copy to its line once it is", async () => {
  state.spaces = [space("s1", "docs", { tabs: [tabOf("tb1", "Main")] })];
  state.panes = [shellPane, mdPane("pa", "tb1")];
  state.shared[PANES] = { pa: fileKey(null, FILE) };
  farFocus("tb1", "pa");
  let answer;
  state.readTextFile = () => new Promise(done => { answer = done; });
  const m = await mount();
  m.tree();
  await flush();
  state.shared["potion.goto"] = { pane: "pa", line: paragraphLine(8), n: 1 };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  answer(TWELVE);
  await flush();
  viewportOf(m, 900, 300);
  await twelveHeights(m);
  assert.equal(m.view.offset, PARAGRAPH_8_AT_A_THIRD);
});

const FORMAT_ACTIONS = ["mdb-bold", "mdb-italic", "mdb-underline", "mdb-strike", "mdb-code", "mdb-highlight", "mdb-link"];

test("Cmd+B, Cmd+I, Cmd+Shift+X and Cmd+Shift+C put marks around the selection the field holds, which stays selected with its hidden marks; the key again takes them off", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const field = m.view.field;
  field.select(6, 11);
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Hello **world**.\n\nEnd\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "Hello **world**.", { start: 6, end: 15 }]);
  act(m, "mdb-italic");
  assert.deepEqual([m.view.text, field.selection], ["Hello ***world***.\n\nEnd\n", { start: 6, end: 17 }], "italic with bold adds a star");
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, field.selection], ["Hello *world*.\n\nEnd\n", { start: 6, end: 13 }]);
  act(m, "mdb-italic");
  assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }]);
  for (const [action, marked] of [["mdb-strike", "~~world~~"], ["mdb-code", "`world`"]]) {
    act(m, action);
    assert.equal(m.view.text, `Hello ${marked}.\n\nEnd\n`, action);
    act(m, action);
    assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }], action);
  }
  field.select(5, 11);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, field.selection], ["Hello **world**.\n\nEnd\n", { start: 6, end: 15 }], "the space before the word stays outside the marks");
  await m.save();
  assert.equal(state.disk.get(FILE), "Hello **world**.\n\nEnd\n");
});

test("a format key on a caret in a word marks the word, the caret staying in it; on a caret elsewhere it writes nothing and what is typed next has the mark", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const field = m.view.field;
  field.select(8);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, field.selection], ["Hello **world**.\n\nEnd\n", { start: 10, end: 10 }]);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 8, end: 8 }]);
  field.select(5);
  act(m, "mdb-italic");
  assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 5, end: 5 }]);
  field.type("x", m.cx);
  assert.equal(m.view.text, "Hello*x* world.\n\nEnd\n", "what is typed next is italic");
});

test("one Cmd+Z takes back one format key and puts back the text and the selection there was; Cmd+Shift+Z formats again with its selection", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  m.view.field.select(6, 11);
  act(m, "mdb-bold");
  act(m, "mdb-strike");
  assert.equal(m.view.text, "Hello ~~**world**~~.\n\nEnd\n", "the selection holds the bold marks: the strike goes around them");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Hello **world**.\n\nEnd\n", keyAt(m, 0), "Hello **world**.", { start: 6, end: 15 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Hello world.\n\nEnd\n", keyAt(m, 0), "Hello world.", { start: 6, end: 11 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Hello **world**.\n\nEnd\n", keyAt(m, 0), "Hello **world**.", { start: 6, end: 15 }]);
  m.view.field.select(15);
  m.view.field.type("!", m.cx);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello **world**.\n\nEnd\n", "typing after a format key is an entry of its own");
  m.view.field.select(9);
  act(m, "mdb-code");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world**.\n\nEnd\n", { start: 9, end: 9 }], "a caret in a word comes back where it was");
});

test("Cmd+U and Cmd+Shift+H underline and highlight the selection, one undo step each, the selection staying on the same letters", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const field = m.view.field;
  field.select(6, 11);
  act(m, "mdb-underline");
  assert.deepEqual([m.view.text, field.selection], ["Hello <u>world</u>.\n\nEnd\n", { start: 6, end: 18 }]);
  act(m, "mdb-highlight");
  assert.deepEqual([m.view.text, field.selection], ["Hello <mark><u>world</u></mark>.\n\nEnd\n", { start: 6, end: 31 }]);
  const letters = field.tokens().map(t => [t.token.label, t.token.id]);
  assert.deepEqual(letters, [...[..."world"].map(ch => [ch, "uh:1"]), [".", ":1"]], "drawn underlined and highlighted, letter by letter at the selection, the tags hidden");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, field.selection], ["Hello <u>world</u>.\n\nEnd\n", { start: 6, end: 18 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }]);
  act(m, "mdb-redo");
  act(m, "mdb-underline");
  assert.deepEqual([m.view.text, field.selection], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }], "the key again takes it off");
  field.select(8);
  act(m, "mdb-highlight");
  assert.deepEqual([m.view.text, field.selection], ["Hello <mark>world</mark>.\n\nEnd\n", { start: 14, end: 14 }], "a caret in a word: the word, the caret kept in it");
});

test("setColor gives the selection a text colour as one undo step; default takes it off; a colour is no format key", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const field = m.view.field;
  field.select(6, 11);
  m.view.setColor("red", m.cx);
  assert.equal(m.view.text, 'Hello <span style="color: red">world</span>.\n\nEnd\n');
  assert.deepEqual(field.tokens().map(t => [t.token.label, t.token.id]), [...[..."world"].map(ch => [ch, "@red:1"]), [".", ":1"]], "drawn in its colour");
  m.view.setColor("teal", m.cx);
  assert.equal(m.view.text, 'Hello <span style="color: teal">world</span>.\n\nEnd\n', "a new colour replaces the old one");
  m.view.setColor("default", m.cx);
  assert.equal(m.view.text, "Hello world.\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, 'Hello <span style="color: teal">world</span>.\n\nEnd\n');
  act(m, "mdb-undo");
  assert.equal(m.view.text, 'Hello <span style="color: red">world</span>.\n\nEnd\n');
  const log = field.log.length;
  m.view.setColor("blue", m.cx);
  assert.deepEqual([m.view.text, replaces(field, log)], ['Hello <span style="color: red">world</span>.\n\nEnd\n', []], "not one of the editor's colours: nothing");
  const lit = 'Hello <span style="color: red"><mark>world</mark></span>.\n\nEnd\n';
  m.view.setMark("highlight", true, m.cx);
  assert.equal(m.view.text, lit, "the menu's Highlight, inside the colour");
  m.view.setMark("highlight", true, m.cx);
  assert.equal(m.view.text, lit, "again: it stays");
  m.view.setMark("highlight", false, m.cx);
  assert.equal(m.view.text, 'Hello <span style="color: red">world</span>.\n\nEnd\n', "No highlight");
  act(m, "mdb-undo");
  assert.equal(m.view.text, lit, "one undo step");
});

test("a heading and a list item keep their hidden # and - when their text is formatted", async () => {
  const m = await page("# Title\n\n- one\n- two\n", { 0: 35, 1: 38, 2: 30 });
  await openBlock(m, 0);
  assert.equal(m.view.field.value(), "Title");
  m.view.field.select(0, 5);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["# **Title**\n\n- one\n- two\n", "**Title**", { start: 0, end: 9 }]);
  await openBlock(m, 2);
  assert.equal(m.view.field.value(), "two");
  m.view.field.select(1);
  act(m, "mdb-code");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["# **Title**\n\n- one\n- `two`\n", "`two`", { start: 2, end: 2 }]);
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["heading", "item", "item"]);
});

test("the paragraph a first letter writes below the last block can be formatted, and so can the empty one before it", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  assert.ok(pendingOf(m), "not written yet");
  typed(m, "bold");
  assert.equal(m.view.text, "Intro\n\nbold\n");
  m.view.field.select(0, 4);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["Intro\n\n**bold**\n", "**bold**", { start: 0, end: 8 }]);
  reset();
  const e = await page("Intro\n", { 0: 24 });
  await clickAt(e, { x: X + 50, y: 28 + e.view.sums[1] + 40 });
  assert.ok(pendingOf(e));
  act(e, "mdb-italic");
  assert.deepEqual([e.view.field.value(), e.view.field.selection], ["", { start: 0, end: 0 }]);
  typed(e, "x");
  assert.equal(e.view.text, "Intro\n\n*x*\n");
  await e.save();
  assert.equal(state.disk.get(FILE), "Intro\n\n*x*\n");
});

test("in a code block or the source of a table kept as source the format actions change nothing", async () => {
  const doc = "Hello\n\n```\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n";
  const m = await page(doc, { 0: 24, 1: 14 + 26 + 19.5, 2: 14 + 26 + 60 });
  for (const i of [1, 2]) {
    await openBlock(m, i);
    const field = m.view.field, log = field.log.length;
    field.select(0, 3);
    for (const name of FORMAT_ACTIONS) act(m, name);
    assert.deepEqual([m.view.text, replaces(field, log), m.view.history.canUndo], [doc, [], false], m.view.doc.blocks[i].kind);
  }
});

test("a format key closes the slash menu first", async () => {
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  typed(m, "/");
  assert.ok(menuOf(m));
  act(m, "mdb-bold");
  assert.deepEqual([menuOf(m), m.view.slash, m.view.text], [null, null, "Intro\n\n/\n\nOutro\n"]);
  typed(m, "x");
  assert.equal(m.view.text, "Intro\n\n/**x**\n\nOutro\n", "the key set the formatting of what is typed next");
});

test("offsets after an emoji in the field fall in the right place of the file", async () => {
  const m = await page("Intro\n\n😀 hello world\n", { 0: 24, 1: 38 });
  await openBlock(m, 1);
  m.view.field.select(3, 8);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Intro\n\n😀 **hello** world\n", { start: 3, end: 12 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Intro\n\n😀 hello world\n", { start: 3, end: 8 }]);
});

test("bold or strikethrough at the caret of the block below the last one writes nothing, and the first letter typed writes the block with it", async () => {
  for (const [action, written] of [["mdb-bold", "**x**"], ["mdb-strike", "~~x~~"]]) {
    reset();
    const m = await page("Intro\n", { 0: 24 });
    await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
    act(m, action);
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection, Boolean(pendingOf(m))], ["Intro\n", "", { start: 0, end: 0 }, true], action);
    act(m, action);
    act(m, action);
    typed(m, "x");
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.doc.blocks.map(b => b.kind)], [`Intro\n\n${written}\n`, written, ["paragraph", "paragraph"]], action);
    await m.save();
    assert.equal(state.disk.get(FILE), `Intro\n\n${written}\n`, action);
  }
});

test("marks around a selection across the line breaks of a hard-wrapped paragraph, quote or item leave those breaks in the file", async () => {
  for (const [doc, select, action, marked] of [
    ["Para one\nline two\n\nEnd\n", [5, 13], "mdb-italic", "Para *one\nline* two\n\nEnd\n"],
    ["> one\n> two\n\nEnd\n", [0, 7], "mdb-bold", "> **one\n> two**\n\nEnd\n"],
    ["- item one\n  more\n\nEnd\n", [5, 13], "mdb-strike", "- item ~~one\n  more~~\n\nEnd\n"],
    ["Para one\nline two\n\nEnd\n", [5, 13], "mdb-link", "Para [one\nline](u) two\n\nEnd\n"],
  ]) {
    reset();
    const m = await page(doc, { 0: 60, 1: 38 });
    await openBlock(m, 0);
    const shown = m.view.field.value();
    m.view.field.select(...select);
    act(m, action);
    if (action === "mdb-link") {
      m.view.linkField.set_value("u");
      m.view.linkField.submit(m.cx);
    }
    assert.equal(m.view.text, marked, action);
    if (action !== "mdb-link") {
      act(m, action);
      assert.deepEqual([m.view.text, m.view.field.value()], [doc, shown], `${action} again`);
      act(m, action);
    }
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: select[0], end: select[1] }], `${action}: one undo`);
  }
});

const FORMAT_MARKS = ["bold", "italic", "underline", "strike", "code", "link"];
const BAR_ORDER = ["comment", "|", "style", "|", "bold", "italic", "underline", "strike", "code", "|", "color", "|", "list", "|", "link"];
// Seven square buttons, three with a chevron, five rules, the padding and the border.
const BAR_W = 7 * BAR.button + 3 * (BAR.button + BAR.chevron) + 5 * BAR.sep + 2 * (BAR.pad + 1);
const icon = name => `mods/potion/${name}.svg`;
const barOf = m => find(m.tree(), "md-format");
const barButtons = m => all(must(m.tree(), "md-format"), n => /^md-format-/.test(n.id ?? "")).map(n => (n.id.startsWith("md-format-rule-") ? "|" : n.id.slice("md-format-".length)));
const iconOf = node => all(node, n => n.kind === "svg")[0];
// Pressed: the icon in the accent colour on a quiet background.
const isPressed = node => node.style.bg === "hover" && iconOf(node).style.text_color === "accent";
const pressedMarks = m => {
  const t = m.tree();
  return FORMAT_MARKS.filter(mark => isPressed(must(t, `md-format-${mark}`)));
};
const barPress = (m, name) => fire(must(m.tree(), `md-format-${name}`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
const barMenuOf = (m, t = m.tree()) => all(t, n => /^md-bar-menu-/.test(n.id ?? ""))[0] ?? null;
const openMenu = m => barMenuOf(m)?.id.slice("md-bar-menu-".length) ?? null;
const rowNodes = m => all(barMenuOf(m), n => /^md-bar-row-/.test(n.id ?? ""));
const menuRows = m => rowNodes(m).map(n => n.id.slice("md-bar-row-".length));
const checkedRows = m => rowNodes(m).filter(n => all(n, k => k.kind === "svg" && k.path === icon("check")).length).map(n => n.id.slice("md-bar-row-".length));
const rowPress = (m, id) => fire(must(m.tree(), `md-bar-row-${id}`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
const fieldKeyUp = (m, keystroke, key, modifiers) => fire(must(m.tree(), `md-field-${m.view.activeKey}`), "on_key_up", { key, keystroke, modifiers: { ...NO_MODS, ...modifiers } }, m.cx);
// A press in the field being edited that leaves [start, end) selected (a drag, or a double-click on a word), read out
// 30 ms after its mouse-up.
// Where the edited field draws offset `at` when none of its lines wraps: { x, y } from its top-left, mid-row.
function fieldPoint(m, at) {
  const state = m.view.field, d = m.view.data.get(m.view.activeKey), value = state.value(), lineStart = value.lastIndexOf("\n", at - 1) + 1;
  const line = value.slice(0, lineStart).split("\n").length - 1;
  return { x: (drawnBefore(state, at) - drawnBefore(state, lineStart)) * m.view.calOf(d.style).advance, y: (line + 0.5) * d.row };
}
// A drag in the edited field from offset `start` to `end`, or a double-click at `start` (clicks 2), the field selecting
// [start, end).
async function selectByMouse(m, start, end, clicks = 1) {
  const key = m.view.activeKey, wrap = () => must(m.tree(), `md-field-${key}`);
  const from = fieldPoint(m, start), to = clicks > 1 ? from : fieldPoint(m, end);
  fire(wrap(), "on_mouse_down:left", fieldPress(m, key, from, { click_count: clicks }), m.cx);
  m.view.field.select(start, end);
  fire(wrap(), "on_mouse_up:left", fieldPress(m, key, to, { click_count: clicks }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
}

test("a drag or a double-click that leaves text selected in the paragraph being edited shows the format bar over the page; a click that leaves a caret does not", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  assert.equal(barOf(m), null, "a caret: no bar");
  await selectByMouse(m, 6, 11);
  assert.ok(barOf(m), "after the drag's readout");
  const t = m.tree();
  assert.deepEqual(must(t, "md-viewport").kids.map(k => k.id), ["md-scroller", "md-format", "md-cal"], "over the page, before the calibration strip");
  audit(t);
  await selectByMouse(m, 3, 3);
  assert.equal(barOf(m), null, "a click: its readout finds a caret");
  await selectByMouse(m, 0, 5, 2);
  assert.ok(barOf(m), "a double-click on a word");
});

test("the readout after a mouse selection asks the page to redraw, so the bar shows: Herdr ignores a redraw asked by a timer the size task started", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const p = { x: X + 20, y: topOf(m, 0) + 10 }, wrap = () => must(m.tree(), `md-field-${keyAt(m, 0)}`);
  fire(wrap(), "on_mouse_down:left", press(p), m.cx);
  m.view.field.select(6, 11);
  fire(wrap(), "on_mouse_up:left", press(p), m.cx);
  await flush();
  const asked = m.cx.notified, lost = m.cx.lostNotifies;
  await fire_timers(m.cx, { ms: 30 });
  await flush();
  assert.ok(barOf(m), "the bar is open");
  assert.ok(m.cx.notified > asked, "and the page was asked to draw it");
  assert.equal(m.cx.lostNotifies, lost, "no redraw went to a cx that draws nothing");
});

test("a right-click on selected text shows the format bar over it, keeping the selection; on a caret in a word it selects the word first", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const rightClick = async i => {
    const p = { x: X + 20, y: topOf(m, i) + 10 + (i ? 14 : 0) };
    fire(must(m.tree(), `md-field-${keyAt(m, i)}`), "on_mouse_up:right", press(p, { button: "right" }), m.cx);
    await flush();
  };
  m.view.field.select(0, 5);
  await rightClick(0);
  assert.deepEqual([selectedText(m), Boolean(barOf(m))], ["Hello", true]);
  m.view.field.select(8);
  await rightClick(0);
  assert.deepEqual([selectedText(m), Boolean(barOf(m))], ["world", true], "the word around the caret");
  m.view.blockField(keyAt(m, 1)).select(0, 3);
  await rightClick(1);
  assert.deepEqual([m.view.activeKey, selectedText(m), Boolean(barOf(m))], [keyAt(m, 1), "End", true], "in a block not being edited, that block takes the keyboard");
});

test("the key-up readout after Shift+arrows or Cmd+A shows the format bar; one that finds a caret, or only a space selected, takes it away", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 6);
  m.view.field.select(6, 8);
  keyUp(m, "right", { shift: true });
  await flush();
  assert.ok(barOf(m), "Shift+Right");
  m.view.field.select(8);
  keyUp(m, "right");
  await flush();
  assert.equal(barOf(m), null, "Right left a caret");
  m.view.field.select(0, 12);
  fieldKeyUp(m, "cmd-a", "a", { platform: true });
  await flush();
  assert.ok(barOf(m), "Cmd+A");
  m.view.field.select(5, 6);
  keyUp(m, "left", { shift: true });
  await flush();
  assert.equal(barOf(m), null, "a space alone");
});

// A drag over the page from column `a` to column `b` of block i's first row, as a press on its rendered text makes it.
async function dragOnPage(m, i, a, b) {
  const advance = STYLES.p.size * 0.47, y = topOf(m, i) + 14 + 10, at = col => ({ x: X + col * advance + 1, y });
  const vp = () => must(m.tree(), "md-viewport");
  fire(vp(), "on_mouse_down:left", press(at(a)), m.cx);
  fire(vp(), "on_mouse_move", { position: at(b), local_position: at(b), modifiers: NO_MODS, pressed_button: "left" }, m.cx);
  fire(vp(), "on_mouse_up:left", press(at(b), { click_count: 0 }), m.cx);
  await flush();
}
const selectedText = m => {
  const r = m.view.field.selected_range();
  return m.view.field.value().slice(r.start, r.end);
};

test("a drag or a double-click in a paragraph not being edited opens it with what its field selected, and the format bar over it", async () => {
  const doc = "Intro words\n\nThe **quick** brown fox\n\nEnd\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 38 });
  await pressIn(m, 1, 23, 14);
  assert.deepEqual([m.view.activeKey, selectedText(m)], [keyAt(m, 1), "brown fox"], "a drag, drawn backwards");
  assert.ok(barOf(m), "the bar shows from the readout");
  assert.equal(m.view.text, doc, "nothing written");
  await pressIn(m, 0, 6, 11);
  assert.deepEqual([m.view.activeKey, selectedText(m)], [keyAt(m, 0), "words"], "a double-click on a word");
  assert.ok(barOf(m));
});

test("a drag in the edited paragraph whose mouse-up lands beside its field still reads the selection and shows the format bar", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const inside = { x: X + 20, y: topOf(m, 0) + 10 }, beside = { x: 12, y: topOf(m, 0) + 10 };
  fire(must(m.tree(), `md-field-${keyAt(m, 0)}`), "on_mouse_down:left", press(inside), m.cx);
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press(inside), m.cx);
  m.view.field.select(6, 11);
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(beside, { click_count: 0 }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.equal(selectedText(m), "world");
  assert.ok(barOf(m), "read after the mouse-up the page heard");
});

test("a drag inside a code block not being edited leaves its rendered text selected and the editing where it was", async () => {
  const m = await page("First words\n\n```\nlet code = 1\n```\n", { 0: 24, 1: 60 });
  await openBlock(m, 0, 5);
  await dragOnPage(m, 1, 1, 6);
  assert.deepEqual([m.view.activeKey, barOf(m)], [keyAt(m, 0), null]);
});

test("the format bar shows in a heading, an item and a quote; not in a code block or the source of a table kept as source, in the Markdown view, or once the file can't be edited", async () => {
  const doc = "# Title words\n\n- item words\n\n> quote words\n\n```\ncode words\n```\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n";
  const m = await page(doc, { 0: 35, 1: 30, 2: 38, 3: 14 + 26 + 19.5, 4: 14 + 26 + 60 });
  for (const i of [0, 1, 2]) {
    await openBlock(m, i);
    await selectByMouse(m, 0, 5);
    assert.ok(barOf(m), m.view.doc.blocks[i].kind);
  }
  for (const i of [3, 4]) {
    await openBlock(m, i);
    await selectByMouse(m, 4, 8);
    assert.equal(barOf(m), null, m.view.doc.blocks[i].kind);
  }
  await openBlock(m, 0);
  await selectByMouse(m, 0, 5);
  assert.ok(barOf(m));
  await m.key("cmd-e");
  assert.equal(m.view.mode, "markdown");
  await m.key("cmd-e");
  assert.equal(barOf(m), null, "after Markdown and back");
  await openBlock(m, 0);
  await selectByMouse(m, 0, 5);
  assert.ok(barOf(m));
  m.view.locked = "Read-only: unusual characters";
  assert.equal(barOf(m), null, "read-only: the bar goes at once");
});

test("the format bar and the slash menu never show together: typing a space and / over the selection opens the menu, and a Shift+arrow selection closes it for the bar", async () => {
  const m = await page("Hello world\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  typed(m, " /");
  assert.deepEqual([m.view.field.value(), Boolean(menuOf(m)), barOf(m)], ["Hello  /", true, null]);
  m.view.field.select(7, 8);
  keyUp(m, "left", { shift: true });
  await flush();
  assert.deepEqual([menuOf(m), Boolean(barOf(m))], [null, true]);
});

test("the format bar goes when the field is typed in, a press lands beside it, another block opens, the block is rewritten from outside or the field loses the keyboard; a change elsewhere in the file keeps it", async () => {
  const opened = async () => {
    reset();
    const m = await page("Hello world.\n\nNext\n", { 0: 24, 1: 38 });
    await openBlock(m, 0);
    await selectByMouse(m, 6, 11);
    assert.ok(barOf(m), "open");
    return m;
  };
  let m = await opened();
  m.view.field.type("x", m.cx);
  assert.deepEqual([barOf(m), m.view.text], [null, "Hello x.\n\nNext\n"], "typing");
  m = await opened();
  fire(must(m.tree(), "md-format"), "on_mouse_down_out", press({ x: 600, y: 300 }), m.cx);
  assert.equal(barOf(m), null, "a press outside it");
  m = await opened();
  fire(must(m.tree(), "md-viewport"), "on_mouse_down:left", press({ x: 600, y: 300 }), m.cx);
  assert.equal(barOf(m), null, "a press on the page");
  m = await opened();
  await clickAt(m, { x: X + 2, y: topOf(m, 1) + 14 + 5 });
  assert.deepEqual([m.view.activeKey, barOf(m)], [keyAt(m, 1), null], "another block opened");
  m = await opened();
  state.disk.set(FILE, "Hello world.\n\nNext\n\nAgent line\n");
  await m.touch([FILE]);
  assert.ok(barOf(m), "a change elsewhere keeps it");
  state.disk.set(FILE, "Oh hello world.\n\nNext\n\nAgent line\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.field.value(), barOf(m)], ["Oh hello world.", null], "the block rewritten from outside");
  m = await opened();
  m.view.field.blur(m.cx);
  assert.equal(barOf(m), null, "the field lost the keyboard");
});

test("Escape closes the format bar and keeps the selection; a second Escape stops editing", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  escape(m);
  assert.deepEqual([barOf(m), ...editing(m)], [null, keyAt(m, 0), "Hello world.", { start: 6, end: 11 }]);
  escape(m);
  assert.equal(m.view.activeKey, null);
});

test("the format bar sits over the selection's first row at its start column, under its last row when there is no room above", async () => {
  const h = BAR.button + 2 * (BAR.pad + 1), advance = STYLES.p.size * 0.47;
  const m = await page("Intro\n\nHello world.\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
  await openBlock(m, 1);
  await selectByMouse(m, 6, 11);
  const row = topOf(m, 1) + 14;
  assert.deepEqual([barOf(m).style.top, barOf(m).style.left], [row - BAR.gap - h, X + 6 * advance], "over the row, its left edge at 'world'");
  await openBlock(m, 0);
  await selectByMouse(m, 0, 5);
  assert.deepEqual([barOf(m).style.top, barOf(m).style.left], [topOf(m, 0) + 24 + BAR.gap, X], "no room over the first block's row: under it");
  reset();
  const n = await page("Para one\nline two\n\nEnd\n", { 0: 48, 1: 38 });
  await openBlock(n, 0);
  await dragInField(n, 0, { x: 5 * advance, y: 12 }, { x: 4 * advance, y: 36 }, { start: 5, end: 13 });
  assert.deepEqual([barOf(n).style.top, barOf(n).style.left], [topOf(n, 0) + 2 * 24 + BAR.gap, X + 5 * advance], "under the last of two rows, at the start's column");
});

test("in a pane too narrow for it the format bar wraps onto rows that fit and stays inside the pane", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  assert.equal(barOf(m).style.w, BAR_W, "one row in a wide pane");
  for (const viewW of [BAR_W + 2 * BAR.margin - 1, 300, 200]) {
    viewportOf(m, viewW, 600);
    const bar = barOf(m).style;
    assert.ok(bar.left >= BAR.margin && bar.left + bar.w <= viewW - BAR.margin, `${viewW}: inside the pane`);
    assert.ok(bar.h > BAR.button + 2 * (BAR.pad + 1), `${viewW}: on more than one row`);
    assert.deepEqual(barButtons(m).filter(k => k !== "|"), BAR_ORDER.filter(k => k !== "|"), `${viewW}: every button, in order`);
  }
});

test("the format bar moves with the page as it scrolls, hidden while its row is off the page and back when it returns", async () => {
  const h = BAR.button + 2 * (BAR.pad + 1);
  const m = await tall(200);
  await openBlock(m, 3);
  await selectByMouse(m, 0, 9);
  const row = topOf(m, 3) + 14;
  assert.equal(barOf(m).style.top, row - BAR.gap - h);
  wheel(m, -30);
  assert.equal(barOf(m).style.top, row - 30 - BAR.gap - h, "up with the page");
  wheel(m, -150);
  assert.equal(barOf(m), null, "its row is above the page");
  wheel(m, 180);
  assert.equal(barOf(m).style.top, row - BAR.gap - h, "back with its row");
});

test("a press on a bar button does what its key does: the selection keeps the word, its marks with it, and the bar stays, its button pressed, so marks stack; a second press takes the mark off", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  assert.deepEqual(pressedMarks(m), []);
  for (const [mark, marked] of [["bold", "**world**"], ["italic", "*world*"], ["underline", "<u>world</u>"], ["strike", "~~world~~"], ["code", "`world`"]]) {
    const stopped = m.cx.stopped;
    barPress(m, mark);
    assert.equal(m.cx.stopped - stopped, 1, `${mark}: the press goes no further`);
    assert.deepEqual([m.view.text, ...editing(m)], [`Hello ${marked}.\n\nEnd\n`, keyAt(m, 0), `Hello ${marked}.`, { start: 6, end: 6 + marked.length }], mark);
    assert.deepEqual(pressedMarks(m), [mark], `${mark}: the bar stays, its button pressed`);
    barPress(m, mark);
    assert.deepEqual([m.view.text, m.view.field.selection, pressedMarks(m)], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }, []], `${mark} again`);
  }
  barPress(m, "bold");
  barPress(m, "italic");
  assert.deepEqual([m.view.text, m.view.field.selection, pressedMarks(m)], ["Hello ***world***.\n\nEnd\n", { start: 6, end: 17 }, ["bold", "italic"]], "stacked");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world**.\n\nEnd\n", { start: 6, end: 15 }], "one Cmd+Z per press");
});

test("a button shows pressed while its mark is on the selection, by the test its key takes the mark off with", async () => {
  const m = await page("Say **bold** and *it* and <u>low</u> and ~~gone~~ and `code` and [link](https://a.org).\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const value = m.view.field.value(), span = word => [value.indexOf(word), value.indexOf(word) + word.length];
  for (const [word, marks] of [["bold", ["bold"]], ["it", ["italic"]], ["low", ["underline"]], ["gone", ["strike"]], ["code", ["code"]], ["link", ["link"]], ["and", []], ["**bold**", ["bold"]]]) {
    // A drag inside a word drawn whole takes the whole word; with the caret in it first, its letters can be selected.
    await caretTo(m, span(word)[0] + 1);
    await selectByMouse(m, ...span(word));
    assert.deepEqual(pressedMarks(m), marks, word);
  }
});

test("a format key over a partly bold selection makes all of it bold, the bar's button then pressed; again, all of it plain", async () => {
  const m = await page("Plain text and **bold words** here.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await caretTo(m, 18);
  await selectByMouse(m, 6, 19);
  assert.deepEqual(pressedMarks(m), [], "partly bold: not pressed");
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Plain **text and bold words** here.\n\nEnd\n");
  const v = m.view.field.value(), sel = m.view.field.selection;
  assert.equal(v.slice(sel.start, sel.end).replaceAll("*", ""), "text and bo", "the same letters selected");
  assert.deepEqual(pressedMarks(m), ["bold"], "all bold: pressed");
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Plain text and bo**ld words** here.\n\nEnd\n");
  assert.deepEqual(pressedMarks(m), []);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Plain **text and bold words** here.\n\nEnd\n", "one undo step per key");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Plain text and **bold words** here.\n\nEnd\n");
});

test("presses and pointer moves on the format bar go no further than it, so the page and the field under it take nothing", async () => {
  const m = await page("Plain words\n\nHello world.\n\nMore plain words\n", { 0: 24, 1: 38, 2: 38 });
  calibrate(m);
  await openBlock(m, 1);
  await selectByMouse(m, 6, 11);
  const stopped = m.cx.stopped, p = { x: X + 60, y: topOf(m, 1) };
  fire(must(m.tree(), "md-format"), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
  fire(must(m.tree(), "md-format"), "on_mouse_down:left", press(p), m.cx);
  fire(must(m.tree(), "md-format"), "on_mouse_up:left", press(p), m.cx);
  assert.equal(m.cx.stopped - stopped, 3, "none of them goes on");
  await flush();
  assert.deepEqual([Boolean(barOf(m)), m.view.press, m.view.sel, ...editing(m)], [true, null, null, keyAt(m, 1), "Hello world.", { start: 6, end: 11 }], "a press on its padding changes nothing");
});

test("the Text style and List buttons show the edited block's style: Text for a paragraph, Heading 2 for a heading, the numbered list, pressed, for a numbered item; a heading the menu has no row for, a plain heading", async () => {
  const m = await page("## Title words\n\nHello world.\n\n1. item words\n\n#### Deep words\n", { 0: 35, 1: 38, 2: 30, 3: 38 });
  for (const [i, style, list, listed] of [[0, "heading-2", "list", false], [1, "type", "list", false], [2, "type", "list-ordered", true], [3, "heading", "list", false]]) {
    await openBlock(m, i);
    await selectByMouse(m, 0, 5);
    const t = m.tree(), styleButton = must(t, "md-format-style"), listButton = must(t, "md-format-list"), kind = m.view.doc.blocks[i].kind;
    assert.deepEqual([iconOf(styleButton).path, iconOf(listButton).path], [icon(style), icon(list)], kind);
    assert.deepEqual([isPressed(styleButton), isPressed(listButton)], [false, listed], kind);
  }
});

test("a menu button opens its menu under it, one menu at a time; a second press or Escape closes it and leaves the bar, and Escape again closes the bar", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  assert.equal(openMenu(m), null);
  barPress(m, "style");
  const t = m.tree(), bar = must(t, "md-format").style, menu = barMenuOf(m, t), button = { x: BAR.pad + 1 + BAR.button + BAR.sep, y: BAR.pad + 1 };
  assert.equal(menu.id, "md-bar-menu-style");
  assert.deepEqual([menu.style.left, menu.style.top], [bar.left + button.x, bar.top + button.y + BAR.button + BAR_MENU.gap], "under its button");
  assert.deepEqual(must(t, "md-viewport").kids.map(k => k.id), ["md-scroller", "md-format", "md-bar-menu-style", "md-cal"], "over the page, with the bar");
  assert.equal(must(t, "md-format-style").style.bg, "hover", "its button shows it open");
  audit(t);
  barPress(m, "list");
  assert.equal(openMenu(m), "list", "one at a time");
  barPress(m, "list");
  assert.deepEqual([openMenu(m), Boolean(barOf(m))], [null, true], "a second press closes it, the bar stays");
  barPress(m, "color");
  escape(m);
  assert.deepEqual([openMenu(m), Boolean(barOf(m)), ...editing(m)], [null, true, keyAt(m, 0), "Hello world.", { start: 6, end: 11 }], "Escape closes the menu");
  escape(m);
  assert.deepEqual([barOf(m), m.view.activeKey], [null, keyAt(m, 0)], "Escape again closes the bar");
});

test("a bar menu is as tall as what it holds: its rows, its section titles, its padding and its border", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  for (const name of ["style", "list", "color"]) {
    barPress(m, name);
    const menu = barMenuOf(m), held = menu.kids.reduce((h, k) => h + k.style.h, 0);
    assert.equal(menu.style.h, held + 2 * menu.style.p + 2, `the ${name} menu, in a 1 px border`);
  }
});

test("a press outside an open menu closes it and the bar; a press on the menu keeps both; one on the bar closes the menu and does what the bar does there", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  barPress(m, "color");
  const bar = barOf(m).style, menu = barMenuOf(m).style, onMenu = { x: menu.left - bar.left + 10, y: menu.top - bar.top + 10 };
  fire(must(m.tree(), "md-format"), "on_mouse_down_out", press(onMenu), m.cx);
  assert.deepEqual([openMenu(m), Boolean(barOf(m))], ["color", true], "a press on the menu is outside the bar, but not outside the menu");
  fire(must(m.tree(), "md-format"), "on_mouse_down:left", press({ x: 2, y: 2 }), m.cx);
  assert.deepEqual([openMenu(m), Boolean(barOf(m))], [null, true], "a press on the bar's padding");
  barPress(m, "color");
  barPress(m, "bold");
  assert.deepEqual([openMenu(m), m.view.text, Boolean(barOf(m))], [null, "Hello **world**.\n\nEnd\n", true], "a press on a mark's button");
  barPress(m, "color");
  fire(must(m.tree(), "md-format"), "on_mouse_down_out", press({ x: -40, y: 300 }), m.cx);
  assert.deepEqual([openMenu(m), barOf(m)], [null, null], "a press elsewhere");
});

test("an open menu goes with the bar and does not come back with it: typing, or a click in the field, closes both", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  barPress(m, "style");
  await selectByMouse(m, 3, 3);
  await selectByMouse(m, 6, 11);
  assert.deepEqual([Boolean(barOf(m)), openMenu(m)], [true, null], "after a click");
  barPress(m, "list");
  m.view.field.type("x", m.cx);
  m.view.field.select(0, 5);
  keyUp(m, "left", { shift: true });
  await flush();
  assert.deepEqual([Boolean(barOf(m)), openMenu(m)], [true, null], "after typing");
});

test("the Text style menu holds Text, Heading 1 to 3 and Quote, the block's style checked; a pick turns the block into it as one Cmd+Z, the same text selected and the bar over it", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  barPress(m, "style");
  assert.deepEqual(menuRows(m), ["text", "h1", "h2", "h3", "quote"]);
  assert.deepEqual(checkedRows(m), ["text"]);
  const entries = m.view.history.entries.length, stopped = m.cx.stopped;
  rowPress(m, "h2");
  assert.equal(m.cx.stopped - stopped, 1, "the press goes no further");
  assert.equal(m.view.text, "## Hello world.\n\nEnd\n");
  assert.equal(m.view.history.entries.length, entries + 1, "one entry");
  assert.deepEqual([m.view.blockByKey(m.view.activeKey).kind, selectedText(m), Boolean(barOf(m)), openMenu(m)], ["heading", "world", true, null]);
  assert.equal(iconOf(must(m.tree(), "md-format-style")).path, icon("heading-2"));
  barPress(m, "style");
  assert.deepEqual(checkedRows(m), ["h2"]);
  rowPress(m, "quote");
  assert.deepEqual([m.view.text, selectedText(m), Boolean(barOf(m))], ["> Hello world.\n\nEnd\n", "world", true]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, selectedText(m)], ["## Hello world.\n\nEnd\n", "world"], "one Cmd+Z, the selection back");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, selectedText(m)], ["Hello world.\n\nEnd\n", "world"]);
});

test("a Text style pick keeps the selection on the same text when the block's text moves, and the checked style changes nothing", async () => {
  const m = await page("Para one\nline two\n\nEnd\n", { 0: 48, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 9, 13);
  barPress(m, "style");
  rowPress(m, "h1");
  assert.deepEqual([m.view.text, selectedText(m), Boolean(barOf(m))], ["# Para one line two\n\nEnd\n", "line", true], "a heading has one line");
  const entries = m.view.history.entries.length, log = m.view.field.log.length;
  barPress(m, "style");
  rowPress(m, "h1");
  assert.deepEqual([m.view.text, m.view.history.entries.length, replaces(m.view.field, log), selectedText(m), Boolean(barOf(m)), openMenu(m)], ["# Para one line two\n\nEnd\n", entries, [], "line", true, null]);
});

test("the List menu holds Bulleted, Numbered and To-do list; a pick makes the block an item of that list and the checked one a paragraph again, each one Cmd+Z, the selection kept", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  barPress(m, "list");
  assert.deepEqual(menuRows(m), ["ul", "ol", "todo"]);
  assert.deepEqual(checkedRows(m), []);
  rowPress(m, "ol");
  const listButton = () => must(m.tree(), "md-format-list");
  assert.deepEqual([m.view.text, selectedText(m), Boolean(barOf(m)), openMenu(m)], ["1. Hello world.\n\nEnd\n", "world", true, null]);
  assert.deepEqual([isPressed(listButton()), iconOf(listButton()).path], [true, icon("list-ordered")]);
  barPress(m, "list");
  assert.deepEqual(checkedRows(m), ["ol"]);
  rowPress(m, "todo");
  const task = "- [ ] Hello world.\n\nEnd\n";
  assert.deepEqual([m.view.text, selectedText(m), iconOf(listButton()).path], [task, "world", icon("list-todo")], "one space after the marker, as /todo writes it");
  barPress(m, "list");
  const entries = m.view.history.entries.length;
  rowPress(m, "todo");
  assert.deepEqual([m.view.text, m.view.history.entries.length, selectedText(m), Boolean(barOf(m)), isPressed(listButton())], ["Hello world.\n\nEnd\n", entries + 1, "world", true, false], "the checked list: a paragraph again");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, selectedText(m)], [task, "world"]);
});

test("the Colour menu holds a row for each text colour and the highlight, each with a swatch in the colour the text draws in; plain text has Default and No highlight checked", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  barPress(m, "color");
  const t = m.tree(), menu = barMenuOf(m, t), th = theme(), swatch = id => must(t, `md-bar-swatch-${id}`).style;
  assert.equal(menu.id, "md-bar-menu-color");
  assert.deepEqual(menuRows(m), ["text-default", ...TEXT_COLORS.map(c => `text-${c}`), "highlight-none", "highlight-yellow"]);
  assert.equal(swatch("text-default").bg, "foreground");
  for (const c of TEXT_COLORS) assert.equal(swatch(`text-${c}`).bg, textColor(th, c), c);
  assert.equal(swatch("highlight-yellow").bg, highlightColor(th), "the editor's muted ochre");
  assert.deepEqual(checkedRows(m), ["text-default", "highlight-none"]);
  audit(t);
});

test("a Colour menu pick colours or highlights the selection as one Cmd+Z, closes the menu and keeps the bar and the selection; the Colour button shows the selection's colour and highlight", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  for (const c of TEXT_COLORS) {
    barPress(m, "color");
    const entries = m.view.history.entries.length;
    rowPress(m, `text-${c}`);
    assert.equal(m.view.text, `Hello <span style="color: ${c}">world</span>.\n\nEnd\n`, c);
    assert.deepEqual([m.view.history.entries.length, openMenu(m), Boolean(barOf(m)), selectedText(m).includes("world")], [entries + 1, null, true, true], c);
    assert.equal(iconOf(must(m.tree(), "md-format-color")).style.text_color, textColor(theme(), c), `${c}: the button's icon`);
    barPress(m, "color");
    assert.deepEqual(checkedRows(m), [`text-${c}`, "highlight-none"], `${c}: checked`);
    barPress(m, "color");
  }
  barPress(m, "color");
  rowPress(m, "text-default");
  assert.deepEqual([m.view.text, iconOf(must(m.tree(), "md-format-color")).style.text_color], ["Hello world.\n\nEnd\n", "muted"], "Default takes the colour off");
  barPress(m, "color");
  rowPress(m, "highlight-yellow");
  assert.deepEqual([m.view.text, must(m.tree(), "md-format-color").style.bg], ["Hello <mark>world</mark>.\n\nEnd\n", highlightColor(theme())]);
  barPress(m, "color");
  assert.deepEqual(checkedRows(m), ["text-default", "highlight-yellow"]);
  rowPress(m, "highlight-none");
  assert.deepEqual([m.view.text, Boolean(barOf(m)), selectedText(m)], ["Hello world.\n\nEnd\n", true, "world"]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello <mark>world</mark>.\n\nEnd\n", "one Cmd+Z");
});

test("the Colour menu checks no text colour and no highlight for a selection whose colours or highlights differ", async () => {
  const doc = 'Say <span style="color: red">red</span> and <mark>marked</mark> words.\n\nEnd\n';
  const m = await page(doc, { 0: 24, 1: 38 });
  await openBlock(m, 0);
  const value = m.view.field.value(), span = word => [value.indexOf(word), value.indexOf(word) + word.length];
  await caretTo(m, span("red")[0] + 1);
  await selectByMouse(m, ...span("red"));
  barPress(m, "color");
  assert.deepEqual(checkedRows(m), ["text-red", "highlight-none"], "all red");
  await selectByMouse(m, 0, value.length);
  barPress(m, "color");
  assert.deepEqual(checkedRows(m), [], "red and default, marked and not");
});

test("presses and pointer moves on a bar menu go no further, the row under the pointer highlights, and the field keeps the keyboard and its selection through every press on the bar and its menus", async () => {
  const m = await page("Plain words\n\nHello world.\n\nMore plain words\n", { 0: 24, 1: 38, 2: 38 });
  calibrate(m);
  await openBlock(m, 1);
  await selectByMouse(m, 6, 11);
  const p = { x: X + 60, y: topOf(m, 1) + 60 };
  barPress(m, "style");
  const stopped = m.cx.stopped;
  fire(barMenuOf(m), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
  fire(barMenuOf(m), "on_mouse_down:left", press(p), m.cx);
  fire(barMenuOf(m), "on_mouse_up:left", press(p), m.cx);
  fire(must(m.tree(), "md-bar-row-h1"), "on_mouse_move", { position: p, local_position: p, modifiers: NO_MODS }, m.cx);
  assert.equal(m.cx.stopped - stopped, 4, "none of them goes on");
  await flush();
  assert.deepEqual(rowNodes(m).filter(n => n.style.bg === "hover").map(n => n.id), ["md-bar-row-h1"], "the row under the pointer");
  assert.deepEqual([openMenu(m), m.view.press, m.view.sel, m.view.field.focused, ...editing(m)], ["style", null, null, true, keyAt(m, 1), "Hello world.", { start: 6, end: 11 }]);
  for (const name of ["color", "list", "list", "style"]) barPress(m, name);
  rowPress(m, "h3");
  barPress(m, "color");
  rowPress(m, "text-teal");
  assert.deepEqual([m.view.field.focused, m.view.blockByKey(m.view.activeKey).kind, selectedText(m).includes("world"), Boolean(barOf(m))], [true, "heading", true, true]);
});

const noteBoxOf = m => find(m.tree(), "md-note");
const writeNote = (m, text) => m.view.noteField.set_value(text);
const saveNote = m => m.view.noteField.submit(m.cx);
const cardOf = m => find(m.tree(), "md-notes-card");
const badgeOf = (m, i) => find(m.tree(), `md-notes-${keyAt(m, i)}`);
const cardPress = (m, id) => fire(must(m.tree(), id), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
// A click on block i's comment count.
const clickCount = (m, i) => clickAt(m, { x: leftOf(m) + m.view.data.get(keyAt(m, i)).notesX + 5, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).notesY + 5 });
// A pane too narrow for the margin: comments show as a count beside their block.
const NARROW_PANE = 800;
const narrowPage = (disk, sizes, viewH = 600) => page(disk, sizes, viewH, NARROW_PANE);

test("Cmd+Alt+M on a selection opens the comment box where the bar was, holding the keyboard; Enter writes {==…==}{>>time | …<<} as one undo step and the field gets the keyboard back, the caret after it", async () => {
  await atTime(NOW, async () => {
    const advance = STYLES.p.size * 0.47;
    const m = await page("Intro\n\nHello world.\n\nEnd\n", { 0: 24, 1: 38, 2: 38 });
    await openBlock(m, 1);
    await selectByMouse(m, 6, 11);
    assert.ok(barOf(m));
    act(m, "mdb-comment");
    const t = m.tree(), box = must(t, "md-note");
    assert.equal(barOf(m), null, "the bar gives way to the box");
    assert.equal(box.style.key_context, NOTE);
    assert.equal(all(box, n => n.kind === "textarea")[0].state, m.view.noteField);
    assert.deepEqual([box.style.top, box.style.left, box.style.w], [topOf(m, 1) + 14 - BAR.gap - NOTE_BOX.h, X + 6 * advance, NOTE_BOX.w], "over the selection, as the bar");
    assert.deepEqual([m.view.noteField.focused, m.view.noteField.value()], [true, ""]);
    assert.deepEqual(editing(m), [keyAt(m, 1), "Hello world.", { start: 6, end: 11 }], "the field keeps its selection");
    audit(t);
    m.view.field.focused = false;
    writeNote(m, "too early?");
    saveNote(m);
    const written = "Hello {==world==}{>>2026-11-16 22:00 | too early?<<}";
    assert.equal(m.view.text, `Intro\n\n${written}.\n\nEnd\n`);
    assert.deepEqual([noteBoxOf(m), ...editing(m), m.view.field.focused], [null, keyAt(m, 1), `${written}.`, { start: written.length, end: written.length }, true]);
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.selection], ["Intro\n\nHello world.\n\nEnd\n", { start: 6, end: 11 }], "one Cmd+Z, the selection back");
  });
});

test("the bar's Comment button opens the same box, and is never shown pressed", async () => {
  await atTime(NOW, async () => {
    const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
    await openBlock(m, 0);
    await selectByMouse(m, 6, 11);
    assert.equal(isPressed(must(m.tree(), "md-format-comment")), false);
    const stopped = m.cx.stopped;
    barPress(m, "comment");
    assert.equal(m.cx.stopped - stopped, 1, "the press goes no further");
    assert.deepEqual([Boolean(noteBoxOf(m)), barOf(m), m.view.noteField.focused], [true, null, true]);
    writeNote(m, "a\nb");
    saveNote(m);
    assert.equal(m.view.text, "Hello {==world==}{>>2026-11-16 22:00 | a b<<}.\n\nEnd\n", "one line");
  });
});

test("Escape in the comment box writes nothing and gives the field its selection back; so does an empty comment", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  act(m, "mdb-comment");
  writeNote(m, "never mind");
  m.view.field.focused = false;
  act(m, "mdb-note-cancel");
  assert.deepEqual([noteBoxOf(m), m.view.text, ...editing(m), m.view.field.focused, m.view.history.canUndo], [null, "Hello world.\n\nEnd\n", keyAt(m, 0), "Hello world.", { start: 6, end: 11 }, true, false]);
  act(m, "mdb-comment");
  assert.equal(m.view.noteField.value(), "", "a new box starts empty");
  writeNote(m, "  \n ");
  saveNote(m);
  assert.deepEqual([noteBoxOf(m), m.view.text, ...editing(m), m.view.history.canUndo], [null, "Hello world.\n\nEnd\n", keyAt(m, 0), "Hello world.", { start: 6, end: 11 }, false]);
});

test("Cmd+Alt+M at a plain caret writes a point comment there", async () => {
  await atTime(NOW, async () => {
    const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
    await openBlock(m, 0);
    await selectByMouse(m, 5, 5);
    act(m, "mdb-comment");
    assert.ok(noteBoxOf(m), "a caret gets the box too");
    writeNote(m, "here");
    saveNote(m);
    const after = "Hello{>>2026-11-16 22:00 | here<<}".length;
    assert.deepEqual([m.view.text, m.view.field.selection], ["Hello{>>2026-11-16 22:00 | here<<} world.\n\nEnd\n", { start: after, end: after }]);
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.selection], ["Hello world.\n\nEnd\n", { start: 5, end: 5 }]);
  });
});

test("a selection that would cut through a comment's marks, or reach into code, gets a notice and no box", async () => {
  const m = await page("Hello {==world==}{>>n<<} here, `code` too.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 9, 30);
  act(m, "mdb-comment");
  assert.deepEqual([noteBoxOf(m), calls.notify], [null, [{ title: "A comment can't cut through another one", level: "info" }]]);
  const code = m.view.field.value().indexOf("code");
  await caretTo(m, code + 1);
  await selectByMouse(m, code + 1, code + 3);
  act(m, "mdb-comment");
  assert.deepEqual([noteBoxOf(m), calls.notify.at(-1)], [null, { title: "Comments can't go in code", level: "info" }]);
  assert.equal(m.view.text, "Hello {==world==}{>>n<<} here, `code` too.\n\nEnd\n");
});

test("Reading draws marked text in the muted highlight, the marks and the comment left out and a point comment a marker; the field holds them as written", async () => {
  state.theme = { ...theme(), background: "#191919" };
  const m = await page("Hello {==big **world**==}{>>note<<}, again{>>p<<} <mark>lit</mark>.\n\nEnd\n", { 0: 24, 1: 38 });
  const field = ownField(m, 0), draw = x => inputOf(m, 0).token({ token: x.token, range: x.range, selected: false, line_height: 24, available_width: 700 }, m.cx);
  const marked = () => field.tokens().map(x => all(draw(x), n => n.style.bg !== undefined).map(n => n.style.bg));
  assert.deepEqual(field.tokens().map(x => x.token.label), ["big ", "world,", POINT, "lit."], "what shows of the marked words, the point comment and the highlight");
  assert.deepEqual(marked(), [["#4a3b20"], ["#4a3b20"], ["#4a3b20"], ["#4a3b20"]], "an opaque ochre, quiet on a dark page");
  state.theme = { ...theme(), background: "#ffffff" };
  m.tree();
  await fire_timers(m.cx, { ms: 0 });
  assert.deepEqual(marked(), [["#f6e8cd"], ["#f6e8cd"], ["#f6e8cd"], ["#f6e8cd"]], "a light theme: a soft beige");
  assert.equal(field.value(), "Hello {==big **world**==}{>>note<<}, again{>>p<<} <mark>lit</mark>.");
});

test("in a narrow pane a block with comments shows their count at its first row; a click on it opens a card of its comments: the marked text, the time, the comment without its stamp, Edit and Resolve", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==b==}{>>2026-11-15 08:05 | first<<} c {>>second<<}.\n\nOnly {==lit==}.\n\n```\n{>>code<<}\n```\n";
    const m = await narrowPage(doc, { 0: 24, 1: 38, 2: 14 + 26 + 19.5 });
    let t = m.tree();
    const badge = must(t, `md-notes-${keyAt(m, 0)}`);
    assert.deepEqual([textOf(badge).trim(), badge.style.left, badge.style.top], ["2", 716 - NOTES.w, (24 - NOTES.h) / 2], "no room right of the column: at its right edge");
    assert.deepEqual(all(t, n => /^md-notes-/.test(n.id ?? "")).map(n => n.id), [`md-notes-${keyAt(m, 0)}`], "a highlight alone, or code, has none");
    assert.deepEqual(cardsOf(m, t), [], "no margin");
    await clickCount(m, 0);
    t = m.tree();
    const card = must(t, "md-notes-card");
    assert.equal(m.view.activeKey, null, "a click on the count opens no block");
    assert.deepEqual([card.style.top, card.style.left, card.style.w], [topOf(m, 0) + (24 - NOTES.h) / 2 + NOTES.h + CARD.gap, leftOf(m) + 716 - CARD.w, CARD.w]);
    assert.match(textOf(must(card, "md-note-0")), /^b Nov 15 first Edit Resolve$/);
    assert.match(textOf(must(card, "md-note-1")), /^second Edit Resolve$/, "a point comment has no marked text, one with no stamp no time");
    assert.ok(find(card, "md-note-edit-1") && find(card, "md-note-resolve-1"));
    assert.ok(typeof card.handlers.on_mouse_down_out === "function");
    audit(t);
    fire(card, "on_mouse_down_out", press({ x: 10, y: 10 }), m.cx);
    assert.equal(cardOf(m), null, "a press outside closes it");
    await clickCount(m, 0);
    await m.key("escape");
    assert.equal(cardOf(m), null, "so does Escape");
  });
});

test("the block being edited keeps its comment count, which counts what the field holds, and a click on it opens its card", async () => {
  const m = await narrowPage("A {==b==}{>>first<<} c.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0, 2);
  assert.equal(textOf(must(m.tree(), `md-notes-${keyAt(m, 0)}`)).trim(), "1", "editing does not hide it");
  m.view.field.select(m.view.field.value().length);
  m.view.field.type(" {>>second<<}", m.cx);
  await m.view.redraw([keyAt(m, 0)], m.cx);
  assert.equal(textOf(must(m.tree(), `md-notes-${keyAt(m, 0)}`)).trim(), "2", "a comment typed in counts");
  await clickCount(m, 0);
  const card = must(m.tree(), "md-notes-card");
  assert.match(textOf(must(card, "md-note-0")), /^b first Edit Resolve$/);
  assert.match(textOf(must(card, "md-note-1")), /^second Edit Resolve$/);
});

test("Resolve takes a comment off and keeps its marked text, one undo step each; the card follows what is left", async () => {
  const doc = "A {==b==}{>>first<<} c {>>second<<}.\n\nEnd\n";
  const m = await narrowPage(doc, { 0: 24, 1: 38 });
  await clickCount(m, 0);
  cardPress(m, "md-note-resolve-0");
  assert.equal(m.view.text, "A b c {>>second<<}.\n\nEnd\n");
  assert.deepEqual([m.view.activeKey, textOf(must(m.tree(), "md-note-0")), find(m.tree(), "md-note-1")], [null, "second Edit Resolve", null]);
  assert.equal(textOf(badgeOf(m, 0)).trim(), "1");
  cardPress(m, "md-note-resolve-0");
  assert.deepEqual([m.view.text, cardOf(m), badgeOf(m, 0)], ["A b c .\n\nEnd\n", null, null], "the last one: no card, no count");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "A b c {>>second<<}.\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
});

test("Edit opens the block with the marked text selected and the box holding the comment without its stamp; Enter swaps it as one undo step, keeping its time", async () => {
  const value = "A {==b==}{>>2026-11-15 08:05 | first<<} c {>>second<<}.", doc = `${value}\n\nEnd\n`;
  const m = await narrowPage(doc, { 0: 24, 1: 38 });
  await clickCount(m, 0);
  cardPress(m, "md-note-edit-0");
  assert.deepEqual([...editing(m), cardOf(m), Boolean(noteBoxOf(m)), m.view.noteField.value(), m.view.noteField.focused],
    [keyAt(m, 0), value, { start: 2, end: 39 }, null, true, "first", true]);
  writeNote(m, "changed");
  saveNote(m);
  const written = "A {==b==}{>>2026-11-15 08:05 | changed<<}";
  assert.deepEqual([m.view.text, m.view.field.selection, noteBoxOf(m)], [`${written} c {>>second<<}.\n\nEnd\n`, { start: written.length, end: written.length }, null]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 2, end: 39 }]);
  await escape(m);
  await clickCount(m, 0);
  cardPress(m, "md-note-edit-1");
  const point = value.indexOf("{>>second");
  assert.deepEqual([m.view.field.selection, m.view.noteField.value()], [{ start: point, end: point }, "second"], "a point comment: the caret where it is");
  act(m, "mdb-note-cancel");
  assert.deepEqual([noteBoxOf(m), m.view.text, m.view.field.selection], [null, doc, { start: point, end: point }]);
});

test("a file that can't be edited shows the card without Edit and Resolve", async () => {
  const m = await mountReadOnly({ disk: "A {==b==}{>>first<<} c.\n" });
  viewportOf(m, NARROW_PANE);
  await heights(m, { 0: 24 });
  await clickCount(m, 0);
  const card = must(m.tree(), "md-notes-card");
  assert.equal(textOf(must(card, "md-note-0")), "b first");
  assert.deepEqual([find(card, "md-note-edit-0"), find(card, "md-note-resolve-0")], [null, null]);
});

test("the footer counts the file's comments when there are any, the block being edited as typed", async () => {
  const doc = "A {==b==}{>>one<<}.\n\n- item {>>two<<}\n\n```\n{>>not one<<}\n```\n\nPlain {==lit==} words.\n";
  const m = await page(doc, { 0: 24, 1: 38, 2: 14 + 26 + 19.5, 3: 38 });
  assert.equal(textOf(must(m.tree(), "md-comments")), "2 comments");
  await openBlock(m, 3);
  await selectByMouse(m, 0, 5);
  act(m, "mdb-comment");
  writeNote(m, "three");
  saveNote(m);
  assert.equal(textOf(must(m.tree(), "md-comments")), "3 comments", "before the block is left");
  reset();
  const plain = await page("No comments {==here==}.\n", { 0: 24 });
  assert.equal(find(plain.tree(), "md-comments"), null);
});

test("the comment box closes on a press outside it, or when the block stops being edited, writing nothing", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  act(m, "mdb-comment");
  const stopped = m.cx.stopped, box = must(m.tree(), "md-note");
  fire(box, "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  fire(box, "on_mouse_up:left", press({ x: 0, y: 0 }), m.cx);
  assert.equal(m.cx.stopped - stopped, 2, "presses on it go no further");
  writeNote(m, "x");
  fire(box, "on_mouse_down_out", press({ x: 600, y: 300 }), m.cx);
  assert.deepEqual([noteBoxOf(m), m.view.text], [null, "Hello world.\n\nEnd\n"]);
  act(m, "mdb-comment");
  await m.key("cmd-e");
  await m.key("cmd-e");
  assert.deepEqual([noteBoxOf(m), m.view.note, m.view.text], [null, null, "Hello world.\n\nEnd\n"], "after Markdown and back");
});

// Comments in the margin: a pane this wide has room for the page column (780) and the card column beside it.
const WIDE_PANE = 1400;
const WIDE = marginLayout(WIDE_PANE);
const XW = WIDE.pageLeft + 32;
const widePage = (disk, sizes, viewH = 600) => page(disk, sizes, viewH, WIDE_PANE);
const cardsOf = (m, t = m.tree()) => all(t, n => /^md-card-[^-]+-(?:cell-)?\d+$|^md-card-new$/.test(n.id ?? ""));
const cardId = (m, i, n = 0) => `md-card-${keyAt(m, i)}-${n}`;
const cardAt = (m, i, n = 0, t = m.tree()) => find(t, cardId(m, i, n));
// A card's top in the scrolled page, where the column starts 28 px down.
const wantTop = (m, i, row = 0) => 28 + m.view.sums[i] + m.view.data.get(keyAt(m, i)).space + row * m.view.data.get(keyAt(m, i)).row;
const lookOfCard = (text, header = true, more = {}) => cardLook({ text, header, ...more });
// The time a test runs at: 22:00 on 16 November 2026.
const NOW = new Date(2026, 10, 16, 22, 0);
const atTime = async (now, body) => {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await body(); } finally { mock.timers.reset(); }
};

test("a file with comments in a wide pane makes room for them: the page column and a column of cards, centered together, and no count icons", async () => {
  const m = await widePage("A {==b==}{>>first<<} c.\n\nEnd\n", { 0: 24, 1: 38 });
  const t = m.tree(), p = must(t, "md-page"), card = cardAt(m, 0, 0, t);
  assert.deepEqual([p.style.w, p.style.ml, p.style.mx_auto, p.style.max_w], [780, 168, undefined, undefined], "the page column moves left");
  assert.ok(card, "a card for the comment");
  assert.deepEqual([card.style.left, card.style.w, card.style.top], [WIDE.cardLeft, CARDS.w, wantTop(m, 0)]);
  assert.ok(all(must(t, "md-scroller"), n => n === card).length, "drawn in the scrolled page");
  assert.equal(find(t, `md-notes-${keyAt(m, 0)}`), null, "no count icon");
  assert.equal(m.view.textWidth(), 780 - 64);
  audit(t);
});

test("at 900 px the page column narrows to make room; a narrower pane, or a file with no comments, keeps the centered page and the count icons", async () => {
  const doc = "A {==b==}{>>first<<} c.\n\nEnd\n";
  const at900 = await page(doc, { 0: 24, 1: 38 });
  const p = must(at900.tree(), "md-page");
  assert.deepEqual([p.style.w, p.style.ml, at900.view.textWidth()], [584, 16, 584 - 64]);
  assert.ok(cardAt(at900, 0));
  reset();
  const narrow = await page(doc, { 0: 24, 1: 38 }, 600, 800);
  const q = must(narrow.tree(), "md-page");
  assert.deepEqual([q.style.max_w, q.style.mx_auto, q.style.w], [780, true, undefined]);
  assert.deepEqual([cardsOf(narrow), Boolean(find(narrow.tree(), `md-notes-${keyAt(narrow, 0)}`))], [[], true]);
  reset();
  const plain = await widePage("No comments, {==a highlight==} only.\n", { 0: 24 });
  assert.deepEqual([must(plain.tree(), "md-page").style.mx_auto, cardsOf(plain)], [true, []]);
});

test("the margin comes when the file gains its first comment, goes when it loses its last, and follows the pane's width", async () => {
  const m = await widePage("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 6, 11);
  act(m, "mdb-comment");
  assert.ok(noteBoxOf(m), "no comment yet: the box floats as in a narrow pane");
  writeNote(m, "first");
  saveNote(m);
  assert.deepEqual([must(m.tree(), "md-page").style.ml, Boolean(cardAt(m, 0))], [168, true], "the first one makes room");
  viewportOf(m, 800, 600);
  assert.deepEqual([must(m.tree(), "md-page").style.mx_auto, cardsOf(m), m.view.textWidth()], [true, [], 716], "narrower: the count icon");
  viewportOf(m, WIDE_PANE, 600);
  assert.ok(cardAt(m, 0), "wider again");
  act(m, "mdb-undo");
  await flush();
  assert.deepEqual([m.view.text, must(m.tree(), "md-page").style.mx_auto, cardsOf(m)], ["Hello world.\n\nEnd\n", true, []], "the last one gone: no margin");
});

test("each card sits level with the row its marked text starts on, a point comment's with its point; cards that would overlap go down in document order", async () => {
  const doc = "Intro\n\nOne {==a==}{>>first<<} {==b==}{>>second<<}\nline {>>third<<}\n\nEnd {==c==}{>>far<<}\n";
  const m = await widePage(doc, { 0: 24, 1: 14 + 48, 2: 14 + 24 });
  const t = m.tree(), h = lookOfCard("first").h;
  assert.deepEqual(cardsOf(m, t).map(n => n.id), [cardId(m, 1, 0), cardId(m, 1, 1), cardId(m, 1, 2), cardId(m, 2, 0)]);
  const a = wantTop(m, 1), b = a + h + CARDS.gap, third = Math.max(wantTop(m, 1, 1), b + h + CARDS.gap), far = Math.max(wantTop(m, 2), third + h + CARDS.gap);
  assert.deepEqual(cardsOf(m, t).map(n => n.style.top), [a, b, third, far]);
  assert.ok(wantTop(m, 1, 1) < b + h, "the point's row is under the first two cards, so it went down");
  assert.deepEqual(cardsOf(m, t).map(n => n.style.h), [h, h, h, h], "each as tall as its look, so none overlaps the next");
});

test("a card shows its comment's time and text, never the stamp: the hour today, the day this year, the day and the year before it; 'Comment' without a stamp", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==b==}{>>2026-11-16 20:51 | today<<} c {>>2026-11-15 09:00 | yesterday<<} d {>>2025-11-15 20:51 | last year<<} e {>>plain<<}.\n";
    const m = await widePage(doc, { 0: 24 });
    const t = m.tree(), card = n => cardAt(m, 0, n, t), part = (n, name) => find(card(n), `${cardId(m, 0, n)}-${name}`);
    assert.deepEqual([0, 1, 2].map(n => textOf(part(n, "time")).trim()), ["8:51 PM", "Nov 15", "Nov 15, 2025"]);
    assert.deepEqual([0, 1, 2, 3].map(n => textOf(part(n, "text")).trim()), ["today", "yesterday", "last year", "plain"]);
    assert.equal(textOf(part(3, "time")).trim(), "Comment", "no stamp: the header says what it is");
    assert.deepEqual([card(0).style.h, card(3).style.h], [lookOfCard("today", true).h, lookOfCard("plain").h]);
    const time = part(0, "time");
    assert.deepEqual([time.style.text_color, time.style.text_size < 13], ["dim", true], "small and dim");
  });
});

test("a long comment is clipped to a few lines with an ellipsis", async () => {
  const long = "words to read ".repeat(30).trim();
  const m = await widePage(`A {==b==}{>>${long}<<} c.\n`, { 0: 24 });
  const card = cardAt(m, 0), text = textOf(must(card, `${cardId(m, 0)}-text`)).trim();
  assert.deepEqual([text, card.style.h, card.style.overflow_hidden], [lookOfCard(long).text, lookOfCard(long).h, true]);
  assert.ok(text.endsWith("…") && text.length < long.length);
});

test("cards move with the page as it scrolls, and only the ones near the viewport are drawn", async () => {
  const blocks = Array.from({ length: 60 }, (_, i) => `Para ${i} {==marked==}{>>note ${i}<<} here.`);
  const sizes = Object.fromEntries(blocks.map((_, i) => [i, lookOfCard("note 10").h + CARDS.gap]));
  const m = await widePage(`${blocks.join("\n\n")}\n`, sizes);
  let t = m.tree();
  assert.ok(cardAt(m, 0, 0, t) && !cardAt(m, 50, 0, t), "the first ones, not those far below");
  const top = cardAt(m, 0, 0, t).style.top;
  m.view.scrollTo(m.view.sums[50] - 100, m.cx);
  t = m.tree();
  assert.deepEqual([must(t, "md-scroller").style.top, cardAt(m, 0, 0, t)], [-m.view.offset, null], "scrolled away");
  assert.equal(cardAt(m, 50, 0, t).style.top, wantTop(m, 50), "in the scrolled page, where its text is");
  m.view.scrollTo(0, m.cx);
  assert.equal(cardAt(m, 0).style.top, top, "back where it was");
});

test("cards are placed once for what places them, not on every draw; a commented block's comments are read again only when it changes", async () => {
  const doc = "A {==b==}{>>first<<} c.\n\nPlain.\n\nEnd {==d==}{>>far<<}.\n";
  const m = await widePage(doc, { 0: 24, 1: 38, 2: 38 });
  m.tree();
  const list = m.view.cards.list, memo = m.view.cardMemo.get(keyAt(m, 0));
  m.tree();
  m.view.scrollTo(10, m.cx);
  m.tree();
  assert.equal(m.view.cards.list, list, "the same places over draws and a scroll");
  await heights(m, { 1: 60 });
  m.tree();
  assert.notEqual(m.view.cards.list, list, "a height changed: placed again");
  assert.equal(cardAt(m, 2).style.top, wantTop(m, 2));
  state.disk.set(FILE, doc.replace("Plain.", "Plain, changed."));
  await m.touch([FILE]);
  m.tree();
  assert.equal(m.view.cardMemo.get(keyAt(m, 0)), memo, "another block changed: its comments are not read again");
  state.disk.set(FILE, doc.replace("first", "second"));
  await m.touch([FILE]);
  assert.equal(cardText(m, 0), "second");
});

// The colours block i's field draws its tokens' pieces on, in order.
const tokenBgs = (m, i) => ownField(m, i).tokens().flatMap(x => all(inputOf(m, i).token({ token: x.token, range: x.range, selected: false, line_height: 24, available_width: 700 }, m.cx), n => n.style.bg !== undefined).map(n => n.style.bg));
const isRaised = card => card.style.border_color === deepHighlightColor(theme()) && card.style.shadow_lg === true;
const cardText = (m, i, n = 0) => textOf(must(cardAt(m, i, n), `${cardId(m, i, n)}-text`)).trim();
const cardInput = card => all(card, n => n.kind === "textarea")[0] ?? null;

test("a press on commented text selects all of it and makes its comment active: the keyboard stays in the field, the text a deeper ochre, its card raised with its whole text and Resolve", async () => {
  await atTime(NOW, async () => {
    const long = "a long comment to read ".repeat(12).trim();
    const doc = `Some {==marked words==}{>>2026-11-16 20:51 | ${long}<<} here.\n\nEnd\n`;
    const m = await widePage(doc, { 0: 24, 1: 38 });
    assert.ok(!isRaised(cardAt(m, 0)) && cardText(m, 0).endsWith("…"), "not active yet: clipped");
    assert.ok(tokenBgs(m, 0).every(bg => bg === highlightColor(theme())));
    await clickToken(m, 0, tokenShowing(m, 0, "marked "));
    const value = m.view.field.value(), start = value.indexOf("{=="), end = value.indexOf(" here");
    assert.deepEqual([m.view.activeKey, m.view.field.selection, m.view.focusedState, m.view.noteField.focused], [keyAt(m, 0), { start, end }, m.view.field, false]);
    assert.deepEqual([...new Set(tokenBgs(m, 0))], [deepHighlightColor(theme())], "the marked text deeper");
    const card = cardAt(m, 0);
    assert.ok(isRaised(card), "its card raised");
    assert.deepEqual([cardText(m, 0), card.style.h, card.style.overflow_hidden], [long, undefined, undefined], "its whole text");
    must(card, `${cardId(m, 0)}-resolve`);
    assert.deepEqual([barOf(m), popoverOf(m)], [null, null], "no bar and no other popover");
    audit(m.tree());
  });
});

test("a press on a card makes its comment active the same way, opening its block; Escape ends it, and so does a press elsewhere", async () => {
  const doc = "A {==b==}{>>first<<} c {>>second<<}.\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 38 });
  const stopped = m.cx.stopped;
  cardPress(m, cardId(m, 0, 1));
  await flush();
  const value = m.view.field.value(), point = value.indexOf("{>>second");
  assert.equal(m.cx.stopped - stopped, 1, "the press goes no further");
  assert.deepEqual([...editing(m), m.view.field.focused], [keyAt(m, 0), value, { start: point, end: point + "{>>second<<}".length }, true]);
  assert.deepEqual([isRaised(cardAt(m, 0, 0)), isRaised(cardAt(m, 0, 1))], [false, true]);
  assert.equal(ownField(m, 0).tokens().find(x => x.token.label === POINT).token.id, `Nd:${POINT.length}`, "a point comment's marker deeper too");
  escape(m);
  assert.deepEqual([isRaised(cardAt(m, 0, 1)), m.view.activeKey], [false, keyAt(m, 0)], "Escape: not active, the block still edited");
  assert.equal(ownField(m, 0).tokens().find(x => x.token.label === POINT).token.id, `N:${POINT.length}`);
  cardPress(m, cardId(m, 0, 0));
  await flush();
  assert.ok(isRaised(cardAt(m, 0, 0)));
  await openBlock(m, 1);
  assert.equal(isRaised(cardAt(m, 0, 0)), false, "a press elsewhere");
});

test("a press on a point comment's marker picks it; a press on a link inside commented text picks the link", async () => {
  const doc = "Say {>>here<<} and {==see [docs](https://e.com/d)==}{>>n<<} now.\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, POINT));
  const value = m.view.field.value(), point = value.indexOf("{>>here");
  assert.deepEqual(m.view.field.selection, { start: point, end: point + "{>>here<<}".length });
  assert.deepEqual([isRaised(cardAt(m, 0, 0)), isRaised(cardAt(m, 0, 1))], [true, false]);
  await clickToken(m, 0, ownField(m, 0).tokens().find(x => x.token.label.startsWith("docs")));
  assert.deepEqual([addressOf(m), isRaised(cardAt(m, 0, 1))], ["https://e.com/d", false], "the innermost: the link's popover");
});

test("a press on a card's text edits it there: its text without the stamp in a field, the caret at the end; Enter saves it as one undo step, keeping its time; Escape leaves it as it was", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==b==}{>>2026-11-15 08:05 | first<<} c.\n\nEnd\n";
    const m = await widePage(doc, { 0: 24, 1: 38 });
    cardPress(m, `${cardId(m, 0)}-text`);
    await flush();
    let card = cardAt(m, 0);
    assert.ok(isRaised(card) && !find(card, `${cardId(m, 0)}-text`), "edit mode: no text, a field");
    assert.deepEqual([cardInput(card)?.state, m.view.noteField.value(), m.view.noteField.selection, m.view.noteField.focused], [m.view.noteField, "first", { start: 5, end: 5 }, true]);
    assert.equal(must(card, `${cardId(m, 0)}-input`).style.key_context, NOTE);
    assert.equal(noteBoxOf(m), null, "no box over the text");
    assert.ok(tokenBgs(m, 0).includes(deepHighlightColor(theme())), "still the active one");
    fire(card, "on_size_change", { width: 260, height: 120 }, m.cx);
    assert.equal(m.view.cardList()[0].h, 120, "the card grows with its text");
    writeNote(m, "changed");
    act(m, "mdb-note-save");
    assert.equal(m.view.text, "A {==b==}{>>2026-11-15 08:05 | changed<<} c.\n\nEnd\n");
    card = cardAt(m, 0);
    assert.deepEqual([cardText(m, 0), textOf(must(card, `${cardId(m, 0)}-time`)).trim(), m.view.field.focused], ["changed", "Nov 15", true]);
    act(m, "mdb-undo");
    assert.equal(m.view.text, doc, "one undo step");
    cardPress(m, `${cardId(m, 0)}-text`);
    await flush();
    writeNote(m, "never mind");
    act(m, "mdb-note-cancel");
    assert.deepEqual([m.view.text, cardText(m, 0), cardInput(cardAt(m, 0)), m.view.field.focused], [doc, "first", null, true]);
  });
});

test("a press outside the card being edited or written closes it, writing nothing; one on another card picks that one", async () => {
  const doc = "A {==b==}{>>first<<} c {>>second<<}.\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 38 });
  cardPress(m, `${cardId(m, 0, 0)}-text`);
  await flush();
  writeNote(m, "changed");
  const card = cardAt(m, 0, 0);
  assert.equal(typeof card.handlers.on_mouse_down_out, "function");
  fire(card, "on_mouse_down_out", press({ x: 10, y: 300 }), m.cx);
  assert.deepEqual([m.view.text, cardInput(cardAt(m, 0, 0)), m.view.note], [doc, null, null]);
  cardPress(m, `${cardId(m, 0, 0)}-text`);
  await flush();
  fire(cardAt(m, 0, 0), "on_mouse_down_out", press({ x: 10, y: 300 }), m.cx);
  cardPress(m, cardId(m, 0, 1));
  await flush();
  assert.deepEqual([isRaised(cardAt(m, 0, 0)), isRaised(cardAt(m, 0, 1)), m.view.text], [false, true, doc]);
});

test("an edited comment emptied and saved is resolved, as one undo step", async () => {
  const doc = "A {==b==}{>>2026-11-15 08:05 | first<<} c.\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 38 });
  cardPress(m, `${cardId(m, 0)}-text`);
  await flush();
  writeNote(m, "  ");
  saveNote(m);
  assert.deepEqual([m.view.text, cardsOf(m), m.view.field.selection], ["A b c.\n\nEnd\n", [], { start: 2, end: 3 }], "its text stays, selected");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
});

test("Resolve on the active card takes the comment off, its text selected, as one undo step whose undo brings it back with its time", async () => {
  const doc = "A {==b==}{>>2026-11-15 08:05 | first<<} c {>>2026-11-15 09:00 | second<<}.\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 38 });
  cardPress(m, cardId(m, 0, 0));
  await flush();
  const stopped = m.cx.stopped;
  fire(must(cardAt(m, 0, 0), `${cardId(m, 0, 0)}-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  assert.equal(m.cx.stopped - stopped, 1);
  assert.deepEqual([m.view.text, m.view.field.selection], ["A b c {>>2026-11-15 09:00 | second<<}.\n\nEnd\n", { start: 2, end: 3 }]);
  assert.deepEqual(cardsOf(m).map(n => n.id), [cardId(m, 0, 0)], "the other's card is left");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
});

test("Cmd+Alt+M in the margin: the selection keeps a provisional highlight and a new card opens level with it, holding the keyboard; Enter writes the comment with the time it was written", async () => {
  await atTime(NOW, async () => {
    const m = await widePage("A {==b==}{>>first<<} c.\n\nHello world.\n", { 0: 60, 1: 38 });
    await openBlock(m, 1);
    await selectByMouse(m, 6, 11);
    act(m, "mdb-comment");
    const card = must(m.tree(), "md-card-new");
    assert.deepEqual([card.style.top, card.style.left, isRaised(card), noteBoxOf(m)], [wantTop(m, 1), WIDE.cardLeft, true, null]);
    assert.deepEqual([cardInput(card)?.state, m.view.noteField.value(), m.view.noteField.focused, m.view.noteField.options.placeholder], [m.view.noteField, "", true, "Add a comment…"]);
    assert.deepEqual([editing(m)[2], [...new Set(tokenBgs(m, 1))]], [{ start: 6, end: 11 }, [highlightColor(theme())]], "the selection kept, drawn highlighted");
    writeNote(m, "why");
    saveNote(m);
    assert.equal(m.view.text, "A {==b==}{>>first<<} c.\n\nHello {==world==}{>>2026-11-16 22:00 | why<<}.\n");
    assert.deepEqual([find(m.tree(), "md-card-new"), cardText(m, 1), textOf(must(cardAt(m, 1), `${cardId(m, 1)}-time`)).trim()], [null, "why", "10:00 PM"]);
    act(m, "mdb-undo");
    assert.equal(m.view.text, "A {==b==}{>>first<<} c.\n\nHello world.\n");
  });
});

test("Escape or an empty Enter drops the new card, and the field gets the keyboard back with its selection", async () => {
  const m = await widePage("A {==b==}{>>first<<} c.\n\nHello world.\n", { 0: 24, 1: 38 });
  await openBlock(m, 1);
  for (const close of [() => act(m, "mdb-note-cancel"), () => { writeNote(m, " "); act(m, "mdb-note-save"); }]) {
    await selectByMouse(m, 6, 11);
    act(m, "mdb-comment");
    assert.ok(find(m.tree(), "md-card-new"));
    m.view.field.focused = false;
    close();
    assert.deepEqual([find(m.tree(), "md-card-new"), editing(m)[2], m.view.field.focused, m.view.history.canUndo], [null, { start: 6, end: 11 }, true, false]);
    assert.deepEqual([...new Set(tokenBgs(m, 1))], [], "no highlight left");
  }
});

test("without room for a margin the comment box floats over the selection and writes the time too", async () => {
  await atTime(NOW, async () => {
    const m = await page("A {==b==}{>>first<<} c.\n\nHello world.\n", { 0: 24, 1: 38 }, 600, 800);
    await openBlock(m, 1);
    await selectByMouse(m, 6, 11);
    act(m, "mdb-comment");
    assert.deepEqual([Boolean(noteBoxOf(m)), find(m.tree(), "md-card-new"), all(noteBoxOf(m), n => n.kind === "textarea")[0].state], [true, null, m.view.noteField]);
    writeNote(m, "why");
    saveNote(m);
    assert.equal(m.view.text, "A {==b==}{>>first<<} c.\n\nHello {==world==}{>>2026-11-16 22:00 | why<<}.\n");
  });
});

test("a card always has its header: the time, or 'Comment' for a note with no time; the active card has Edit and Resolve and an ochre border", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==b==}{>>first<<} c {==d==}{>>2026-11-16 20:51 | second<<}.\n\nEnd\n";
    const m = await widePage(doc, { 0: 24, 1: 38 });
    const header = n => textOf(must(must(cardAt(m, 0, n), `${cardId(m, 0, n)}-head`), `${cardId(m, 0, n)}-time`)).trim();
    assert.deepEqual([header(0), header(1)], ["Comment", "8:51 PM"]);
    assert.equal(find(cardAt(m, 0, 0), `${cardId(m, 0, 0)}-edit`), null, "no buttons until the card is active");
    cardPress(m, cardId(m, 0, 0));
    await flush();
    const card = cardAt(m, 0, 0), edit = must(card, `${cardId(m, 0, 0)}-edit`);
    assert.ok(find(card, `${cardId(m, 0, 0)}-resolve`), "Resolve beside it");
    assert.equal(card.style.border_color, deepHighlightColor(theme()), "the active card's border is its highlight's ochre");
    fire(edit, "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
    await flush();
    assert.deepEqual([Boolean(cardInput(cardAt(m, 0, 0))), m.view.noteField.value()], [true, "first"], "Edit edits the comment in its card");
    audit(m.tree());
  });
});

test("in a narrow pane a press on commented text shows its card under the text, without the stamp; a press on its text edits it in the comment box", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==marked==}{>>2026-11-16 20:51 | first<<} c.\n\nEnd\n";
    const m = await page(doc, { 0: 24, 1: 38 }, 600, 800);
    await clickToken(m, 0, tokenShowing(m, 0, "marked"));
    const float = must(m.tree(), "md-card-float");
    assert.deepEqual([textOf(must(float, "md-card-float-time")).trim(), textOf(must(float, "md-card-float-text")).trim(), Boolean(find(float, "md-card-float-resolve"))], ["8:51 PM", "first", true]);
    assert.ok(float.style.top > topOf(m, 0), "under the text");
    cardPress(m, "md-card-float-text");
    await flush();
    assert.deepEqual([Boolean(noteBoxOf(m)), m.view.noteField.value(), find(m.tree(), "md-card-float")], [true, "first", null]);
    writeNote(m, "second");
    saveNote(m);
    assert.equal(m.view.text, "A {==marked==}{>>2026-11-16 20:51 | second<<} c.\n\nEnd\n");
  });
});

// The edited block keeps its rendered look: its formatted words are inline tokens of the field, drawn by the page.
const fieldEl = m => all(must(m.tree(), `md-field-${m.view.activeKey}`), n => n.kind === "textarea")[0];
const tokenTexts = m => m.view.field.tokens().map(t => t.token.text);
const valueSets = m => m.view.field.log.filter(([c]) => c === "set_value").length;

test("opening a formatted paragraph, heading, item or quote sets its tokens, drawn by the page", async () => {
  const m = await page("# A **big** title\n\nSome *words* here\n\n- an `item` x\n\n> a [link](u) quote\n", { 0: 35, 1: 24, 2: 24, 3: 24 });
  const expected = [["A **big** title", "**big**"], ["Some *words* here", "*words*"], ["an `item` x", "`item`"], ["a [link](u) quote", "[link](u)"]];
  for (const [i, [value, token]] of expected.entries()) {
    await openBlock(m, i, 0);
    assert.equal(m.view.field.value(), value, "the field keeps the markdown");
    assert.deepEqual(tokenTexts(m), [token], `block ${i}`);
    assert.equal(typeof fieldEl(m).token, "function", "the page draws them");
    assert.equal(typeof fieldEl(m).handlers.on_token_click, "function");
  }
});

test("typing plain text next to plain text sets no tokens: the field moves them with the text", async () => {
  const m = await page("Plain words **bold** end\n", { 0: 24 });
  await openBlock(m, 0, 2);
  const sets = valueSets(m);
  m.view.field.type("x", m.cx);
  m.view.field.type("y", m.cx);
  assert.equal(m.view.text, "Plxyain words **bold** end\n");
  assert.equal(valueSets(m), sets, "no set_value while typing in plain words");
  assert.deepEqual(m.view.field.tokens().map(t => t.range), [{ start: 14, end: 22 }]);
});

test("a caret readout into a formatted word splits it into letters, and one out of it joins it again", async () => {
  const m = await page("Some **bold** text\n", { 0: 24 });
  await openBlock(m, 0, 0);
  assert.deepEqual(tokenTexts(m), ["**bold**"]);
  await caretTo(m, 9);
  assert.deepEqual(m.view.field.selection, { start: 13, end: 13 }, "an arrow steps over the whole word");
  assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"], "touching it at its edge splits it");
  await caretTo(m, 9);
  assert.deepEqual([m.view.field.selection, m.view.known.start], [{ start: 9, end: 9 }, 9], "now the caret stops between o and l");
  await caretTo(m, 16);
  assert.deepEqual(tokenTexts(m), ["**bold**"]);
  m.view.field.select(5, 16);
  keyUp(m, "right", { shift: true });
  await flush();
  assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"], "a selection's end splits the word it touches");
});

test("a word split at the caret has its prefixes measured out of sight, then each letter draws the whole word at those widths", async () => {
  const m = await page("Some **bold** text\n", { 0: 24 });
  await openBlock(m, 0, 0);
  await caretTo(m, 9);
  await caretTo(m, 9);
  assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"]);
  assert.ok(m.view.field.tokens().every(t => clipOf(t.token.id) === null), "letters drawn alone until the widths are known");
  const strip = () => all(m.tree(), n => /^md-prefix-\d+$/.test(n.id ?? ""));
  assert.deepEqual(strip().map(n => textOf(n).replaceAll(" ", "")), ["b", "bo", "bol", "bold"]);
  for (const [i, n] of strip().entries()) fire(n, "on_size_change", { width: [9, 18, 23, 32][i], height: 20 }, m.cx);
  await flush();
  assert.deepEqual(m.view.field.tokens().map(t => [t.token.text, t.token.label, clipOf(t.token.id)?.x, clipOf(t.token.id)?.width]),
    [["**b", "b", 0, 9], ["o", "o", 9, 9], ["l", "l", 18, 5], ["d**", "d", 23, 9]]);
  assert.deepEqual(m.view.field.selection, { start: 9, end: 9 }, "the caret stays between o and l");
  assert.deepEqual(strip(), [], "the strip goes once all are measured");
  await caretTo(m, 16);
  await caretTo(m, 7);
  assert.equal(clipOf(m.view.field.tokens()[0].token.id)?.width, 9, "a word measured once is drawn at its widths at once");
});

// How long a token set may still report a change of the same text, before such a change is a forward Delete again.
const ECHO_MS = 100;

test("token sets report no change: after many of them a forward Delete at the end joins the next block at the first press", async () => {
  const value = "A **bo** *cd* `ef` **gh**";
  const m = await page(`${value}\n\nNext\n`, { 0: 24, 1: 24 });
  await openBlock(m, 0, 0);
  const sets = valueSets(m);
  for (const at of [8, 12, 15, 25, 0, 25]) await caretTo(m, at);
  assert.ok(valueSets(m) - sets >= 5, "the readouts split and joined words");
  await fire_timers(m.cx, { ms: ECHO_MS });
  forwardDeleteAtEnd(m);
  await flush();
  assert.equal(m.view.text, `${value}Next\n`);
});

test("a token set is let go after a short while: then a change of the same text at the end is a forward Delete", async () => {
  const m = await page("Ends **bold**\n\nNext\n", { 0: 24, 1: 24 });
  await openBlock(m, 0, 13);
  assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"]);
  assert.ok(m.cx.timers.some(t => t.after && t.ms === ECHO_MS && !t.ran), "each set is expected for a while");
  await fire_timers(m.cx, { ms: ECHO_MS });
  forwardDeleteAtEnd(m);
  await flush();
  assert.equal(m.view.text, "Ends **bold**Next\n");
});

test("a token set whose change does come (were Herdr to report one) is no forward Delete; a real one after it is", async () => {
  const m = await page("Ends **bold**\n\nNext\n", { 0: 24, 1: 24 });
  liveFields(true, m.cx);
  echoTokenSets(true);
  try {
    await openBlock(m, 0, 13);
    await flush();
    assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"]);
    assert.equal(m.view.text, "Ends **bold**\n\nNext\n", "the token sets' changes merged nothing");
    forwardDeleteAtEnd(m);
    await flush();
    assert.equal(m.view.text, "Ends **bold**Next\n", "a real Delete at the end merges");
    await fire_timers(m.cx, { ms: ECHO_MS });
    assert.equal(m.view.text, "Ends **bold**Next\n", "the timers of sets already answered change nothing");
  } finally {
    echoTokenSets(false);
    liveFields(false);
  }
});

test("a format key leaves the formatted word's tokens with its letters split at the selection; undo and redo follow", async () => {
  const m = await page("Make this bold\n\nOther\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await selectByMouse(m, 5, 9);
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Make **this** bold\n\nOther\n");
  assert.deepEqual(tokenTexts(m), ["**t", "h", "i", "s**"]);
  assert.deepEqual([m.view.field.selection, m.view.known.start, m.view.known.end], [{ start: 5, end: 13 }, 5, 13], "the selection holds the word with its marks");
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Make this bold\n\nOther\n", "taken off again");
  assert.deepEqual(tokenTexts(m), []);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Make **this** bold\n\nOther\n");
  assert.deepEqual(tokenTexts(m), ["**t", "h", "i", "s**"]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, tokenTexts(m)], ["Make this bold\n\nOther\n", []]);
});

test("a comment saved on a selection becomes tokens with its marks and note hidden", async () => {
  await atTime(NOW, async () => {
    const m = await page("Note this word\n\nOther\n", { 0: 24, 1: 24 });
    await openBlock(m, 0);
    await selectByMouse(m, 5, 9);
    act(m, "mdb-comment");
    writeNote(m, "why");
    saveNote(m);
    assert.equal(m.view.text, "Note {==this==}{>>2026-11-16 22:00 | why<<} word\n\nOther\n");
    assert.deepEqual(tokenTexts(m), ["{==t", "h", "i", "s==}{>>2026-11-16 22:00 | why<<}"]);
  });
});

test("a change from disk keeps the edited block's tokens, or sets new ones when it changed the block", async () => {
  const m = await page("Keep *this* here\n\nOther\n", { 0: 24, 1: 24 });
  await openBlock(m, 0, 0);
  state.disk.set(FILE, "Keep *this* here\n\nOther **x**\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.activeKey, tokenTexts(m)], [keyAt(m, 0), ["*this*"]]);
  state.disk.set(FILE, "Keep **this** here\n\nOther **x**\n");
  await m.touch([FILE]);
  assert.deepEqual([m.view.activeKey, m.view.field.value(), tokenTexts(m)], [keyAt(m, 0), "Keep **this** here", ["**this**"]]);
});

test("a click on a token puts the caret at the letter under the press, from the press's x across the token", async () => {
  const m = await page("Some **bold** text\n", { 0: 24 });
  await openBlock(m, 0, 0);
  const wrap = must(m.tree(), `md-field-${keyAt(m, 0)}`), [word] = m.view.field.tokens();
  const clickToken = async (t, x) => {
    fire(wrap, "on_mouse_down:left", press({ x, y: 10 }), m.cx);
    fire(fieldEl(m), "on_token_click", { ...t, bounds: { x: 100, y: 0, width: 100, height: 24 }, modifiers: NO_MODS }, m.cx);
    await flush();
  };
  await clickToken(word, 150);
  assert.deepEqual([m.view.field.selection, m.view.known.start], [{ start: 9, end: 9 }, 9], "the middle of the word: between o and l");
  assert.deepEqual(tokenTexts(m), ["**b", "o", "l", "d**"]);
  await clickToken(m.view.field.tokens()[3], 195);
  assert.deepEqual(m.view.field.selection, { start: 13, end: 13 }, "the right of the last letter: after its marks");
  await clickToken(m.view.field.tokens()[0], 101);
  assert.deepEqual(m.view.field.selection, { start: 5, end: 5 }, "the left of the first letter: before its marks");
});

test("a token set the field refuses falls back to whole words, then to none, and the field keeps working", async () => {
  const m = await page("Some **bold** text\n", { 0: 24 });
  const field = ownField(m, 0), setValue = field.set_value.bind(field);
  let most = 1;
  field.set_value = next => {
    if (typeof next !== "string" && next.tokens.length > most) throw new Error("token range splits a Unicode grapheme");
    setValue(next);
  };
  await openBlock(m, 0, 13);
  assert.deepEqual(tokenTexts(m), ["**bold**"], "no letters at the caret, the word whole");
  assert.deepEqual([m.view.locked, field.value(), field.selection], [null, "Some **bold** text", { start: 13, end: 13 }]);
  most = -1;
  field.type("!", m.cx);
  assert.deepEqual([m.view.locked, m.view.text], [null, "Some **bold**! text\n"]);
  assert.deepEqual([field.value(), field.selection], ["Some **bold**! text", { start: 14, end: 14 }], "the value and the caret stay");
  field.type("?", m.cx);
  assert.equal(m.view.text, "Some **bold**!? text\n", "typing goes on");
});

test("raw blocks and the Markdown view get no tokens", async () => {
  const m = await page("```\n**x** `y`\n```\n\nText **b**\n", { 0: 70, 1: 24 });
  await openBlock(m, 0);
  assert.deepEqual(m.view.field.tokens(), []);
  assert.equal(fieldEl(m).token, undefined, "a raw block's field draws no tokens");
  await openBlock(m, 1, 0);
  assert.deepEqual(tokenTexts(m), ["**b**"]);
  await m.key("cmd-e");
  assert.equal(m.view.mode, "markdown");
  assert.deepEqual(m.view.source.tokens(), []);
  assert.equal(all(m.tree(), n => typeof n.token === "function").length, 0);
});

test("the estimates on the edited field count the characters that show: rows, the caret's row, the bar's column, a crossing's column", async () => {
  const url = `https://example.com/${"a".repeat(120)}`;
  const m = await page(`See [docs](${url}) now\n\n[x](${url}) tail words here\n`, { 0: 24, 1: 48 });
  await openBlock(m, 0, 0);
  assert.equal(m.view.rows, "one", "the address is not drawn: the line fits one row");
  const value = m.view.seen;
  await selectByMouse(m, value.length - 3, value.length);
  assert.ok(Math.abs(m.view.placeBar().left - (X + 9 * STYLES.p.size * 0.47)) < 1e-6, "the bar over 'now', the tenth character drawn");
  await openBlock(m, 1, 0);
  const tail = m.view.seen.indexOf("tail");
  assert.equal(m.view.caretTop(1, tail), m.view.caretTop(1, 0), "'tail' is on the first of the two rows");
  const c = await page("**Bold** start here\n\nPlain line two\n", { 0: 24, 1: 24 });
  await openBlock(c, 1, 6);
  act(c, "mdb-up");
  assert.deepEqual(editing(c), [keyAt(c, 0), "**Bold** start here", { start: 10, end: 10 }], "column 6 as drawn: the t of start");
});

// One drawer: every text block near the page is drawn by a field of its own, edited or not, so a press lands natively.
const ownField = (m, i) => m.view.blockField(keyAt(m, i));
const inputOf = (m, i, t = m.tree()) => all(blockAt(m, i, t), n => n.kind === "textarea")[0] ?? null;
const valueSetsOf = state => state.log.filter(([c]) => c === "set_value").length;
const texts = state => state.tokens().map(t => t.token.text);
// A press in block i's field: the wrapper hears it, the field puts its selection at [at, end) and takes the keyboard,
// then the mouse-up and the readout 30 ms after it.
async function pressIn(m, i, at, end = at) {
  const key = keyAt(m, i), state = m.view.blockField(key), p = { x: X + 30, y: topOf(m, i) + m.view.data.get(key).space + 5 };
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_down:left", press(p), m.cx);
  state.select(at, end);
  state.handlers.focus({}, m.cx);
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_up:left", press(p), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  return state;
}

test("every text block near the page is drawn by a field of its own, holding its value and its words as tokens; code, pictures and files that can't be edited keep their drawing", async () => {
  const doc = "# A **big** title\n\nSome *words* here\n\n```\ncode\n```\n\n![p](p.png)\n\n- an `item` x\n\n> a quote\n";
  const m = await page(doc, { 0: 35, 1: 38, 2: 70, 3: 60, 4: 38, 5: 38 });
  const t = m.tree();
  for (const [i, value, tokens] of [[0, "A **big** title", ["**big**"]], [1, "Some *words* here", ["*words*"]], [4, "an `item` x", ["`item`"]], [5, "a quote", []]]) {
    const state = ownField(m, i), input = inputOf(m, i, t);
    assert.ok(state && input?.state === state, `block ${i} is drawn by its own field`);
    assert.deepEqual([state.value(), texts(state)], [value, tokens]);
    assert.equal(typeof input.token, "function", "its tokens are drawn");
    assert.equal(must(t, `md-field-${keyAt(m, i)}`).style.key_context, undefined, "no block keys: it is not being edited");
  }
  assert.equal(m.view.activeKey, null);
  for (const i of [2, 3]) assert.deepEqual([ownField(m, i), inputOf(m, i, t)], [null, null], `block ${i} has none`);
  assert.deepEqual([0, 1, 4, 5].map(i => viewAt(m, i, t)), [undefined, undefined, undefined, undefined], "no TextView draws a text block");
  audit(t);
  reset();
  const readOnly = await mountReadOnly({ disk: doc });
  viewportOf(readOnly);
  assert.deepEqual([readOnly.view.blockFields.size, viewAt(readOnly, 0).markdown], [0, "A **big** title"], "a file that can't be edited: drawn as text");
});

test("blocks get their fields as they come within a screen of the page, and a block that leaves the window lets its field go", async () => {
  const doc = Array.from({ length: 450 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n";
  const m = await mount({ disk: doc });
  viewportOf(m, 900, 600);
  await flush();
  const has = i => m.view.blockField(keyAt(m, i)) !== null;
  assert.ok(has(0) && has(20) && !has(100) && !has(200), "the page and a screen below it, made before the viewport was sized");
  const first = ownField(m, 0);
  m.view.scrollTo(m.view.sums[200], m.cx);
  await flush();
  assert.ok(has(200) && has(190) && has(220) && !has(0) && !has(300));
  assert.equal(first.released, true, "block 0 left the window: its field was let go");
  assert.ok(m.view.blockFields.size < 120, `${m.view.blockFields.size} fields`);
});

test("a press in a block's field makes it the edited block with no set_value: the caret is where the press put it, and nothing about its drawing changes", async () => {
  const m = await page("First line\n\nA **bold** move here\n", { 0: 24, 1: 38 });
  calibrate(m);
  await openBlock(m, 0);
  const key = keyAt(m, 1), state = ownField(m, 1), from = state.log.length;
  const look = el => [el.kind, el.state, el.id, el.style.font_family, el.style.text_size, el.style.font_weight, el.style.line_height, el.style.text_color, typeof el.token];
  const was = look(inputOf(m, 1)), tokens = texts(state), pad = must(m.tree(), `md-field-${key}`).style.pb;
  await pressIn(m, 1, 12);
  assert.deepEqual([m.view.activeKey, m.view.field], [key, state], "its own field is the edited one");
  assert.deepEqual(state.log.slice(from).filter(([c]) => c === "set_value"), [], "no set_value: its value was there");
  assert.deepEqual([state.selection, m.view.known], [{ start: 12, end: 12 }, { start: 12, end: 12, valid: true }], "the caret the press placed, read out after the mouse-up");
  assert.deepEqual(look(inputOf(m, 1)), was, "the same field, font, size, weight, line height, colour and token drawing");
  assert.equal(must(m.tree(), `md-field-${key}`).style.pb, pad);
  assert.deepEqual(texts(state), tokens, "the same tokens: the caret is in a plain word");
  assert.equal(must(m.tree(), `md-field-${key}`).style.key_context, `${TEXT} rows=one`, "it has the block keys now");
  state.type("x", m.cx);
  assert.equal(m.view.text, "First line\n\nA **bold** mxove here\n");
  await pressIn(m, 0, 2);
  assert.deepEqual([m.view.activeKey, texts(state)], [keyAt(m, 0), ["**bold**"]], "the block left keeps its field");
  await pressIn(m, 1, 6);
  assert.deepEqual(texts(state), ["**b", "o", "l", "d**"], "a press on a formatted word: only its letters split");
});

test("a press on a formatted word of a block not being edited opens it with the caret at the letter under the press", async () => {
  const m = await page("Some **bold** text\n\nOther\n", { 0: 24, 1: 38 });
  const key = keyAt(m, 0), state = ownField(m, 0), [word] = state.tokens();
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_down:left", press({ x: 150, y: 10 }), m.cx);
  fire(inputOf(m, 0), "on_token_click", { ...word, bounds: { x: 100, y: 0, width: 100, height: 24 }, modifiers: NO_MODS }, m.cx);
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_up:left", press({ x: 150, y: 10 }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.equal(m.view.activeKey, key);
  assert.deepEqual([state.selection, m.view.known.start], [{ start: 9, end: 9 }, 9], "between o and l");
  assert.deepEqual(texts(state), ["**b", "o", "l", "d**"]);
});

test("a drag inside a block selects in its field and shows the bar; one that reaches another block selects blocks, and no field shows a selection; a block left keeps none", async () => {
  const m = await page("Hello world here\n\nOther words\n", { 0: 24, 1: 38 });
  const state = ownField(m, 0), key = keyAt(m, 0);
  await pressIn(m, 0, 6, 11);
  assert.deepEqual([m.view.activeKey, m.view.known], [key, { start: 6, end: 11, valid: true }]);
  assert.ok(barOf(m), "the bar over the selection");
  const on = i => ({ x: X + 30, y: topOf(m, i) + m.view.data.get(keyAt(m, i)).space + 5 });
  fire(must(m.tree(), `md-field-${key}`), "on_mouse_down:left", press(on(0)), m.cx);
  state.select(2, 9);
  hover(m, on(1));
  assert.deepEqual([m.view.activeKey, [...m.view.selKeys]], [null, [key, keyAt(m, 1)]], "blocks selected");
  assert.equal(state.selection.start, state.selection.end, "the field the drag began in shows no selection");
  state.select(2, 12);
  hover(m, { ...on(1), x: on(1).x + 10 });
  assert.equal(state.selection.start, state.selection.end, "nor while the drag goes on");
  fire(must(m.tree(), "md-viewport"), "on_mouse_up:left", press(on(1), { click_count: 0 }), m.cx);
  await flush();
  assert.equal(m.view.activeKey, null, "the mouse-up opens nothing");
  const other = await pressIn(m, 1, 0, 5);
  assert.deepEqual([m.view.activeKey, m.view.sel], [keyAt(m, 1), null]);
  escape(m);
  escape(m);
  assert.deepEqual([m.view.activeKey, other.selection.start === other.selection.end], [null, true], "a field that lost the keyboard shows no selection");
});

// The length of what the field draws for its value before offset `at`, the tokens before it by their labels.
function drawnBefore(state, at) {
  let n = 0, from = 0;
  for (const t of state.tokens()) {
    if (t.range.start >= at) break;
    n += t.range.start - from + t.token.label.length;
    from = t.range.end;
  }
  return n + Math.max(0, at - from);
}
// A click on token `t` of block i's field, `share` of the way across it: the wrapper's mouse-down, the field taking the
// keyboard, Herdr selecting the token and reporting the click with its bounds in the window, the mouse-up, and the
// readout 30 ms after it. The token is where `at` ({ x, row } in the field) says, else on the first row where the
// calibrated advance puts it; window pixels are the page's scaled by Herdr's zoom `zoom`.
async function clickToken(m, i, t, { modifiers = NO_MODS, share = 0.5, at = null, advance = STYLES.p.size * 0.47, zoom = 1 } = {}) {
  const key = keyAt(m, i), state = m.view.blockField(key), wrap = () => must(m.tree(), `md-field-${key}`), row = m.view.data.get(key).row;
  const place = at ?? { x: drawnBefore(state, t.range.start) * advance, row: 0 }, o = fieldOrigin(m, i), width = t.token.label.length * advance;
  const bounds = { x: (o.x + place.x) * zoom, y: (o.y + place.row * row) * zoom, width: width * zoom, height: row * zoom };
  const local = { x: place.x + share * width, y: (place.row + 0.5) * row };
  fire(wrap(), "on_mouse_down:left", fieldPress(m, key, local, { modifiers }, zoom), m.cx);
  if (key !== m.view.activeKey) state.handlers.focus({}, m.cx);
  state.select(t.range.start, t.range.end);
  fire(inputOf(m, i), "on_token_click", { ...t, bounds, modifiers }, m.cx);
  fire(wrap(), "on_mouse_up:left", fieldPress(m, key, local, { modifiers }, zoom), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
}
const tokenShowing = (m, i, text) => ownField(m, i).tokens().find(t => t.token.label === text);
const tokenAt = (m, i, at) => ownField(m, i).tokens().find(t => t.range.start <= at && at < t.range.end);
// What a field draws: its value with each token's source replaced by what the token shows.
function drawnText(state) {
  let out = "", at = 0;
  for (const t of state.tokens()) {
    out += state.value().slice(at, t.range.start) + t.token.label;
    at = t.range.end;
  }
  return out + state.value().slice(at);
}
const LINK_DOC = "See [the docs](https://e.com/d) now\n\nOther\n";
const popoverOf = m => find(m.tree(), "md-link");
const linkBoxOf = m => find(m.tree(), "md-link-box");
const linkPress = (m, name) => fire(must(m.tree(), `md-link-${name}`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
const addressOf = m => textOf(must(m.tree(), "md-link-address")).trim();
const typeAddress = (m, text) => { m.view.linkField.set_value(text); m.view.linkField.submit(m.cx); };
// Never a bracket, a "](" or the address in what the field draws.
const assertNoSource = (m, address, why) => assert.doesNotMatch(drawnText(m.view.blockField(m.view.activeKey) ?? m.view.field), new RegExp(`[[\\]]|${address.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`), why);

test("Cmd+press on a link opens it, in a block being edited or not, and opens no block; a plain press selects the link", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  const key = keyAt(m, 0), state = ownField(m, 0), CMD = { ...NO_MODS, platform: true };
  await clickToken(m, 0, state.tokens()[1], { modifiers: CMD });
  assert.deepEqual([m.cx.opened, m.view.activeKey], [["https://e.com/d"], null], "opened, and the block is not edited");
  await clickToken(m, 0, state.tokens()[1]);
  assert.deepEqual([m.cx.opened.length, m.view.activeKey, m.view.known], [1, key, { start: 4, end: 31, valid: true }], "a plain press selects the whole link");
  await clickToken(m, 0, state.tokens().find(t => t.token.text.startsWith("[t")), { modifiers: CMD });
  assert.deepEqual([m.cx.opened.length, m.view.activeKey], [2, key], "Cmd+press in the edited block opens it too");
  assert.equal(m.view.known.start, m.view.known.end, "and leaves a caret");
});

test("a press on a link selects its whole text and shows its popover under it: the address, then Open, Copy, Edit and Remove; no format bar", async () => {
  const advance = STYLES.p.size * 0.47;
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  assert.deepEqual([m.view.activeKey, m.view.field.selection], [keyAt(m, 0), { start: 4, end: 31 }]);
  const t = m.tree(), pop = must(t, "md-link"), address = must(pop, "md-link-address");
  assert.equal(barOf(m), null, "the popover, not the bar");
  assert.deepEqual([textOf(address).trim(), address.style.tooltip], ["https://e.com/d", "https://e.com/d"]);
  assert.ok(["open", "copy", "edit", "remove"].every(b => find(pop, `md-link-${b}`)), "Open, Copy, Edit and Remove");
  assert.deepEqual([pop.style.top, pop.style.left], [topOf(m, 0) + 24 + BAR.gap, X + 4 * advance], "under the link's row, at its start");
  assert.deepEqual(must(t, "md-viewport").kids.map(k => k.id), ["md-scroller", "md-link", "md-cal", "md-prefixes"], "over the page; the split words' prefixes out of sight");
  audit(t);
  assertNoSource(m, "https://e.com/d", "the link selected");
  assert.equal(drawnText(m.view.field), "See the docs now");
});

test("a long address shows its start and its end, the middle left out; the popover is never wider than the pane", async () => {
  const url = `https://example.com/${"a".repeat(80)}/end`;
  const m = await page(`Go [there](${url}) now\n\nOther\n`, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "there"));
  const shown = addressOf(m);
  assert.ok(shown.startsWith("https://example.com/") && shown.endsWith("/end") && shown.includes("…") && shown.length < url.length, shown);
  assert.equal(must(m.tree(), "md-link-address").style.tooltip, url, "the full address as its tooltip");
  viewportOf(m, 260, 600);
  const pop = popoverOf(m).style;
  assert.ok(pop.left >= BAR.margin && pop.left + pop.w <= 260 - BAR.margin, `${pop.left} + ${pop.w}`);
});

test("a second press on the selected link puts the caret where it lands; the popover stays while the caret is in the link and goes once it leaves", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  await clickToken(m, 0, tokenShowing(m, 0, "o"), { share: 1 });
  assert.deepEqual(m.view.field.selection, { start: 11, end: 11 }, "after the o");
  assert.ok(popoverOf(m), "still there");
  assert.equal(barOf(m), null);
  assertNoSource(m, "https://e.com/d", "the caret in the link");
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "See [the doxcs](https://e.com/d) now\n\nOther\n", "its text is edited");
  assert.ok(popoverOf(m), "the caret is still in the link");
  await caretTo(m, 1);
  assert.equal(popoverOf(m), null, "the caret left the link");
  await caretTo(m, 9);
  assert.equal(popoverOf(m), null, "and coming back does not bring it back");
  await clickToken(m, 0, tokenAt(m, 0, 5));
  assert.deepEqual([m.view.field.selection, Boolean(popoverOf(m))], [{ start: 4, end: 32 }, true], "a press picks it again");
});

test("the link's popover closes on Escape, keeping the selection, and on a press outside it; a drag over the link's text shows the bar", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  escape(m);
  assert.deepEqual([popoverOf(m), barOf(m), ...editing(m)], [null, null, keyAt(m, 0), "See [the docs](https://e.com/d) now", { start: 4, end: 31 }]);
  escape(m);
  assert.equal(m.view.activeKey, null, "Escape again stops editing");
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  fire(must(m.tree(), "md-link"), "on_mouse_down_out", press({ x: 600, y: 300 }), m.cx);
  await flush();
  assert.equal(popoverOf(m), null, "a press outside it");
  await clickToken(m, 0, tokenAt(m, 0, 10));
  await selectByMouse(m, 5, 12);
  assert.deepEqual([popoverOf(m), Boolean(barOf(m))], [null, true], "a drag");
  await clickToken(m, 0, tokenAt(m, 0, 10));
  m.view.field.select(4, 8);
  keyUp(m, "left", { shift: true });
  await flush();
  assert.deepEqual([popoverOf(m), Boolean(barOf(m))], [null, true], "Shift+arrows");
});

test("a link inside bold text: the press selects it with the bold's marks that go with its letters, the popover stays, and Remove keeps the bold", async () => {
  const m = await page("Say **[the docs](u)** now\n\nOther\n", { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  assert.deepEqual([m.view.field.selection, addressOf(m)], [{ start: 4, end: 21 }, "u"]);
  linkPress(m, "remove");
  assert.deepEqual([m.view.text, selectedText(m)], ["Say **the docs** now\n\nOther\n", "**the docs**"]);
});

test("presses on the link's popover go no further, so the field keeps the keyboard and the selection", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  const stopped = m.cx.stopped, pop = must(m.tree(), "md-link");
  fire(pop, "on_mouse_down:left", press({ x: 2, y: 2 }), m.cx);
  fire(pop, "on_mouse_up:left", press({ x: 2, y: 2 }), m.cx);
  fire(pop, "on_mouse_move", { position: { x: 2, y: 2 }, local_position: { x: 2, y: 2 }, modifiers: NO_MODS }, m.cx);
  assert.equal(m.cx.stopped - stopped, 3);
  await flush();
  assert.deepEqual([Boolean(popoverOf(m)), ...editing(m)], [true, keyAt(m, 0), "See [the docs](https://e.com/d) now", { start: 4, end: 31 }]);
});

test("Open opens the link as Cmd+click does; Copy puts its address on the clipboard and shows a check", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  linkPress(m, "open");
  assert.deepEqual(m.cx.opened, ["https://e.com/d"]);
  linkPress(m, "copy");
  assert.equal(m.cx.read_from_clipboard(), "https://e.com/d");
  const copy = must(m.tree(), "md-link-copy");
  assert.deepEqual([iconOf(copy).path, copy.style.tooltip], [icon("check"), "Copied"]);
  assert.deepEqual([m.view.text, m.view.field.selection, Boolean(popoverOf(m))], [LINK_DOC, { start: 4, end: 31 }, true], "nothing else changes");
});

test("Remove takes the link's marks and address off, its text staying selected, as one undo step that brings the link and its selection back", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  linkPress(m, "remove");
  assert.deepEqual([m.view.text, m.view.field.selection, popoverOf(m), barOf(m)], ["See the docs now\n\nOther\n", { start: 4, end: 12 }, null, null]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [LINK_DOC, { start: 4, end: 31 }]);
  assert.equal(m.view.history.canUndo, false, "one entry");
});

test("Edit turns the popover into the address box, holding the address all selected; Enter applies a new one as one undo step and the popover shows it", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  const at = popoverOf(m).style;
  linkPress(m, "edit");
  const t = m.tree(), box = must(t, "md-link-box"), input = all(box, n => n.kind === "input")[0];
  assert.deepEqual([popoverOf(m), input.state, m.view.linkField.value(), m.view.linkField.selection, m.view.linkField.focused], [null, m.view.linkField, "https://e.com/d", { start: 0, end: 15 }, true]);
  assert.deepEqual([box.style.top, box.style.left, box.style.key_context], [at.top, at.left, NOTE], "where the popover was");
  audit(t);
  assertNoSource(m, "https://e.com/d", "while the box is open");
  m.view.field.focused = false;
  typeAddress(m, "google.com");
  assert.equal(m.view.text, "See [the docs](https://google.com) now\n\nOther\n", "a bare domain gets https://");
  assert.deepEqual([linkBoxOf(m), addressOf(m), m.view.field.selection, m.view.field.focused], [null, "https://google.com", { start: 4, end: 34 }, true], "the popover shows the new address");
  assertNoSource(m, "google.com", "after Enter");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [LINK_DOC, { start: 4, end: 31 }], "one undo step");
});

test("Escape in the address box goes back to the popover with nothing changed; an empty address with Enter takes the link off", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  linkPress(m, "edit");
  m.view.linkField.set_value("https://other.org");
  act(m, "mdb-note-cancel");
  assert.deepEqual([linkBoxOf(m), addressOf(m), m.view.text, m.view.field.selection, m.view.field.focused], [null, "https://e.com/d", LINK_DOC, { start: 4, end: 31 }, true]);
  linkPress(m, "edit");
  typeAddress(m, "   ");
  assert.deepEqual([m.view.text, m.view.field.selection, popoverOf(m), linkBoxOf(m)], ["See the docs now\n\nOther\n", { start: 4, end: 12 }, null, null]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, LINK_DOC);
});

test("the address box writes what is typed as the link's address: anchors, paths and mail as typed, spaces and parentheses safely", async () => {
  for (const [typed, written] of [
    ["#intro", "#intro"], ["a.md", "a.md"], ["mailto:me@x.org", "mailto:me@x.org"], ["notes/my plan (draft.md", "<notes/my plan (draft.md>"],
    ["https://en.wikipedia.org/wiki/Fish_(food)", "https://en.wikipedia.org/wiki/Fish_(food)"],
  ]) {
    reset();
    const m = await page(LINK_DOC, { 0: 24, 1: 38 });
    await clickToken(m, 0, tokenShowing(m, 0, "docs"));
    linkPress(m, "edit");
    typeAddress(m, typed);
    assert.equal(m.view.text, `See [the docs](${written}) now\n\nOther\n`, typed);
    assert.equal(must(m.tree(), "md-link-address").style.tooltip, typed);
    assertNoSource(m, typed, typed);
  }
});

test("Cmd+K on a selection opens the address box under it, empty; Enter makes the selection a link to the address and shows its popover; one undo step", async () => {
  const advance = STYLES.p.size * 0.47;
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  m.cx.held = undefined;
  await selectByMouse(m, 6, 11);
  act(m, "mdb-link");
  const box = must(m.tree(), "md-link-box");
  assert.deepEqual([barOf(m), m.view.linkField.value(), m.view.linkField.focused, m.view.text], [null, "", true, "Hello world.\n\nEnd\n"], "nothing written yet");
  assert.deepEqual([box.style.top, box.style.left], [topOf(m, 0) + 24 + BAR.gap, X + 6 * advance], "under the selection");
  assertNoSource(m, "x-none", "the box open");
  typeAddress(m, "a.org/x");
  assert.equal(m.view.text, "Hello [world](https://a.org/x).\n\nEnd\n");
  assert.deepEqual([addressOf(m), m.view.field.selection], ["https://a.org/x", { start: 6, end: 30 }]);
  assertNoSource(m, "a.org", "the new link");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello world.\n\nEnd\n", { start: 6, end: 11 }]);
});

test("Cmd+K with an address on the clipboard offers it all selected; an empty address, or Escape, changes nothing and closes the box", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  m.cx.held = "  https://example.com/page\n";
  await selectByMouse(m, 6, 11);
  act(m, "mdb-link");
  assert.deepEqual([m.view.linkField.value(), m.view.linkField.selection], ["https://example.com/page", { start: 0, end: 24 }]);
  m.view.field.focused = false;
  act(m, "mdb-note-cancel");
  assert.deepEqual([linkBoxOf(m), popoverOf(m), m.view.text, m.view.field.selection, m.view.field.focused], [null, null, "Hello world.\n\nEnd\n", { start: 6, end: 11 }, true], "Escape: closed, not back to a popover");
  m.cx.held = "not an address";
  act(m, "mdb-link");
  assert.equal(m.view.linkField.value(), "", "text that is no address is not offered");
  typeAddress(m, "");
  assert.deepEqual([linkBoxOf(m), popoverOf(m), m.view.text, m.view.history.canUndo], [null, null, "Hello world.\n\nEnd\n", false]);
  m.cx.held = "https://example.com/page";
  act(m, "mdb-link");
  m.view.linkField.submit(m.cx);
  assert.equal(m.view.text, "Hello [world](https://example.com/page).\n\nEnd\n", "Enter takes the address offered");
});

test("Cmd+K in a link opens the box with its address, as Edit does; Escape closes it", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await caretTo(m, 9);
  await caretTo(m, 10);
  act(m, "mdb-link");
  assert.deepEqual([m.view.linkField.value(), m.view.field.selection], ["https://e.com/d", { start: 10, end: 10 }]);
  typeAddress(m, "https://n.org");
  assert.equal(m.view.text, "See [the docs](https://n.org) now\n\nOther\n");
  await clickToken(m, 0, tokenShowing(m, 0, "s"));
  act(m, "mdb-link");
  assert.equal(m.view.linkField.value(), "https://n.org", "from the popover");
  act(m, "mdb-note-cancel");
  assert.deepEqual([linkBoxOf(m), popoverOf(m), m.view.text], [null, null, "See [the docs](https://n.org) now\n\nOther\n"]);
});

test("Cmd+K at a caret outside any word: Enter writes the address as a link whose text is the address; in a word, the word is linked", async () => {
  const m = await page("Say  now.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  m.cx.held = undefined;
  await caretTo(m, 4);
  act(m, "mdb-link");
  typeAddress(m, "https://a.org");
  assert.deepEqual([m.view.text, m.view.field.selection, addressOf(m)], ["Say [https://a.org](https://a.org) now.\n\nEnd\n", { start: 4, end: 34 }, "https://a.org"]);
  assert.equal(drawnText(m.view.field), "Say https://a.org now.", "the address shows once, as the text");
  await caretTo(m, 36);
  act(m, "mdb-link");
  typeAddress(m, "#end");
  assert.equal(m.view.text, "Say [https://a.org](https://a.org) [now](#end).\n\nEnd\n", "the word around the caret");
});

test("the bar's Link button opens the address box as Cmd+K does; inside a link it shows pressed", async () => {
  const m = await page("Hello world [here](https://a.org).\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  m.cx.held = undefined;
  await selectByMouse(m, 6, 11);
  const stopped = m.cx.stopped;
  barPress(m, "link");
  assert.equal(m.cx.stopped - stopped, 1, "the press goes no further");
  assert.deepEqual([barOf(m), Boolean(linkBoxOf(m)), m.view.linkField.value(), m.view.text], [null, true, "", "Hello world [here](https://a.org).\n\nEnd\n"]);
  typeAddress(m, "https://w.org");
  assert.equal(m.view.text, "Hello [world](https://w.org) [here](https://a.org).\n\nEnd\n");
  const here = m.view.field.value().indexOf("here");
  await caretTo(m, here + 1);
  await selectByMouse(m, here, here + 4);
  assert.deepEqual(pressedMarks(m), ["link"]);
  barPress(m, "link");
  assert.equal(m.view.linkField.value(), "https://a.org", "the link's own address");
});

test("a selection that would put a link in a link gets a notice and no box", async () => {
  const m = await page("See [a](u) and more.\n\nEnd\n", { 0: 24, 1: 38 });
  await openBlock(m, 0);
  await selectByMouse(m, 0, 18);
  act(m, "mdb-link");
  assert.deepEqual([linkBoxOf(m), calls.notify], [null, [{ title: "A link can't hold another link", level: "info" }]]);
});

test("a reference link's popover shows its definition's address; Edit writes an inline address for that link and leaves the definition", async () => {
  const doc = "See [the docs][ref] now\n\n[ref]: https://r.org\n";
  const m = await page(doc, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  assert.equal(addressOf(m), "https://r.org");
  linkPress(m, "edit");
  typeAddress(m, "https://n.org");
  assert.equal(m.view.text, "See [the docs](https://n.org) now\n\n[ref]: https://r.org\n");
  linkPress(m, "remove");
  assert.equal(m.view.text, "See the docs now\n\n[ref]: https://r.org\n");
});

test("an autolink or a bare address: Edit changes its text with its address, the form kept; Remove leaves its text, escaped so it does not link again", async () => {
  const m = await page("Go <https://a.org> or www.b.org now\n\nEnd\n", { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "https://a.org"));
  linkPress(m, "edit");
  typeAddress(m, "c.org");
  assert.equal(m.view.text, "Go <https://c.org> or www.b.org now\n\nEnd\n");
  assert.equal(drawnText(m.view.field), "Go https://c.org or www.b.org now");
  linkPress(m, "remove");
  assert.equal(m.view.text, "Go https\\://c.org or www.b.org now\n\nEnd\n");
  assert.equal(drawnText(m.view.field), "Go https://c.org or www.b.org now", "it shows as it did");
  await clickToken(m, 0, tokenShowing(m, 0, "www.b.org"));
  assert.equal(addressOf(m), "http://www.b.org");
  linkPress(m, "remove");
  assert.equal(m.view.text, "Go https\\://c.org or www\\.b.org now\n\nEnd\n");
});

// The paragraph of the owner's report, in a 640 px pane (a 576 px field): its rows end well short of the field's edge,
// so a link near the start of its fourth row is far from where an average advance across the line puts it.
const OWNER = "Herdr draws each paragraph with a field of its own, and its rows break incomprehensibilities where that field decides, not where an average letter counterproductively guesses: long words leave room at each row's end, internationalization [sfa sadfa s](https://e.com/x) and the popover of that link went far to its right.";
const OWNER_PANE = 640, OWNER_FIELD = 576;
// The field draws its letters 6.5 px apart on average, where the calibration says 7.05: its rows are its own.
const DRAWN_ADVANCE = 6.5;
async function ownerPage(rows = 4, viewH = 600) {
  const m = await mount({ disk: `Intro\n\n${OWNER}\n\nEnd\n` });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: OWNER_PANE, height: viewH + 60 }, m.cx);
  viewportOf(m, OWNER_PANE, viewH);
  await heights(m, { 0: 24, 1: 14 + rows * 24, 2: 38 });
  assert.equal(m.view.chromeOf(m.view.data.get(keyAt(m, 1)), true).w, OWNER_FIELD);
  return m;
}
// A reference wrap of words shorter than a row, one space apart: a word goes to the next row when it and the space after
// it would pass the row's edge. -> the offset each row starts at.
function referenceRows(text, perRow) {
  const rows = [0];
  let used = 0;
  for (const m of text.matchAll(/(\S+)( *)/g)) {
    const need = m[1].length + m[2].length;
    if (used > 0 && used + need > perRow) { rows.push(m.index); used = 0; }
    used += need;
  }
  return rows;
}
// Where block i's field draws value offset `at` with its letters `advance` apart: { x, row }.
function drawnPlace(m, i, at, advance = DRAWN_ADVANCE) {
  const state = ownField(m, i), rows = referenceRows(drawnText(state), OWNER_FIELD / advance), d = drawnBefore(state, at);
  const row = rows.findLastIndex(start => start <= d);
  return { x: (d - rows[row]) * advance, row };
}
// A drag in block i's field from `from` to `to` ({ x, y } from its top-left), the field selecting `range`; with clicks 2
// a double-click at `from`.
async function dragInField(m, i, from, to, range, clicks = 1) {
  const key = keyAt(m, i), wrap = () => must(m.tree(), `md-field-${key}`);
  fire(wrap(), "on_mouse_down:left", fieldPress(m, key, from, { click_count: clicks }), m.cx);
  m.view.field.select(range.start, range.end);
  fire(wrap(), "on_mouse_up:left", fieldPress(m, key, to, { click_count: clicks }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
}

test("a press on a link near the start of a paragraph's fourth row opens its popover over that row, its left edge at the link's start, from where the field drew the token pressed", async () => {
  const m = await ownerPage();
  const value = ownField(m, 1).value(), t = tokenAt(m, 1, value.indexOf("sfa")), at = drawnPlace(m, 1, t.range.start);
  assert.equal(at.row, 3, "the link is on the fourth row");
  await clickToken(m, 1, t, { at });
  const pop = popoverOf(m).style, o = fieldOrigin(m, 1), advance = STYLES.p.size * 0.47;
  assert.equal(pop.top, o.y + 3 * 24 - BAR.gap - pop.h, "over the fourth row");
  assert.ok(Math.abs(pop.left - (o.x + at.x)) < 1, `at the link's start: ${pop.left} for ${o.x + at.x}`);
  const modulo = o.x + ((drawnBefore(ownField(m, 1), t.range.start) * advance) % OWNER_FIELD);
  assert.ok(Math.abs(pop.left - modulo) > 300, `nowhere near the average advance across the line: ${modulo}`);
});

test("at 125 % zoom the popover goes by the token's bounds in the window, scaled back to the page", async () => {
  const z = 1.25;
  state.settings = { ...state.settings, zoom: z };
  const m = await mount({ disk: `Intro\n\n${OWNER}\n\nEnd\n` });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: OWNER_PANE * z, height: 660 * z }, m.cx);
  viewportOf(m, OWNER_PANE * z, 600 * z);
  await heights(m, { 0: 24 * z, 1: (14 + 4 * 24) * z, 2: 38 * z });
  const value = ownField(m, 1).value(), t = tokenAt(m, 1, value.indexOf("sfa")), at = drawnPlace(m, 1, t.range.start);
  await clickToken(m, 1, t, { at, zoom: z });
  const pop = popoverOf(m).style, o = fieldOrigin(m, 1);
  assert.equal(pop.top, o.y + 3 * 24 - BAR.gap - pop.h, "over the fourth row");
  assert.ok(Math.abs(pop.left - (o.x + at.x)) < 1e-6, `${pop.left} for ${o.x + at.x}`);
});

test("a press on a link's second word puts the popover's left edge at its first word, never left of the field", async () => {
  const m = await ownerPage();
  const value = ownField(m, 1).value(), first = drawnPlace(m, 1, tokenAt(m, 1, value.indexOf("sfa")).range.start), t = tokenAt(m, 1, value.indexOf("sadfa"));
  await clickToken(m, 1, t, { at: drawnPlace(m, 1, t.range.start) });
  const o = fieldOrigin(m, 1);
  assert.equal(popoverOf(m).style.top, o.y + 3 * 24 - BAR.gap - popoverOf(m).style.h, "over the row pressed");
  assert.ok(Math.abs(popoverOf(m).style.left - (o.x + first.x)) < 4, `${popoverOf(m).style.left} for ${o.x + first.x}`);
  escape(m);
  escape(m);
  await clickToken(m, 1, tokenAt(m, 1, value.indexOf("sadfa")), { at: { x: 5, row: 3 } });
  assert.equal(popoverOf(m).style.left, o.x, "the link went on from the row above: the field's left edge");
});

test("a link's popover follows the row it was pressed on as the page scrolls, and goes under the row when there is no room over it", async () => {
  const m = await ownerPage(4, 200);
  const value = ownField(m, 1).value(), t = tokenAt(m, 1, value.indexOf("sfa")), at = drawnPlace(m, 1, t.range.start);
  await clickToken(m, 1, t, { at });
  const row = () => fieldOrigin(m, 1).y + 3 * 24, { left, h } = popoverOf(m).style;
  assert.equal(popoverOf(m).style.top, row() - BAR.gap - h);
  wheel(m, -30);
  assert.deepEqual([m.view.offset, popoverOf(m).style.top, popoverOf(m).style.left], [30, row() - BAR.gap - h, left], "up with the page");
  wheel(m, -80);
  assert.ok(row() - BAR.gap - h < BAR.margin, "no room over the row now");
  assert.deepEqual([popoverOf(m).style.top, popoverOf(m).style.left], [row() + 24 + BAR.gap, left], "under the row");
});

test("the bar after a drag on a later row of a wrapped paragraph sits over the row the selection starts on, at its x: the press's going forward, the release's going back", async () => {
  const m = await ownerPage();
  await openBlock(m, 1);
  const h = BAR.button + 2 * (BAR.pad + 1), o = fieldOrigin(m, 1), value = m.view.field.value();
  await dragInField(m, 1, { x: 40, y: 3 * 24 + 10 }, { x: 300, y: 3 * 24 + 12 }, { start: value.indexOf("national"), end: value.indexOf(" and the") });
  assert.deepEqual([barOf(m).style.top, barOf(m).style.left], [o.y + 3 * 24 - BAR.gap - h, o.x + 40], "forward: where it was pressed");
  await dragInField(m, 1, { x: 300, y: 3 * 24 + 10 }, { x: 60, y: 2 * 24 + 5 }, { start: value.indexOf("words leave"), end: value.indexOf(" and the") });
  assert.deepEqual([barOf(m).style.top, barOf(m).style.left], [o.y + 2 * 24 - BAR.gap - h, o.x + 60], "back: where it was let go, a row up");
});

test("the bar after a double-click on a word of a later row sits over the row pressed, its left edge between the press and the word's width left of it", async () => {
  const m = await ownerPage();
  await openBlock(m, 1);
  const h = BAR.button + 2 * (BAR.pad + 1), o = fieldOrigin(m, 1), advance = STYLES.p.size * 0.47, at = m.view.field.value().indexOf("long");
  const word = drawnPlace(m, 1, at), p = { x: word.x + 12, y: word.row * 24 + 10 };
  assert.equal(word.row, 2);
  await dragInField(m, 1, p, p, { start: at, end: at + 4 }, 2);
  const bar = barOf(m).style;
  assert.equal(bar.top, o.y + 2 * 24 - BAR.gap - h, "over the row pressed");
  assert.ok(bar.left >= o.x + p.x - 4 * advance && bar.left <= o.x + p.x, `${bar.left} for a press at ${o.x + p.x}`);
});

test("without a press to go by, a float's row and x come from wrapping the text as the field does: a keyboard selection's bar and caret row, then Cmd+K's box over the same row", async () => {
  const m = await ownerPage(5);
  await openBlock(m, 1);
  const advance = STYLES.p.size * 0.47, h = BAR.button + 2 * (BAR.pad + 1), o = fieldOrigin(m, 1), value = m.view.field.value();
  const select = async word => {
    const start = value.indexOf(word);
    m.view.field.select(start, start + word.length);
    keyUp(m, "right", { shift: true });
    await flush();
    return { start, ...drawnPlace(m, 1, start, advance) };
  };
  const late = await select("popover");
  assert.equal(late.row, 3);
  assert.equal(barOf(m).style.top, o.y + 3 * 24 - BAR.gap - h, "over the fourth row");
  assert.equal(m.view.caretTop(1, late.start), m.view.sums[1] + 14 + 3 * 24, "the caret's row");
  const word = await select("long");
  assert.equal(word.row, 2);
  assert.equal(barOf(m).style.top, o.y + 2 * 24 - BAR.gap - h, "over the third row");
  assert.ok(Math.abs(barOf(m).style.left - (o.x + word.x)) < 1e-6, `${barOf(m).style.left} for ${o.x + word.x}`);
  act(m, "mdb-link");
  const box = must(m.tree(), "md-link-box").style;
  assert.equal(box.top, o.y + 2 * 24 - BAR.gap - LINK_BOX.h, "the address box over the same row");
  assert.ok(Math.abs(box.left - (o.x + word.x)) < 1e-6, `${box.left} for ${o.x + word.x}`);
});

test("a field measured on no more rows than it has lines wraps none of them, however long the estimate takes a line to be", async () => {
  const line = "word ".repeat(30).trim();
  const m = await page(`Intro\n\n${line}\\\n${line}\n\nEnd\n`, { 0: 24, 1: 14 + 2 * 24, 2: 38 });
  await openBlock(m, 1);
  const h = BAR.button + 2 * (BAR.pad + 1), o = fieldOrigin(m, 1), advance = STYLES.p.size * 0.47;
  m.view.field.select(120, 124);
  keyUp(m, "right", { shift: true });
  await flush();
  assert.deepEqual([barOf(m).style.top, barOf(m).style.left], [o.y - BAR.gap - h, Math.min(o.x + 120 * advance, 900 - BAR.margin - BAR_W)], "the first line's row");
  m.view.field.select(line.length + 1 + 120, line.length + 1 + 124);
  keyUp(m, "right", { shift: true });
  await flush();
  assert.equal(barOf(m).style.top, o.y + 24 - BAR.gap - h, "the second line's");
});

test("in a narrow pane a press on commented text below other blocks shows its card over the text, at its start", async () => {
  await atTime(NOW, async () => {
    const m = await page("Intro\n\nMore\n\nA {==marked==}{>>2026-11-16 20:51 | first<<} c.\n\nEnd\n", { 0: 24, 1: 38, 2: 38, 3: 38 }, 600, NARROW_PANE);
    await clickToken(m, 2, tokenShowing(m, 2, "marked"));
    const float = must(m.tree(), "md-card-float").style, o = fieldOrigin(m, 2), advance = STYLES.p.size * 0.47;
    assert.deepEqual([float.top, float.left], [o.y - BAR.gap - lookOfCard("first", true, { full: true }).h, o.x + 2 * advance]);
  });
});

test("a margin card sits level with the row the field wraps its text onto, where sharing rows out by length would put it a row higher", async () => {
  const text = "A first row that stops well short of the right edge of the page's text column, {==counterrevolutionaries==}{>>note<<} is a word too long to fit there, so the second row starts with it; sharing rows out by their length would put it on the first row, as the field does not.";
  const m = await widePage(`${text}\n`, { 0: 3 * 24 });
  assert.equal(cardAt(m, 0).style.top, wantTop(m, 0, 1));
});

test("a checked task's words are all tokens, so the line through it is drawn", async () => {
  const m = await page("- [x] buy milk\n- [ ] buy eggs\n", { 0: 24, 1: 30 });
  assert.deepEqual([texts(ownField(m, 0)), texts(ownField(m, 1))], [["buy ", "milk"], []]);
  const pieces = all(inputOf(m, 0).token({ token: ownField(m, 0).tokens()[0].token, range: { start: 0, end: 4 }, selected: false, line_height: 24, available_width: 600 }, m.cx), n => n.style.line_through);
  assert.ok(pieces.length >= 1, "drawn struck through");
});

test("spaces inside a formatted run belong to its tokens, so a comment's highlight runs on across them", async () => {
  const m = await page("The {==agent will appear==}{>>why<<} here\n", { 0: 24 });
  assert.deepEqual(texts(ownField(m, 0)), ["{==agent ", "will ", "appear==}{>>why<<}"]);
});

test("a change under blocks not being edited sets exactly the fields whose value or tokens changed", async () => {
  const m = await narrowPage("One *a*\n\nTwo **bb**\n\nThree {==c==}{>>n<<}\n\nFour d\n", { 0: 24, 1: 38, 2: 38, 3: 38 });
  const sets = async run => {
    const list = [0, 1, 2, 3].map(i => ownField(m, i)), before = list.map(valueSetsOf);
    await run();
    return list.map((s, i) => valueSetsOf(s) - before[i]);
  };
  await openBlock(m, 1);
  await caretTo(m, 6);
  assert.deepEqual(await sets(async () => { escape(m); await flush(); }), [0, 1, 0, 0], "leaving block 1: its letters joined again");
  state.disk.set(FILE, "One *a*\n\nTwo **bb**\n\nThree {==c==}{>>n<<}\n\nFour **d**\n");
  assert.deepEqual(await sets(() => m.touch([FILE])), [0, 0, 0, 1], "a change from disk to block 3");
  assert.deepEqual(await sets(() => clickCount(m, 2).then(() => cardPress(m, "md-note-resolve-0"))), [0, 0, 1, 0], "a comment resolved from its card");
  const undone = await sets(() => m.key("cmd-z"));
  assert.deepEqual([undone[0], undone[1], undone[2] > 0, undone[3], m.view.activeKey], [0, 0, true, 0, keyAt(m, 2)], "its undo, which opens block 2");
  escape(m);
  await openBlock(m, 0, 0);
  m.cx.clipboardText = "x\n\n# New";
  assert.deepEqual((await sets(async () => { act(m, "mdb-paste"); await flush(); })).slice(1), [0, 0, 0], "a paste of blocks into block 0");
  assert.ok(m.view.doc.blocks.filter(b => b.kind === "heading").every(b => m.view.blockField(b.key) || b.key === m.view.activeKey), "the pasted heading has a field");
});

test("Option+Up and pictures dropped below a block set no field of a block they left as it was", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const m = await page("One *a*\n\nTwo b\n\nThree c\n\nFour d\n", { 0: 24, 1: 38, 2: 38, 3: 38 });
  const fields = [0, 1, 2, 3].map(i => ownField(m, i)), before = fields.map(valueSetsOf), sets = () => fields.map((s, i) => valueSetsOf(s) - before[i]);
  await openBlock(m, 3);
  act(m, "mdb-move-up");
  assert.match(m.view.text, /^One \*a\*\n\nTwo b\n\nFour d\n\nThree c\n/);
  assert.deepEqual(sets().slice(0, 2), [0, 0], "the blocks above the two that traded places");
  escape(m);
  const moved = sets();
  hover(m, { x: X + 10, y: topOf(m, 0) + 5 });
  drop(m, [`${DIR}/a.png`]);
  await flush();
  assert.match(m.view.text, /^One \*a\*\n\n!\[a\]\(a\.png\)\n\nTwo b\n\nFour d\n\nThree c\n/);
  assert.deepEqual(sets(), moved, "a picture paragraph written: no field set");
  assert.equal(m.view.blockField(m.view.doc.blocks[1].key), null, "the pictures have none");
});

// Fields live within this many screens of the viewport, above and below it; the token drawing cache holds this many.
const FIELD_SCREENS = 3, PIECES_LIMIT = 2000;
const formatted = n => Array.from({ length: n }, (_, i) => `Line ${i}: **a${i}** *b${i}* \`c${i}\` [d${i}](u${i}) end`).join("\n\n") + "\n";

// The most fields the viewport allows: the text blocks within FIELD_SCREENS screens of it, and the edited block.
function fieldBound(m) {
  const s = m.view.sums, h = m.view.viewH(), top = m.view.offset - 28, active = m.view.at.get(m.view.activeKey) ?? -1;
  let n = 0;
  for (let i = 0; i < m.view.blocks.length; i++) if (s[i + 1] > top - FIELD_SCREENS * h && s[i] < top + h + FIELD_SCREENS * h) n++;
  const near = active >= 0 && s[active + 1] > top - FIELD_SCREENS * h && s[active] < top + h + FIELD_SCREENS * h;
  return n + (active >= 0 && !near ? 1 : 0);
}

test("a block more than three screens from the page lets its field go and is drawn as text again at the same height; not one a press is under way in", async () => {
  const m = await mount({ disk: formatted(300) });
  viewportOf(m, 900, 600);
  await heights(m, { 2: 38, 5: 38 });
  const [far, pressed] = [ownField(m, 2), ownField(m, 5)], key = keyAt(m, 2), height = m.view.heights.get(key);
  fire(must(m.tree(), `md-field-${keyAt(m, 5)}`), "on_mouse_down:left", press({ x: X + 30, y: topOf(m, 5) + 20 }), m.cx);
  m.view.scrollTo(m.view.sums[150], m.cx);
  await flush();
  assert.deepEqual([far.releases, m.view.blockField(key), m.view.data.get(key).mode, m.view.heights.get(key)], [1, null, "rendered", height], "drawn as text, its height kept");
  assert.deepEqual([pressed.releases ?? 0, m.view.blockField(keyAt(m, 5))], [0, pressed], "the field the press went into stays");
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  m.view.scrollTo(m.view.sums[151], m.cx);
  await flush();
  assert.deepEqual([pressed.releases, m.view.blockField(keyAt(m, 5))], [1, null], "the press over, it goes too");
  m.view.scrollTo(0, m.cx);
  await flush();
  assert.ok(ownField(m, 2) && ownField(m, 2) !== far, "back near the page, a new field");
});

// Scrolls from the top to the bottom and back by half a viewport, drawing the tokens of every live field at each stop.
async function scrollThrough(m) {
  const stops = [];
  for (let y = 0; y <= m.view.contentH(); y += m.view.viewH() / 2) stops.push(y);
  for (const y of [...stops, ...stops.reverse()]) {
    m.view.scrollTo(y, m.cx);
    await flush();
    for (const kept of m.view.blockFields.values()) for (const t of kept.state.tokens()) m.view.tokenPieces(t.token);
  }
}

for (const blocks of [300, 600]) {
  test(`a note of ${blocks} blocks scrolled through many times, with Markdown and back and a reload between: the live fields stay within the viewport's bound, each one let go was released once, and nothing is kept for it`, async () => {
    const made = [], realNew = TextareaState.new;
    TextareaState.new = function (options) {
      const state = realNew.call(this, options);
      made.push(state);
      return state;
    };
    let m, edited;
    try {
      m = await mount({ disk: formatted(blocks) });
      viewportOf(m, 900, 600);
      await flush();
      await scrollThrough(m);
      await m.key("cmd-e");
      await m.key("cmd-e");
      assert.equal(m.view.mode, "reading");
      state.disk.set(FILE, formatted(blocks).replace("**a5**", "**A5**"));
      await m.touch([FILE]);
      edited = m.view.field;
      for (let round = 0; round < 3; round++) await scrollThrough(m);
    } finally { delete TextareaState.new; }
    assert.deepEqual([m.view.field, m.view.blockField(m.view.activeKey), edited.releases ?? 0], [edited, edited, 0], "the edited block kept its field however far the page went");
    const own = new Set([m.view.loose, m.view.source, m.view.noteField, ...Object.values(m.view.calStates).flatMap(s => [s.f1, s.f3])]);
    const fields = made.filter(s => !own.has(s)), live = fields.filter(s => m.view.fieldKeys.has(s));
    assert.ok(live.length <= fieldBound(m), `${live.length} live fields, the viewport allows ${fieldBound(m)}`);
    assert.ok(fields.length > 2 * blocks, `${fields.length} fields made over the scrolling`);
    for (const s of fields) {
      if (m.view.fieldKeys.has(s)) assert.equal(s.releases ?? 0, 0, "a live field was never released");
      else {
        assert.equal(s.releases, 1, "a field let go was released exactly once");
        assert.ok(!m.view.owed.has(s) && !m.view.echoes.has(s), "no owed change or token set is kept for it");
      }
    }
    assert.ok([...m.view.blockFields.values()].every(kept => m.view.fieldKeys.get(kept.state) !== undefined && !kept.state.released), "every layout kept belongs to a live field");
    assert.ok(m.view.pieces.size <= PIECES_LIMIT, `${m.view.pieces.size} token drawings kept`);
  });
}

// The caret or selection where the field puts it after a readout that split the letters of the words it touches, as a
// press there does: placed, read out, and placed again among the letters.
async function placeIn(m, start, end = start) {
  for (let i = 0; i < 2; i++) {
    m.view.field.select(start, end);
    keyUp(m, "right", start === end ? {} : { shift: true });
    await flush();
  }
}
// What the edited field draws: its text with every token as its label.
const drawnField = m => {
  const v = m.view.field.value();
  let out = "", at = 0;
  for (const t of m.view.field.tokens()) { out += v.slice(at, t.range.start) + t.token.label; at = t.range.end; }
  return out + v.slice(at);
};
// A key in the edited field: Backspace, Delete, or a character typed.
const hit = (m, key) => (key === "backspace" ? m.view.field.backspace(m.cx) : key === "delete" ? m.view.field.delete(m.cx) : m.view.field.type(key, m.cx));
const KEPT_FORMATTING = [
  ["A1 Backspace after the last letter of a bold run", "Hello **world** there", 15, "backspace", "Hello **worl** there", "Hello worl there"],
  ["A2 Delete before its first letter", "Hello **world** there", 6, "delete", "Hello **orld** there", "Hello orld there"],
  ["A3 Backspace after its first letter", "Hello **world** there", 9, "backspace", "Hello **orld** there", "Hello orld there"],
  ["A4 Delete before its last letter", "Hello **world** there", 12, "delete", "Hello **worl** there", "Hello worl there"],
  ["A6 a run left ending on a space", "Hello **big w** there", 15, "backspace", "Hello **big**  there", "Hello big  there"],
  ["A7 a selection from plain text into a run", "Hello **world**", [3, 10], "backspace", "Hel**rld**", "Helrld"],
  ["A8 typed over", "Hello **world**", [3, 10], "X", "HelX**rld**", "HelXrld"],
  ["A9 a selection out of a run", "Hello **world** there", [10, 18], "backspace", "Hello **wo**ere", "Hello woere"],
  ["A11 bold and italic", "A ***bi***", 10, "backspace", "A ***b***", "A b"],
  ["A12 a link's last letter", "See [docs](https://e.com) now", 25, "backspace", "See [doc](https://e.com) now", "See doc now"],
  ["A12 a link's only letter: the link goes, address and all", "See [d](https://e.com) now", 22, "backspace", "See  now", "See  now"],
  ["A13 commented text's last letter", "See {==this==}{>>2026-11-16 20:51 | note<<} now", 43, "backspace", "See {==thi==}{>>2026-11-16 20:51 | note<<} now", "See thi now"],
  ["A14 a picture's text", "See ![ab](p.png) here", 7, "backspace", "See ![b](p.png) here", "See b here"],
  ["A15 the letter before a hard break", "ab\\\ncd", 3, "backspace", "a\\\ncd", "a\ncd"],
  ["A16 ] in a link's text", "See [docs](u) now", 7, "]", "See [do\\]cs](u) now", "See do]cs now"],
  ["A17 a letter after bold that can't close before it", 'x **"q"** z', 9, "y", 'x <strong>"q"</strong>y z', 'x "q"y z'],
  ["A20 typed over a bold word with its marks", "Hello **world** there", [6, 15], "X", "Hello **X** there", "Hello X there"],
  ["A20 typed over a link with its marks", "See [docs](https://e.com) now", [4, 25], "X", "See [X](https://e.com) now", "See X now"],
  ["A21 Delete in plain text", "Hello world", 6, "delete", "Hello orld", "Hello orld"],
  ["A21 Delete between two equal letters", "Hello", 3, "delete", "Helo", "Helo"],
];

// The edited field's tokens: what each draws, with its formatting.
const tokensOf = m => m.view.field.tokens().map(t => [t.range.start, t.range.end, t.token.id, t.token.label]);

for (const [name, line, at, key, after, shows] of KEPT_FORMATTING) {
  test(`typing keeps formatting, ${name}: the file, what the field draws, one undo with the caret or selection and the marks back, redo with the caret the key left`, async () => {
    const disk = `${line}\n\nEnd\n`, m = await page(disk, { 0: 24, 1: 24 });
    await openBlock(m, 0);
    const [start, end] = Array.isArray(at) ? at : [at, at];
    await placeIn(m, start, end);
    const was = tokensOf(m);
    hit(m, key);
    const left = m.view.field.selection, drawn = tokensOf(m);
    assert.deepEqual([m.view.field.value(), m.view.text, drawnField(m)], [after, `${after}\n\nEnd\n`, shows]);
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection, tokensOf(m)], [disk, line, { start, end }, was], "undo");
    act(m, "mdb-redo");
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection, tokensOf(m)], [`${after}\n\nEnd\n`, after, left, drawn], "redo");
    act(m, "mdb-undo");
    assert.equal(m.view.history.canUndo, false, "the key and its repair were one entry");
  });
}

// Undo gives `line` back with the caret or selection [start, end) and the tokens `was`; redo gives the value `after`
// back with the caret `left` and the tokens `drawn` the key left.
function assertUndoRedo(m, { line, start, end, was }, { after, left, drawn }) {
  const text = m.view.text;
  act(m, "mdb-undo");
  assert.deepEqual([m.view.field.value(), m.view.field.selection, tokensOf(m)], [line, { start, end }, was], "undo");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection, tokensOf(m)], [text, after, left, drawn], "redo");
}

test("typing keeps formatting, A10: a selection over the end of one run and the start of another keeps both", async () => {
  const line = "A **one** and *two* z", m = await page(`${line}\n`, { 0: 24 });
  await openBlock(m, 0);
  await placeIn(m, 5, 16);
  const was = tokensOf(m);
  hit(m, "backspace");
  assert.equal(drawnField(m), "A owo z");
  const tokens = m.view.field.tokens().map(t => [t.token.label, t.token.id.replace(/:\d+/g, "")]);
  assert.deepEqual(tokens.filter(([label]) => /[ow]/.test(label)), [["o", "b"], ["w", "i"], ["o", "i"]]);
  assertUndoRedo(m, { line, start: 5, end: 16, was }, { after: m.view.field.value(), left: m.view.field.selection, drawn: tokensOf(m) });
});

test("typing keeps formatting, A18: a backtick that would open code over hidden marks is written so it shows as typed", async () => {
  const line = "Hello **wo`rld** ", m = await page(`${line}\n`, { 0: 24 });
  await openBlock(m, 0);
  await placeIn(m, 17);
  const was = tokensOf(m);
  hit(m, "`");
  assert.equal(drawnField(m), "Hello wo`rld `");
  assert.match(m.view.text, /^Hello \*\*wo\\`rld\*\* \\`\n/);
  assertUndoRedo(m, { line, start: 17, end: 17, was }, { after: m.view.field.value(), left: m.view.field.selection, drawn: tokensOf(m) });
});

test("consecutive Backspaces after a repair are one entry; a plain keystroke in plain words sets no value and is one entry", async () => {
  const m = await page("Hello **world** there\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 15);
  hit(m, "backspace");
  hit(m, "backspace");
  assert.equal(m.view.text, "Hello **wor** there\n\nEnd\n");
  assert.equal(m.view.history.entries.length, 1);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.history.canUndo], ["Hello **world** there\n\nEnd\n", false]);
  await placeIn(m, 2);
  const sets = valueSets(m);
  hit(m, "x");
  assert.deepEqual([m.view.text, valueSets(m), m.view.history.entries.length], ["Hexllo **world** there\n\nEnd\n", sets, 1]);
});

test("A19: Cmd+B at a caret outside a word writes nothing; what is typed next is bold and one run, and Cmd+B again ends it", async () => {
  const m = await page("Hello \n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 6);
  act(m, "mdb-bold");
  assert.deepEqual([m.view.field.value(), m.view.text], ["Hello ", "Hello \n\nEnd\n"], "nothing written, nothing shows");
  for (const ch of "word") hit(m, ch);
  assert.deepEqual([m.view.text, drawnField(m)], ["Hello **word**\n\nEnd\n", "Hello word"]);
  const word = { left: m.view.field.selection, drawn: tokensOf(m) };
  act(m, "mdb-bold");
  hit(m, "s");
  assert.equal(m.view.text, "Hello **word**s\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello **word**\n\nEnd\n", "typing after a format key is an entry of its own");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello \n\nEnd\n", { start: 6, end: 6 }], "the bold word was one entry");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.selection, tokensOf(m)], ["Hello **word**\n\nEnd\n", word.left, word.drawn], "redo: bold, the caret after it");
  hit(m, "x");
  assert.equal(m.view.text, "Hello **word**x\n\nEnd\n", "redo ended the typing style");
});

test("A5: after Backspace the letter typed at the same caret takes the deleted letter's formatting, a run whose last letter went too", async () => {
  const m = await page("Hello **world** there\n\nHello **ab**\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 15);
  hit(m, "backspace");
  hit(m, "d");
  assert.equal(m.view.text, "Hello **world** there\n\nHello **ab**\n");
  await openBlock(m, 1);
  await placeIn(m, 12);
  const was = tokensOf(m), entries = m.view.history.entries.length;
  hit(m, "backspace");
  hit(m, "backspace");
  assert.deepEqual([m.view.field.value(), drawnField(m)], ["Hello ", "Hello "]);
  hit(m, "x");
  assert.equal(m.view.text, "Hello **world** there\n\nHello **x**\n");
  assert.equal(m.view.history.entries.length, entries + 1, "the Backspaces and the letter typed back, one entry");
  assertUndoRedo(m, { line: "Hello **ab**", start: 12, end: 12, was }, { after: "Hello **x**", left: m.view.field.selection, drawn: tokensOf(m) });
});

test("the typing style survives a readout that finds the caret where it was, and ends when the caret moves", async () => {
  const m = await page("Hello there\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 6);
  act(m, "mdb-bold");
  await placeIn(m, 6);
  hit(m, "x");
  assert.equal(m.view.text, "Hello **x**there\n\nEnd\n");
  act(m, "mdb-italic");
  await placeIn(m, 2);
  await placeIn(m, 11);
  hit(m, "y");
  assert.equal(m.view.text, "Hello **x**ythere\n\nEnd\n", "the caret went away and back: plain");
});

test("the typing style in a block not written yet: the first letter writes it formatted, and the next ones join the run", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  assert.ok(pendingOf(m));
  act(m, "mdb-bold");
  assert.deepEqual([m.view.field.value(), m.view.text], ["", "Intro\n"]);
  typed(m, "xy");
  assert.equal(m.view.text, "Intro\n\n**xy**\n");
});

test("Option+Backspace through a run's marks, and the field's own cut of a selection, leave what is left formatted", async () => {
  const m = await page("Hello **world** there\n\nHello **world**\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 15);
  m.view.field.selection = { start: 10, end: 15 };
  m.view.field.type("", m.cx);
  assert.deepEqual([m.view.field.value(), drawnField(m)], ["Hello **wo** there", "Hello wo there"]);
  await openBlock(m, 1);
  await placeIn(m, 3, 10);
  m.view.field.type("", m.cx);
  assert.deepEqual([m.view.field.value(), drawnField(m)], ["Hel**rld**", "Helrld"]);
});

test("typing a new name over a clicked link, or over all of a comment's text, keeps every letter in it", async () => {
  const m = await page("See [docs](https://e.com) now\n\nSee {==this==}{>>n<<} now\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 4, 25);
  for (const ch of "New name") hit(m, ch);
  assert.deepEqual([m.view.field.value(), m.view.history.entries.length], ["See [New name](https://e.com) now", 1]);
  hit(m, "backspace");
  hit(m, "s");
  assert.deepEqual([m.view.field.value(), m.view.history.entries.length], ["See [New nams](https://e.com) now", 2]);
  act(m, "mdb-undo");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.field.value(), m.view.field.selection], ["See [docs](https://e.com) now", { start: 4, end: 25 }], "the link back, selected");
  act(m, "mdb-redo");
  act(m, "mdb-redo");
  assert.equal(m.view.field.value(), "See [New nams](https://e.com) now");
  await openBlock(m, 1);
  await placeIn(m, 4, 21);
  for (const ch of "that") hit(m, ch);
  assert.equal(m.view.field.value(), "See {==that==}{>>n<<} now");
});

test("the format keys' own two-step writing and the editor's own edits are never repaired", async () => {
  const m = await page("Hello world.\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  const sets = valueSets(m);
  m.view.field.select(6, 11);
  act(m, "mdb-bold");
  assert.equal(m.view.text, "Hello **world**.\n\nEnd\n");
  assert.equal(m.view.history.entries.length, 1);
  assert.ok(valueSets(m) - sets <= 2, "only the format key's own token sets");
});

test("Escape ends the typing style, also when all it does is close a link's popover", async () => {
  const m = await page(LINK_DOC, { 0: 24, 1: 38 });
  await clickToken(m, 0, tokenShowing(m, 0, "docs"));
  hit(m, "N");
  assert.deepEqual([m.view.field.value(), Boolean(popoverOf(m))], ["See [N](https://e.com/d) now", true], "renamed, the popover up");
  escape(m);
  assert.deepEqual([popoverOf(m), m.view.activeKey], [null, keyAt(m, 0)]);
  hit(m, "x");
  assert.equal(m.view.field.value(), "See [N](https://e.com/d)x now", "typed after the link, not in it");
  await clickToken(m, 0, tokenShowing(m, 0, "N"));
  hit(m, "M");
  act(m, "mdb-bold");
  assert.ok(popoverOf(m));
  escape(m);
  hit(m, "y");
  assert.equal(m.view.field.value(), "See [M](https://e.com/d)yx now", "neither in the link nor bold");
});

test("the typing style ends on Enter, undo, leaving the block and the editor's own edits", async () => {
  const m = await page("Hello \n\nEnd\n", { 0: 24, 1: 24 });
  const styled = async () => {
    await openBlock(m, 0);
    await placeIn(m, m.view.field.value().length);
    act(m, "mdb-bold");
  };
  await styled();
  act(m, "mdb-enter");
  hit(m, "a");
  assert.equal(m.view.text, "Hello \n\na\n\nEnd\n", "Enter: the new block starts plain");
  await styled();
  hit(m, "b");
  await styled();
  act(m, "mdb-undo");
  hit(m, "c");
  assert.equal(m.view.text, "Hello c\n\na\n\nEnd\n", "undo, which took the bold b away");
  await styled();
  act(m, "mdb-redo");
  hit(m, "d");
  assert.equal(m.view.text, "Hello cd\n\na\n\nEnd\n", "redo, which had nothing to do");
  await styled();
  escape(m);
  await m.key("enter");
  hit(m, "e");
  assert.equal(m.view.text, "Hello cde\n\na\n\nEnd\n", "left with Escape, back with Enter");
  await styled();
  m.cx.write_to_clipboard("f");
  act(m, "mdb-paste");
  hit(m, "g");
  assert.equal(m.view.text, "Hello cde**f**g\n\na\n\nEnd\n", "a paste, which takes the style and ends it");
});

test("a styled phrase typed after Cmd+B is one entry of the history, and so are Backspaces after a repair that moved a run's marks", async () => {
  const m = await page("Hello \n\nHello **big w** there\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 6);
  act(m, "mdb-bold");
  for (const ch of "big word") hit(m, ch);
  assert.deepEqual([m.view.text, m.view.history.entries.length], ["Hello **big word**\n\nHello **big w** there\n", 1]);
  const left = m.view.field.selection, drawn = tokensOf(m);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello \n\nHello **big w** there\n", { start: 6, end: 6 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.selection, tokensOf(m)], ["Hello **big word**\n\nHello **big w** there\n", left, drawn]);
  await openBlock(m, 1);
  await placeIn(m, 15);
  hit(m, "backspace");
  hit(m, "backspace");
  assert.deepEqual([m.view.field.value(), m.view.history.entries.length], ["Hello **big** there", 2]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **big word**\n\nHello **big w** there\n", { start: 15, end: 15 }]);
});

test("in a field that took no tokens a format key at a caret still formats what is typed next, and the marks show there", async () => {
  const m = await page("Hello **world**, \n\nEnd\n", { 0: 24, 1: 24 });
  const field = m.view.blockField(keyAt(m, 0)), set = field.set_value.bind(field);
  field.set_value = v => { if (v?.tokens?.length) throw new Error("token refused"); return set(v); };
  await openBlock(m, 0);
  await placeIn(m, 10);
  await placeIn(m, 17);
  assert.deepEqual([m.view.tokensOff, drawnField(m)], [true, "Hello **world**, "]);
  act(m, "mdb-bold");
  hit(m, "x");
  hit(m, "y");
  assert.deepEqual([m.view.field.value(), m.view.text], ["Hello **world**, **xy**", "Hello **world**, **xy**\n\nEnd\n"]);
});

// A block's line with its caret written as `|`: the line, and the caret in its field (after the block's marker).
const caretIn = line => ({ value: line.replace("|", ""), at: line.indexOf("|") - (/^(?:#+|-|>) /.exec(line)?.[0].length ?? 0) });

const ENTER_SPLITS = [
  ["B1 bold, the caret after a space", "Hello **big |world** there", "Hello **big**\n\n**world** there"],
  ["B2 bold, in a word", "Hello **wo|rld** there", "Hello **wo**\n\n**rld** there"],
  ["B2 a heading", "# Big **bold |title** here", "# Big **bold**\n\n**title** here"],
  ["B2 an item", "- an **item |text** z", "- an **item**\n- **text** z"],
  ["B2 a quote", "> a **quoted |text** z", "> a **quoted**\n>\n> **text** z"],
  ["B3 a colour", 'Hello <span style="color: red">big |world</span> there', 'Hello <span style="color: red">big</span>\n\n<span style="color: red">world</span> there'],
  ["B3 a highlight", "Hello <mark>big |world</mark> there", "Hello <mark>big</mark>\n\n<mark>world</mark> there"],
  ["B3 underline", "Hello <u>big |world</u> there", "Hello <u>big</u>\n\n<u>world</u> there"],
  ["B4 a link", "See [the |docs](https://e.com) now", "See [the](https://e.com)\n\n[docs](https://e.com) now"],
  ["B5 commented text", "See {==this |text==}{>>2026-11-16 20:51 | note<<} now", "See {==this==}{>>2026-11-16 20:51 | note<<}\n\ntext now"],
  ["B6 inline code", "Run `npm |test` now", "Run `npm`\n\n`test` now"],
  ["B7 a web address", "Go https://exa|mple.com/path now", "Go https://example.com/path\n\nnow"],
];

for (const [name, line, after] of ENTER_SPLITS) {
  test(`Enter inside a run keeps its formatting on both sides, ${name}: one entry, undo with the caret back, redo`, async () => {
    const { value, at } = caretIn(line), disk = `${value}\n\nEnd\n`, m = await page(disk, { 0: 30, 1: 24 });
    await openBlock(m, 0);
    await placeIn(m, at);
    const field = m.view.field.value();
    act(m, "mdb-enter");
    assert.equal(m.view.text, `${after}\n\nEnd\n`);
    const { start, end } = m.view.field.selection, rest = after.slice(after.lastIndexOf("\n") + 1).replace(/^(?:- |> )/, "");
    assert.deepEqual([start, end, m.view.field.value().slice(start)], [end, start, rest], "the caret at the start of the second block (a quote's second paragraph is in its field)");
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], [disk, field, { start: at, end: at }], "undo");
    act(m, "mdb-redo");
    assert.equal(m.view.text, `${after}\n\nEnd\n`, "redo");
    const again = m.view.field.selection;
    assert.deepEqual([again.start, again.end, m.view.field.value().slice(again.start)], [again.end, again.start, rest], "redo: the caret at the start of the second block");
    act(m, "mdb-undo");
    assert.equal(m.view.history.canUndo, false, "one entry");
  });
}

test("Enter with a selection inside a run deletes it as a key does, then splits; one reaching the end leaves the first half formatted (B8)", async () => {
  const m = await page("Hello **world** there\n\nHello **world** there\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 10, 12);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello **wo**\n\n**d** there\n\nHello **world** there\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world** there\n\nHello **world** there\n", { start: 10, end: 12 }], "one entry, the selection back");
  await openBlock(m, 1);
  await placeIn(m, 10, 21);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello **world** there\n\nHello **wo**\n");
  assert.ok(pendingOf(m), "an empty block below it");
});

test("Enter at a run's edge is unchanged: before and after a bold word", async () => {
  const m = await page("Hello **world** there\n", { 0: 24 });
  await openBlock(m, 0);
  await placeIn(m, 15);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello **world**\n\nthere\n");
  act(m, "mdb-undo");
  await placeIn(m, 6);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "Hello\n\n**world** there\n");
});

test("Shift+Enter in inline code closes the code before the break and opens it again after it (B9); in bold the break stays in the run", async () => {
  const m = await page("Run `npm test` now\n\nHello **big world** there\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 9);
  act(m, "mdb-shift-enter");
  assert.equal(m.view.text, "Run `npm`\\\n`test` now\n\nHello **big world** there\n");
  assert.deepEqual(m.view.field.selection, { start: 11, end: 11 }, "the caret after the break");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Run `npm test` now\n\nHello **big world** there\n", { start: 9, end: 9 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Run `npm`\\\n`test` now\n\nHello **big world** there\n", { start: 11, end: 11 }], "redo: the caret after the break");
  await openBlock(m, 1);
  await placeIn(m, 12);
  act(m, "mdb-shift-enter");
  assert.equal(m.view.text, "Run `npm`\\\n`test` now\n\nHello **big \\\nworld** there\n");
});

const JOINS = [
  ["B10 bold meeting bold", "Hello **big**", "**world** there", "Hello **bigworld** there", 11],
  ["B11 italic meeting italic", "Hello *big*", "*world* there", "Hello *bigworld* there", 10],
  ["B11 code meeting code", "Run `a`", "`b` now", "Run `ab` now", 6],
  ["B12 a star that showed", "Use a *", "star* here", "Use a \\*star* here", 8],
];

for (const [name, first, second, joined, seam] of JOINS) {
  test(`a join keeps every character's formatting, ${name}: by Backspace and by Delete, the caret at the seam, one entry each`, async () => {
    const disk = `${first}\n\n${second}\n`, m = await page(disk, { 0: 24, 1: 24 });
    await openBlock(m, 1, 0);
    act(m, "mdb-backspace-start");
    assert.deepEqual([m.view.text, ...editing(m)], [`${joined}\n`, keyAt(m, 0), joined, { start: seam, end: seam }], "Backspace");
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, ...editing(m)], [disk, keyAt(m, 1), second, { start: 0, end: 0 }], "undo: the caret at the block's start");
    act(m, "mdb-redo");
    assert.deepEqual([m.view.text, ...editing(m)], [`${joined}\n`, keyAt(m, 0), joined, { start: seam, end: seam }], "redo: the caret at the seam");
    act(m, "mdb-undo");
    await openBlock(m, 0, first.length);
    await fire_timers(m.cx, { ms: 100 });
    forwardDeleteAtEnd(m);
    assert.deepEqual([m.view.text, ...editing(m)], [`${joined}\n`, keyAt(m, 0), joined, { start: seam, end: seam }], "Delete");
    act(m, "mdb-undo");
    assert.equal(m.view.text, disk);
  });
}

test("a heading joined with a paragraph keeps both bold runs one", async () => {
  const m = await page("# Big **title**\n\n**more** text\n", { 0: 31, 1: 24 });
  await openBlock(m, 1, 0);
  act(m, "mdb-backspace-start");
  assert.equal(m.view.text, "# Big **titlemore** text\n");
});

test("Cmd+C copies the selection as markdown that stands alone: every mark opened and closed in it; a link part with its address; commented text without its comment; a caret copies nothing (B13)", async () => {
  const disk = "Hello **world** there\n\nSee [the docs](https://e.com) now\n\nSee {==this text==}{>>n<<} now\n\nHello **wor\nld** there\n";
  const m = await page(disk, { 0: 24, 1: 24, 2: 24, 3: 48 });
  const copied = async (i, start, end) => {
    await openBlock(m, i);
    await placeIn(m, start, end);
    const before = m.cx.clipboard.length;
    act(m, "mdb-copy");
    return m.cx.clipboard.length > before ? m.cx.clipboard.at(-1) : null;
  };
  assert.equal(await copied(0, 0, 10), "Hello **wo**");
  assert.equal(await copied(0, 9, 12), "**orl**");
  assert.equal(await copied(1, 9, 12), "[doc](https://e.com)");
  assert.equal(await copied(2, 9, 14), "is te");
  assert.equal(await copied(3, 9, 13), "**or\nl**", "a soft line break kept");
  assert.equal(await copied(0, 3, 3), null, "a caret: nothing");
  assert.equal(m.view.text, disk, "nothing changed");
});

test("Cmd+X copies as Cmd+C does and deletes the selection keeping what is left formatted, one entry whose undo selects it again (B14)", async () => {
  const m = await page("Hello **world** there\n", { 0: 24 });
  await openBlock(m, 0);
  await placeIn(m, 0, 10);
  act(m, "mdb-cut");
  assert.deepEqual([m.cx.clipboard.at(-1), m.view.text, m.view.field.value()], ["Hello **wo**", "**rld** there\n", "**rld** there"]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world** there\n", { start: 0, end: 10 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["**rld** there\n", "**rld** there", { start: 0, end: 0 }]);
});

test("Cmd+X in a field that shows its source cuts the source, one entry whose undo selects it again", async () => {
  const m = await page("Hello **world** there\n", { 0: 24 });
  const field = m.view.blockField(keyAt(m, 0)), set = field.set_value.bind(field);
  field.set_value = v => { if (v?.tokens?.length) throw new Error("token refused"); return set(v); };
  await openBlock(m, 0);
  await placeIn(m, 3);
  await placeIn(m, 0, 10);
  assert.equal(m.view.tokensOff, true);
  act(m, "mdb-cut");
  assert.deepEqual([m.cx.clipboard.at(-1), m.view.text], ["Hello **wo", "rld** there\n"]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world** there\n", { start: 0, end: 10 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["rld** there\n", { start: 0, end: 0 }]);
});

const pasteIn = (m, clip) => {
  m.cx.write_to_clipboard(clip);
  act(m, "mdb-paste");
};

test("pasted text keeps its own formatting and takes that of where it lands (B15); a mark the clipboard does not pair is pasted as the character it shows (B16)", async () => {
  const m = await page("Hello **world** there\n\nHello  there 2**3 is 8\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 10);
  pasteIn(m, "**b**");
  assert.deepEqual([m.view.text.split("\n")[0], drawnField(m)], ["Hello **wobrld** there", "Hello wobrld there"]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text.split("\n")[0], m.view.field.selection], ["Hello **world** there", { start: 10, end: 10 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text.split("\n")[0], m.view.field.selection], ["Hello **wobrld** there", { start: 11, end: 11 }], "redo: the caret after the pasted text");
  await openBlock(m, 1);
  await placeIn(m, 6);
  pasteIn(m, "**wo");
  assert.deepEqual([m.view.text.split("\n")[2], drawnField(m)], ["Hello \\*\\*wo there 2**3 is 8", "Hello **wo there 2**3 is 8"]);
});

test("a paste over a selection takes the first selected character's formatting, one entry whose undo selects it again", async () => {
  const m = await page("Hello **world** there\n", { 0: 24 });
  await openBlock(m, 0);
  await placeIn(m, 6, 15);
  pasteIn(m, "abc");
  const left = m.view.field.selection;
  assert.deepEqual([m.view.text, m.view.field.value().slice(0, left.end)], ["Hello **abc** there\n", "Hello **abc**"], "the caret after the pasted text");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **world** there\n", { start: 6, end: 15 }]);
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["Hello **abc** there\n", left], "redo: the caret where the paste left it");
});

test("one line pasted inside a written paragraph stays in it, even when it starts like a block (a list item, a quote, a heading)", async () => {
  const m = await page("Hello world there\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 6);
  pasteIn(m, "- b ");
  assert.equal(m.view.text, "Hello - b world there\n\nEnd\n");
  act(m, "mdb-undo");
  await openBlock(m, 0);
  await placeIn(m, 12);
  pasteIn(m, "> 2");
  assert.equal(m.view.text, "Hello world > 2there\n\nEnd\n");
});

test("a two-paragraph paste in a bold word splits it as Enter does, each half keeping its bold (B17)", async () => {
  const m = await page("Hello **big world** there\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 12);
  pasteIn(m, "one\n\ntwo");
  assert.equal(m.view.text, "Hello **big one**\n\n**twoworld** there\n\nEnd\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello **big world** there\n\nEnd\n", "one entry");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["Hello **big one**\n\n**twoworld** there\n\nEnd\n", keyAt(m, 1), "**twoworld** there", { start: 5, end: 5 }], "redo: the caret after the last pasted paragraph");
  act(m, "mdb-undo");
  await openBlock(m, 0);
  await placeIn(m, 12);
  pasteIn(m, "- a\n- b");
  assert.equal(m.view.text, "Hello **big**\n\n- a\n- b\n\n**world** there\n\nEnd\n", "lines that make blocks go between the halves");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "Hello **big world** there\n\nEnd\n", "one entry");
});

test("pasted lines that make blocks after a paragraph arrive as the blocks they write: a list, a rule, a fence with a blank line in it", async () => {
  const disk = "Hello **big world** there\n\nEnd\n", m = await page(disk, { 0: 24, 1: 24 });
  const pastedAt = async (i, at, clip) => {
    await openBlock(m, i);
    await placeIn(m, at);
    pasteIn(m, clip);
    const out = [m.view.text, parse(m.view.text).blocks.map(b => b.kind)];
    act(m, "mdb-undo");
    assert.equal(m.view.text, disk, `${JSON.stringify(clip)}: one entry`);
    return out;
  };
  assert.deepEqual(await pastedAt(0, 12, "Intro\n\n* a\n* b"), ["Hello **big Intro**\n\n* a\n* b**world** there\n\nEnd\n", ["paragraph", "item", "item", "paragraph"]]);
  assert.deepEqual(await pastedAt(0, 12, "Intro\n* a\n* b"), ["Hello **big Intro**\n* a\n* b**world** there\n\nEnd\n", ["paragraph", "item", "item", "paragraph"]]);
  assert.deepEqual(await pastedAt(0, 12, "Intro\n\n***"), ["Hello **big Intro**\n\n***\n\n**world** there\n\nEnd\n", ["paragraph", "hr", "paragraph", "paragraph"]]);
  assert.deepEqual(await pastedAt(1, 3, " Intro\n\n```\na*b\n\nc\n```"), ["Hello **big world** there\n\nEnd Intro\n\n```\na*b\n\nc\n```\n", ["paragraph", "paragraph", "code"]], "the last block of the file: the fence closes");
});

test("paragraphs pasted inside a web address: the first where typed text goes, the split after the address", async () => {
  const m = await page("Go https://example.com/path now\n\nEnd\n", { 0: 30, 1: 24 });
  await openBlock(m, 0);
  await placeIn(m, 14);
  pasteIn(m, "one\n\ntwo");
  assert.equal(m.view.text, "Go https://exaonemple.com/path\n\ntwo now\n\nEnd\n");
});

test("a paste into a block not written yet reads the clipboard alone; a copy from the editor pastes back as it showed", async () => {
  const m = await page("Intro\n", { 0: 24 });
  await clickAt(m, { x: X + 50, y: 28 + m.view.sums[1] + 40 });
  assert.ok(pendingOf(m));
  pasteIn(m, "**wo");
  assert.equal(m.view.text, "Intro\n\n\\*\\*wo\n");
  const n = await page("Hello **world** there\n\nEnd\n", { 0: 24, 1: 24 });
  await openBlock(n, 0);
  await placeIn(n, 0, 10);
  act(n, "mdb-copy");
  await openBlock(n, 1);
  await placeIn(n, 3);
  pasteIn(n, n.cx.clipboard.at(-1));
  assert.equal(n.view.text, "Hello **world** there\n\nEndHello **wo**\n");
  const s = await page("Hello **wor\nld** there\n\nEnd\n", { 0: 48, 1: 24 });
  await openBlock(s, 0);
  await placeIn(s, 9, 13);
  act(s, "mdb-copy");
  await openBlock(s, 1);
  await placeIn(s, 3);
  pasteIn(s, s.cx.clipboard.at(-1));
  assert.equal(s.view.text, "Hello **wor\nld** there\n\nEnd**or\nl**\n", "a soft line break copied and pasted back");
});

test("the List menu and /todo from a numbered item write one space after the marker, its sub-item moving left with it (B18, B19)", async () => {
  const m = await page("1. first\n   - sub\n\n10. ten\n    more\n", { 0: 24, 1: 24, 2: 24 });
  await openBlock(m, 0, 5);
  typed(m, " /todo");
  act(m, "mdb-enter");
  assert.equal(m.view.text, "- [ ] first \n  - sub\n\n10. ten\n    more\n");
  await openBlock(m, 2);
  await selectByMouse(m, 0, 3);
  barPress(m, "list");
  rowPress(m, "ul");
  assert.equal(m.view.text, "- [ ] first \n  - sub\n\n- ten\n  more\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "- [ ] first \n  - sub\n\n10. ten\n    more\n");
});

// A picked picture: the page holds the keyboard, its float stands over it, and its keys go to the root.
const ROW = "# Title\n\n![a](a.png) ![b](b.png) ![c](c.png)\n\nBye\n";
const STACK = "# Title\n\n![a](a.png)\n![b](b.png)\n![c](c.png)\n\nBye\n";
const AROUND = "# Title\n\nAbove\n\n![a](a.png) ![b](b.png) ![c](c.png)\n\nBelow\n";
async function picturedAll(disk, options = {}) {
  for (const name of ["b", "c"]) files.set(`${DIR}/${name}.png`, SHOT);
  return pictured(disk, options);
}
const pictureBox = (m, n, i = 1) => m.view.pictureOf(keyAt(m, i), m.view.data.get(keyAt(m, i)).pictureW).boxes[n];
// A point inside picture n of block i.
const onNth = (m, n, i = 1) => {
  const d = m.view.data.get(keyAt(m, i)), box = pictureBox(m, n, i);
  return { x: X + d.depth * INDENT + box.x + 5, y: topOf(m, i) + d.space + box.y + 5 };
};
const pickedNow = m => (m.view.picked ? [m.view.picked.key, m.view.picked.index] : null);
const floatOf = m => find(m.tree(), "md-picture");
const ringsOf = (m, t = m.tree()) => all(t, n => /-picked$/.test(n.id ?? "")).map(n => n.id);
const floatButtons = m => all(must(m.tree(), "md-picture"), n => /^md-picture-/.test(n.id ?? "") && n.id !== "md-picture-address").map(n => n.id.slice("md-picture-".length));
const pictureButton = (m, name) => fire(must(m.tree(), `md-picture-${name}`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
const rightClickAt = (m, p) => fire(must(m.tree(), "md-viewport"), "on_mouse_down:right", press(p, { button: "right" }), m.cx);
async function cmdClickAt(m, p) {
  const cmd = { modifiers: { ...MODS, platform: true } };
  down(m, p, cmd);
  up(m, p, cmd);
  await flush();
}
const floatTop = m => must(m.tree(), "md-picture").style.top;
const pictureTop = (m, n, i = 1) => topOf(m, i) + m.view.data.get(keyAt(m, i)).space + pictureBox(m, n, i).y;
async function changeTo(m, answer) {
  dialogShows(answer);
  pictureButton(m, "change");
  await flush();
  await polled(m);
}

test("the picture's float: over its top edge; under its bottom edge at the top of the pane; as low as the pane keeps it for one taller than the pane; inside a narrow pane", async () => {
  const m = await picturedAll(ROW);
  await clickAt(m, onNth(m, 2));
  const size = must(m.tree(), "md-picture").style;
  assert.equal(floatTop(m), pictureTop(m, 2) - BAR.gap - size.h, "over");
  assert.equal(size.left, X + pictureBox(m, 2).x);
  viewportOf(m, 200, 600);
  const narrow = must(m.tree(), "md-picture").style;
  assert.ok(narrow.left >= BAR.margin && narrow.left + narrow.w <= 200 - BAR.margin, `${narrow.left} + ${narrow.w}`);
  const first = await pictured("![x](a.png)\n\nBye\n");
  await clickAt(first, onPicture(first, 10, 0));
  assert.equal(floatTop(first), pictureTop(first, 0, 0) + 30 + BAR.gap, "under, with no room above");
  const tall = await pictured("![x](a.png)\n\nBye\n", { bytes: png(400, 2000) });
  await clickAt(tall, onPicture(tall, 10, 0));
  assert.equal(floatTop(tall), 600 - BAR.margin - must(tall.tree(), "md-picture").style.h, "as low as the pane keeps it");
});

test("the picture's float follows the page as it scrolls and goes when the picture leaves the pane; Page Down and the arrows that scroll keep the pick", async () => {
  const m = await picturedAll(ROW);
  viewportOf(m, 900, 200);
  await heights(m, { 0: 100, 1: 8 + 30, 2: 300 });
  await clickAt(m, onNth(m, 1));
  const before = floatTop(m);
  m.view.scrollTo(40, m.cx);
  assert.equal(floatTop(m), before - 40);
  rootKey(m, "pagedown");
  assert.deepEqual([m.view.offset > 40, pickedNow(m), floatOf(m)], [true, [keyAt(m, 1), 1], null], "scrolled off: picked, no float");
  rootKey(m, "home");
  assert.deepEqual([m.view.offset, pickedNow(m), Boolean(floatOf(m))], [0, [keyAt(m, 1), 1], true]);
});

test("Change: a dialog for one picture, opened in the picture's folder; the file chosen replaces the address, linked where it is or copied into images/, alt, title and link kept; Cmd+Z puts it back, picked", async () => {
  files.set(`${DIR}/b.png`, OTHER);
  files.set(`${DESKTOP}/shot 1.png`, OTHER);
  const doc = '# Title\n\n[![My chart](a.png "t")](https://e.com/page)\n\nBye\n';
  const m = await pictured(doc), key = keyAt(m, 1);
  await clickAt(m, onPicture(m));
  await changeTo(m, chosen(`${DIR}/b.png`));
  const [sh] = ran("sh");
  assert.equal(sh.args.at(-1), DIR, "opens where the picture is");
  assert.ok(sh.args.some(a => a.includes('"Change the picture"')) && !sh.args.some(a => a.includes("multiple selections")));
  assert.equal(m.view.text, '# Title\n\n[![My chart](b.png "t")](https://e.com/page)\n\nBye\n');
  assert.deepEqual([pickedNow(m), m.view.history.entries.length, ran("cp")], [[key, 0], 1, []]);
  await flush();
  assert.equal(imageOf(m.tree(), picsOf(m)).path, cached(OTHER), "it loads");
  await changeTo(m, chosen(`${DESKTOP}/shot 1.png`));
  assert.equal(m.view.text, '# Title\n\n[![My chart](images/shot-1.png "t")](https://e.com/page)\n\nBye\n');
  assert.deepEqual(ran("cp").map(c => c.args), [[`${DESKTOP}/shot 1.png`, `${DIR}/images/shot-1.png`]]);
  rootKey(m, "cmd-z");
  assert.equal(m.view.text, '# Title\n\n[![My chart](b.png "t")](https://e.com/page)\n\nBye\n');
  assert.deepEqual([pickedNow(m), m.view.activeKey], [[key, 0], null], "the old address back, picked");
});

test("Change: an alt text that is the old file's name follows the new file; Cancel writes nothing; without osascript it opens the address box", async () => {
  files.set(`${DESKTOP}/new shot.png`, OTHER);
  const doc = "# Title\n\n![a](a.png)\n\nBye\n";
  const m = await pictured(doc);
  await clickAt(m, onPicture(m));
  await changeTo(m, CANCELLED);
  assert.deepEqual([m.view.text, calls.notify, pickedNow(m)], [doc, [], [keyAt(m, 1), 0]]);
  await changeTo(m, chosen(`${DESKTOP}/new shot.png`));
  assert.equal(m.view.text, "# Title\n\n![new shot](images/new-shot.png)\n\nBye\n");
  noDialog();
  pictureButton(m, "change");
  await flush();
  assert.ok(find(m.tree(), "md-picture-box"));
  assert.deepEqual([m.view.addressField.value(), m.view.addressField.selection, m.view.addressField.focused], ["images/new-shot.png", { start: 0, end: 19 }, true]);
});

test("Change: an answer that comes after the picture changed writes nothing and says so; a second Change while the dialog is open does nothing", async () => {
  files.set(`${DIR}/b.png`, OTHER);
  const held = dialogHeld();
  const m = await pictured();
  await clickAt(m, onPicture(m));
  pictureButton(m, "change");
  await flush();
  pictureButton(m, "change");
  await flush();
  assert.equal(ran("sh").length, 1, "one dialog");
  const theirs = PICDOC.replace("a.png", "c.png");
  state.disk.set(FILE, theirs);
  await m.touch([FILE]);
  held.answer(chosen(`${DIR}/b.png`));
  await polled(m);
  assert.equal(m.view.text, theirs);
  assert.deepEqual(calls.notify.map(n => n.title), ["The picture changed meanwhile, so it wasn't replaced"]);
});

test("Alt text: the float becomes a box holding the alt, all selected; Enter writes what was typed so that both readers give it back, as one Cmd+Z; the float comes back", async () => {
  const m = await pictured(), key = keyAt(m, 1);
  await clickAt(m, onPicture(m));
  pictureButton(m, "alt");
  const box = must(m.tree(), "md-picture-box");
  assert.equal(floatOf(m), null);
  assert.deepEqual([box.style.key_context, box.style.w, box.style.h], [NOTE, LINK_BOX.w, LINK_BOX.h]);
  assert.equal(all(box, n => n.kind === "input")[0].state, m.view.altField);
  assert.deepEqual([m.view.altField.value(), m.view.altField.selection, m.view.altField.focused], ["x", { start: 0, end: 1 }, true]);
  const alt = "[b] c\\d *e* f_g_ `h`";
  m.view.altField.set_value(alt);
  act(m, "mdb-note-save");
  const source = m.view.text.split("\n")[2];
  assert.deepEqual([picturesOf(source)[0].alt, parseInline(source).spans.find(sp => sp.kind === "image").alt], [alt, alt]);
  assert.deepEqual([pickedNow(m), Boolean(floatOf(m)), find(m.tree(), "md-picture-box"), m.view.history.entries.length], [[key, 0], true, null, 1]);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], [PICDOC, [key, 0]]);
});

test("Alt text: unchanged writes nothing, empty writes ![](…); Escape goes back to the float, and a press outside closes box and float, writing nothing", async () => {
  const m = await pictured(), key = keyAt(m, 1);
  await clickAt(m, onPicture(m));
  pictureButton(m, "alt");
  act(m, "mdb-note-save");
  assert.deepEqual([m.view.text, m.view.history.entries.length, Boolean(floatOf(m))], [PICDOC, 0, true]);
  pictureButton(m, "alt");
  m.view.altField.set_value("other");
  act(m, "mdb-note-cancel");
  assert.deepEqual([m.view.text, Boolean(floatOf(m)), pickedNow(m), m.view.handle.focused], [PICDOC, true, [key, 0], true]);
  pictureButton(m, "alt");
  m.view.altField.set_value("other");
  fire(must(m.tree(), "md-picture-box"), "on_mouse_down_out", press({ x: 5, y: 5 }), m.cx);
  assert.deepEqual([m.view.text, floatOf(m), m.view.picked], [PICDOC, null, null]);
  await clickAt(m, onPicture(m));
  pictureButton(m, "alt");
  m.view.altField.set_value("");
  m.view.altField.submit(m.cx);
  assert.equal(m.view.text, "# Title\n\n![](a.png)\n\nBye\n");
});

test("the alt text and address boxes keep the keys typed into them: the page neither scrolls, undoes nor opens a block, so a space reaches the field", async () => {
  noDialog();
  const m = await picturedAll(ROW), key = keyAt(m, 1);
  viewportOf(m, 900, 200);
  await heights(m, { 0: 100, 1: 8 + 30, 2: 300 });
  await clickAt(m, onNth(m, 1));
  pictureButton(m, "alt");
  m.view.altField.set_value("b2");
  act(m, "mdb-note-save");
  for (const button of ["alt", "change"]) {
    pictureButton(m, button);
    await flush();
    const stopped = m.cx.stopped, text = m.view.text;
    for (const k of ["space", "shift-space", "up", "down", "pageup", "pagedown", "home", "end", "cmd-z", "enter", "backspace", "left"]) rootKey(m, k);
    const open = [m.cx.stopped - stopped, m.view.offset, m.view.text, m.view.activeKey, pickedNow(m), Boolean(find(m.tree(), "md-picture-box"))];
    assert.deepEqual(open, [0, 0, text, null, [key, 1], true], button);
    act(m, "mdb-note-cancel");
  }
});

test("presses on the alt text box go no further, a right-press too, so the box stays open with what was typed", async () => {
  const m = await pictured(), key = keyAt(m, 1);
  await clickAt(m, onPicture(m));
  pictureButton(m, "alt");
  m.view.altField.set_value("typed");
  const stopped = m.cx.stopped, box = must(m.tree(), "md-picture-box");
  fire(box, "on_mouse_down:left", press({ x: 2, y: 2 }), m.cx);
  fire(box, "on_mouse_down:right", press({ x: 2, y: 2 }, { button: "right" }), m.cx);
  fire(box, "on_mouse_up:left", press({ x: 2, y: 2 }), m.cx);
  assert.equal(m.cx.stopped - stopped, 3, "none of them reaches the page");
  assert.deepEqual([pickedNow(m), m.view.picked.box, m.view.altField.value()], [[key, 0], "alt", "typed"]);
});

test("Image writes a file's name as an alt text that reads back as that name: my_shot [1]", async () => {
  files.set(`${DIR}/my_shot [1].png`, SHOT);
  dialogShows(chosen(`${DIR}/my_shot [1].png`));
  const m = await page(THREE, { 0: 24, 1: 38, 2: 38 });
  await emptied(m, 1);
  await pickImage(m);
  const source = "![my\\_shot \\[1\\]](<my_shot [1].png>)";
  assert.equal(m.view.text, `Intro\n\n${source}\n\nOutro\n`);
  assert.deepEqual([picturesOf(source)[0].alt, parseInline(source).spans.find(sp => sp.kind === "image").alt], ["my_shot [1]", "my_shot [1]"]);
});

test("the address box: an address with a space is written in <…>, one with parentheses as %28 and %29, and both are drawn; an empty one writes nothing", async () => {
  files.set(`${DIR}/my pic.png`, OTHER);
  files.set(`${DIR}/a(1).png`, png(42, 32));
  noDialog();
  const m = await pictured(), key = keyAt(m, 1);
  await clickAt(m, onPicture(m));
  for (const [typed, written, bytes] of [["  my pic.png ", "<my pic.png>", OTHER], ["a(1).png", "a%281%29.png", png(42, 32)]]) {
    pictureButton(m, "change");
    await flush();
    m.view.addressField.set_value(typed);
    act(m, "mdb-note-save");
    await flush();
    assert.equal(m.view.text, `# Title\n\n![x](${written})\n\nBye\n`);
    assert.deepEqual(pickedNow(m), [key, 0]);
    assert.equal(imageOf(m.tree(), picsOf(m)).path, cached(bytes), typed);
  }
  pictureButton(m, "change");
  await flush();
  m.view.addressField.set_value("   ");
  act(m, "mdb-note-save");
  assert.deepEqual([m.view.text, m.view.history.entries.length], ["# Title\n\n![x](a%281%29.png)\n\nBye\n", 2]);
});

test("Copy address: a file's full path, an https address as written; the button shows a check and 'Copied' until the float closes", async () => {
  serveDownloads(png(80, 20));
  const m = await pictured("# Title\n\n![x](a.png) ![w](https://e.com/w.png)\n\nBye\n");
  await clickAt(m, onNth(m, 0));
  pictureButton(m, "copy");
  const copy = must(m.tree(), "md-picture-copy");
  assert.deepEqual([m.cx.clipboard.at(-1), copy.style.tooltip, iconOf(copy).path], [`${DIR}/a.png`, "Copied", icon("check")]);
  rootKey(m, "escape");
  await clickAt(m, onNth(m, 1));
  const again = must(m.tree(), "md-picture-copy");
  assert.deepEqual([again.style.tooltip, iconOf(again).path], ["Copy address", icon("copy")]);
  pictureButton(m, "copy");
  assert.equal(m.cx.clipboard.at(-1), "https://e.com/w.png");
});

test("Open: a file in the computer's default app, a failure naming it; an https address in the browser; a data: picture has no file to open", async () => {
  serveDownloads(png(80, 20));
  const m = await pictured("# Title\n\n![x](a.png) ![w](https://e.com/w.png) ![d](data:image/png;base64,AAAA)\n\nBye\n");
  await clickAt(m, onNth(m, 0));
  pictureButton(m, "open");
  await flush();
  assert.deepEqual(calls.exec.filter(c => c.command === "open").map(c => c.args), [[`${DIR}/a.png`]]);
  state.exec = async () => ({ code: 1, stdout: "", stderr: "" });
  pictureButton(m, "open");
  await flush();
  assert.deepEqual(calls.notify.map(n => n.title), ["Can't open a.png"]);
  await clickAt(m, onNth(m, 1));
  pictureButton(m, "open");
  assert.deepEqual(m.cx.opened, ["https://e.com/w.png"]);
  await clickAt(m, onNth(m, 2));
  pictureButton(m, "open");
  assert.equal(calls.notify.at(-1).title, "This picture has no file to open");
});

test("a right-click on a picture while blocks are selected lets the selection go: Backspace deletes the picture, not the blocks", async () => {
  const m = await picturedAll(ROW), key = keyAt(m, 1);
  m.view.setSel({ from: keyAt(m, 0), to: keyAt(m, 0) }, m.cx);
  assert.ok(m.view.sel, "the heading is selected");
  rightClickAt(m, onNth(m, 1));
  assert.deepEqual([m.view.sel, pickedNow(m)], [null, [key, 1]]);
  rootKey(m, "backspace");
  assert.equal(m.view.text, "# Title\n\n![a](a.png) ![c](c.png)\n\nBye\n");
});

test("Delete: one of three on a line goes with its space and the one before it is picked; one alone on its line goes with its line; Cmd+Z brings each back, picked", async () => {
  const m = await picturedAll(ROW), key = keyAt(m, 1);
  await clickAt(m, onNth(m, 1));
  pictureButton(m, "delete");
  assert.deepEqual([m.view.text, pickedNow(m), m.view.history.entries.length], ["# Title\n\n![a](a.png) ![c](c.png)\n\nBye\n", [key, 0], 1]);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], [ROW, [key, 1]]);
  rootKey(m, "cmd-shift-z");
  assert.equal(m.view.text, "# Title\n\n![a](a.png) ![c](c.png)\n\nBye\n");
  reset();
  const s = await picturedAll(STACK), stacked = keyAt(s, 1);
  await clickAt(s, onNth(s, 2));
  rootKey(s, "backspace");
  assert.deepEqual([s.view.text, pickedNow(s)], ["# Title\n\n![a](a.png)\n![b](b.png)\n\nBye\n", [stacked, 1]]);
  rootKey(s, "delete");
  assert.deepEqual([s.view.text, pickedNow(s)], ["# Title\n\n![a](a.png)\n\nBye\n", [stacked, 0]]);
  rootKey(s, "backspace");
  assert.deepEqual([s.view.text, s.view.picked, s.view.activeKey, s.view.handle.focused], ["# Title\n\nBye\n", null, null, true], "the only one takes its paragraph");
  rootKey(s, "cmd-z");
  assert.deepEqual([s.view.text, pickedNow(s)], ["# Title\n\n![a](a.png)\n\nBye\n", [keyAt(s, 1), 0]]);
});

test("Delete: a linked picture goes with its link and the one after it is picked; in a list item the item keeps its other picture", async () => {
  const m = await picturedAll("# Title\n\n[![x](a.png)](https://e.com/page) ![b](b.png)\n\nBye\n");
  await clickAt(m, onNth(m, 0));
  rootKey(m, "delete");
  assert.deepEqual([m.view.text, pickedNow(m)], ["# Title\n\n![b](b.png)\n\nBye\n", [keyAt(m, 1), 0]]);
  reset();
  const item = await picturedAll("- item\n\n  ![a](a.png)\n  ![b](b.png)\n\nEnd\n");
  await clickAt(item, onNth(item, 1));
  rootKey(item, "backspace");
  assert.deepEqual([item.view.text, pickedNow(item)], ["- item\n\n  ![a](a.png)\n\nEnd\n", [keyAt(item, 1), 0]]);
  rootKey(item, "cmd-z");
  assert.deepEqual([item.view.text, pickedNow(item)], ["- item\n\n  ![a](a.png)\n  ![b](b.png)\n\nEnd\n", [keyAt(item, 1), 1]]);
});

test("keys with a picture picked: Left and Right walk the pictures and leave at both ends, Up and Down at once, Escape lets it go, a letter does nothing", async () => {
  const m = await picturedAll(AROUND), key = keyAt(m, 2), pick = n => clickAt(m, onNth(m, n, 2));
  await pick(1);
  rootKey(m, "right");
  assert.deepEqual(pickedNow(m), [key, 2]);
  rootKey(m, "right");
  assert.deepEqual([m.view.picked, ...editing(m)], [null, keyAt(m, 3), "Below", { start: 0, end: 0 }], "past the last: the block after, at its start");
  escape(m);
  await pick(1);
  rootKey(m, "left");
  assert.deepEqual(pickedNow(m), [key, 0]);
  rootKey(m, "left");
  assert.deepEqual([m.view.picked, ...editing(m)], [null, keyAt(m, 1), "Above", { start: 5, end: 5 }], "past the first: the block before, at its end");
  escape(m);
  await pick(1);
  rootKey(m, "up");
  assert.deepEqual(editing(m), [keyAt(m, 1), "Above", { start: 5, end: 5 }]);
  escape(m);
  await pick(1);
  rootKey(m, "down");
  assert.deepEqual(editing(m), [keyAt(m, 3), "Below", { start: 0, end: 0 }]);
  escape(m);
  await pick(1);
  rootKey(m, "x");
  assert.deepEqual([m.view.text, pickedNow(m)], [AROUND, [key, 1]]);
  rootKey(m, "escape");
  assert.deepEqual([m.view.picked, floatOf(m), m.view.activeKey], [null, null, null]);
});

test("Enter with a picture picked opens a new empty paragraph below its paragraph, being edited; Cmd+Z there goes back to the picture", async () => {
  const m = await picturedAll(AROUND), key = keyAt(m, 2);
  await clickAt(m, onNth(m, 1, 2));
  rootKey(m, "enter");
  assert.ok(pendingOf(m));
  assert.equal(m.view.blocks[3].key, m.view.activeKey);
  assert.equal(m.view.picked, null);
  typed(m, "x");
  assert.equal(m.view.text, "# Title\n\nAbove\n\n![a](a.png) ![b](b.png) ![c](c.png)\n\nx\n\nBelow\n");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.activeKey, pickedNow(m)], [AROUND, null, [key, 1]]);
  await clickAt(m, onNth(m, 1, 2));
  rootKey(m, "enter");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.activeKey, pickedNow(m)], [AROUND, null, [key, 1]], "nothing typed: back to the picture");
});

test("never the source: Down from the paragraph above picks the first picture, Up from the one below the last, Backspace and Delete at their edges pick and join nothing", async () => {
  const m = await picturedAll(AROUND), key = keyAt(m, 2);
  await openBlock(m, 1, 0);
  act(m, "mdb-down");
  assert.deepEqual([m.view.activeKey, pickedNow(m)], [null, [key, 0]]);
  await openBlock(m, 3, 0);
  act(m, "mdb-up");
  assert.deepEqual([m.view.activeKey, pickedNow(m)], [null, [key, 2]]);
  await openBlock(m, 3, 0);
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, m.view.activeKey, pickedNow(m)], [AROUND, null, [key, 2]], "the last picked, nothing joined");
  await openBlock(m, 1, 5);
  forwardDeleteAtEnd(m);
  assert.deepEqual([m.view.text, m.view.activeKey, pickedNow(m)], [AROUND, null, [key, 0]]);
});

test("never the source: Page Down landing on a paragraph of pictures picks one there; an undo landing in it picks the picture", async () => {
  const m = await picturedAll(AROUND), key = keyAt(m, 2);
  viewportOf(m, 900, 100);
  await openBlock(m, 1, 0);
  act(m, "mdb-pagedown");
  assert.deepEqual([m.view.activeKey, pickedNow(m)], [null, [key, 0]]);
  await openBlock(m, 3, 5);
  typed(m, "!");
  escape(m);
  await clickAt(m, onNth(m, 2, 2));
  rootKey(m, "backspace");
  rootKey(m, "escape");
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], ["# Title\n\nAbove\n\n![a](a.png) ![b](b.png) ![c](c.png)\n\nBelow!\n", [key, 2]]);
});

test("never the source: ![a](a.png) typed into an empty paragraph is drawn as a picture once left; Enter at its end draws it and opens a paragraph below", async () => {
  const m = await pictured("# Title\n\nBye\n");
  await openBlock(m, 1, 3);
  act(m, "mdb-enter");
  typed(m, "![a](a.png)");
  escape(m);
  await flush();
  const key = keyAt(m, 2);
  assert.deepEqual([m.view.text, m.view.blockByKey(key).image, m.view.activeKey, m.view.picked], ["# Title\n\nBye\n\n![a](a.png)\n", true, null, null]);
  assert.equal(imageOf(m.tree(), `md-pictures-${key}`).path, cached(SHOT));
  await openBlock(m, 1, 3);
  act(m, "mdb-enter");
  typed(m, "![b](a.png)");
  act(m, "mdb-enter");
  await flush();
  assert.equal(m.view.text, "# Title\n\nBye\n\n![b](a.png)\n\n![a](a.png)\n");
  assert.ok(pendingOf(m), "a new paragraph below, being edited");
  assert.deepEqual([m.view.doc.blocks[2].image, m.view.blocks[3].key], [true, m.view.activeKey]);
  assert.ok(imageOf(m.tree(), `md-pictures-${keyAt(m, 2)}`), "drawn");
});

test("a file that cannot be edited: a click picks a picture, its float has Copy address, Open and Open link only, and no key changes the file", async () => {
  const m = await pictured(LINKED);
  m.view.locked = "Read-only: unusual characters";
  await clickAt(m, onPicture(m));
  assert.deepEqual(floatButtons(m), ["copy", "open", "link"]);
  for (const key of ["backspace", "delete", "enter"]) rootKey(m, key);
  assert.deepEqual([m.view.text, pickedNow(m), m.view.activeKey], [LINKED, [keyAt(m, 1), 0], null]);
});

test("Cmd+E lets a picked picture go; the Markdown view still shows its source", async () => {
  const m = await pictured();
  await clickAt(m, onPicture(m));
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, m.view.picked, m.view.source.value()], ["markdown", null, PICDOC]);
});

test("Cmd+C and Cmd+X of a picked picture of a paragraph of pictures: its markdown as written, its link around it; Cmd+X deletes it as Delete does, one entry", async () => {
  const doc = "# Title\n\n![a](a.png) [![b](b.png)](https://e.com)\n\nBye\n";
  const m = await picturedAll(doc), key = keyAt(m, 1);
  await clickAt(m, onNth(m, 0));
  rootKey(m, "cmd-c");
  assert.deepEqual([m.cx.read_from_clipboard(), m.view.text, pickedNow(m)], ["![a](a.png)", doc, [key, 0]]);
  await clickAt(m, onNth(m, 1));
  rootKey(m, "cmd-c");
  assert.equal(m.cx.read_from_clipboard(), "[![b](b.png)](https://e.com)", "with its link");
  rootKey(m, "cmd-x");
  assert.deepEqual([m.cx.read_from_clipboard(), m.view.text, pickedNow(m), m.view.history.entries.length], ["[![b](b.png)](https://e.com)", "# Title\n\n![a](a.png)\n\nBye\n", [key, 0], 1]);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], [doc, [key, 1]]);
  m.view.locked = "Read-only: unusual characters";
  rootKey(m, "cmd-x");
  assert.deepEqual([m.view.text, m.cx.read_from_clipboard()], [doc, "[![b](b.png)](https://e.com)"], "a file that cannot be edited: copied, not deleted");
});

test("a picture copied from a paragraph of pictures and pasted into a line of text is a picture there, drawn as its icon; pasted alone into a new paragraph it makes a paragraph of pictures", async () => {
  const m = await picturedAll("# Title\n\n![a](a.png) ![b](b.png)\n\nBye\n");
  await clickAt(m, onNth(m, 1));
  rootKey(m, "cmd-c");
  await openBlock(m, 2, 3);
  m.view.field.type(" ", m.cx);
  act(m, "mdb-paste");
  assert.equal(m.view.text, "# Title\n\n![a](a.png) ![b](b.png)\n\nBye ![b](b.png)\n");
  assert.equal(drawnText(m.view.field), "Bye b");
  act(m, "mdb-enter");
  act(m, "mdb-paste");
  escape(m);
  await flush();
  assert.deepEqual([m.view.text, m.view.doc.blocks[3].image], ["# Title\n\n![a](a.png) ![b](b.png)\n\nBye ![b](b.png)\n\n![b](b.png)\n", true]);
});

// A paragraph with a picture in its line of text, between two others.
const PIC_LINE = 'Intro\n\nSee ![a cat](cat.png "T") here\n\nOther\n';
const inText = (disk = PIC_LINE) => page(disk, { 0: 24, 1: 24, 2: 38 });
const pictureAddressOf = m => textOf(must(m.tree(), "md-picture-address")).trim();
const literally = s => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// What the field draws never holds a picture's marks, its address, nor an <img> tag's name and attributes.
const assertNoPictureSource = (m, address, why) => assert.doesNotMatch(drawnText(m.view.field), new RegExp(`!\\[|\\]\\(|<img|alt=|${literally(address)}`), why);

test("a press on a picture's icon or its alt text in a line of text picks it: its whole source selected, its float over the pressed token with its address; a second press puts the caret in its alt text; Escape and a press elsewhere close the float", async () => {
  const m = await inText(), key = keyAt(m, 1), advance = STYLES.p.size * 0.47;
  await clickToken(m, 1, tokenShowing(m, 1, "a "), { share: 0.1 });
  const t = m.tree(), float = must(t, "md-picture");
  assert.deepEqual([m.view.activeKey, m.view.field.selection, barOf(m)], [key, { start: 4, end: 25 }, null], "the whole picture, its float and not the bar");
  assert.deepEqual([pictureAddressOf(m), must(t, "md-picture-address").style.tooltip], ["cat.png", "cat.png"]);
  assert.deepEqual(floatButtons(m), ["comment", "change", "alt", "copy", "open", "delete"]);
  assert.deepEqual([float.style.top + float.style.h + BAR.gap, float.style.left], [fieldOrigin(m, 1).y, fieldOrigin(m, 1).x + 4 * advance], "over the pressed token, at the picture's start");
  assert.equal(drawnText(m.view.field), "See a cat here");
  assertNoPictureSource(m, "cat.png", "picked");
  audit(t);
  await pressIn(m, 1, 0);
  assert.deepEqual([floatOf(m), m.view.field.selection], [null, { start: 0, end: 0 }], "a press elsewhere");
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  assert.deepEqual([m.view.field.selection, Boolean(floatOf(m))], [{ start: 4, end: 25 }, true], "a press on its alt text picks it too");
  await clickToken(m, 1, tokenShowing(m, 1, "c"), { share: 1 });
  assert.deepEqual([m.view.field.selection, Boolean(floatOf(m))], [{ start: 9, end: 9 }, true], "a second press: the caret in its alt text, the float staying");
  m.view.field.type("o", m.cx);
  assert.deepEqual([m.view.text, Boolean(floatOf(m))], ['Intro\n\nSee ![a coat](cat.png "T") here\n\nOther\n', true], "typed into its alt text");
  assertNoPictureSource(m, "cat.png", "the caret in its alt text");
  escape(m);
  assert.deepEqual([floatOf(m), m.view.activeKey], [null, key], "Escape closes the float first");
});

test("the same for a picture with no alt text (its icon alone), a reference picture and an <img> tag: a press picks it whole with its float; a second press leaves a caret, the float staying", async () => {
  for (const [line, end] of [["![](cat.png)", 16], ["![a cat][cat]", 17], ['<img src="cat.png" alt="a cat">', 35]]) {
    reset();
    const m = await inText(`Intro\n\nSee ${line} here\n\nOther\n\n[cat]: cat.png\n`);
    await clickToken(m, 1, tokenAt(m, 1, 4), { share: 0.1 });
    assert.deepEqual([m.view.field.selection, pictureAddressOf(m), barOf(m)], [{ start: 4, end }, "cat.png", null], line);
    assertNoPictureSource(m, "cat.png", line);
    await clickToken(m, 1, tokenAt(m, 1, 4), { share: 0.1 });
    assert.deepEqual([m.view.field.selection.start === m.view.field.selection.end, Boolean(floatOf(m))], [true, true], `${line}: a second press`);
    await pressIn(m, 1, 0);
    assert.equal(floatOf(m), null, `${line}: a press elsewhere`);
  }
});

test("a picture inside a link is picked rather than the link, its float has Open link; Cmd+press opens the link, and on a picture with no link it is a press", async () => {
  const m = await inText("Intro\n\nSee [![a cat](cat.png)](https://e.com/page) here\n\nOther\n"), CMD = { ...NO_MODS, platform: true };
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  assert.deepEqual([m.view.field.selection, popoverOf(m), pictureAddressOf(m)], [{ start: 4, end: 43 }, null, "cat.png"]);
  assert.deepEqual(floatButtons(m), ["comment", "change", "alt", "copy", "open", "link", "delete"]);
  pictureButton(m, "link");
  assert.deepEqual(m.cx.opened, ["https://e.com/page"]);
  assertNoPictureSource(m, "https://e.com/page", "picked in its link");
  for (const [label, share] of [["a ", 0.05], ["cat", 1]]) {
    await pressIn(m, 1, 0);
    await clickToken(m, 1, tokenShowing(m, 1, label), { share });
    assert.deepEqual([popoverOf(m), Boolean(floatOf(m))], [null, true], `a press on the link's marks at the edge of ${label}`);
  }
  await pressIn(m, 1, 0);
  await clickToken(m, 1, tokenShowing(m, 1, "cat"), { modifiers: CMD });
  assert.equal(m.cx.opened.length, 2, "Cmd+press");
  reset();
  const plain = await inText();
  await clickToken(plain, 1, tokenShowing(plain, 1, "cat"), { modifiers: CMD });
  assert.deepEqual([plain.cx.opened, plain.view.field.selection, Boolean(floatOf(plain))], [[], { start: 4, end: 25 }, true], "no link: picked");
});

test("a right-click on a picture's token in a line of text picks it and shows its float, not the format bar, in the block being edited or another", async () => {
  const m = await inText(), key = keyAt(m, 1);
  const rightClick = async () => {
    fire(must(m.tree(), `md-field-${key}`), "on_mouse_up:right", press({ x: X + 50, y: topOf(m, 1) + 10 }, { button: "right" }), m.cx);
    await flush();
  };
  m.view.blockField(key).select(10);
  await rightClick();
  assert.deepEqual([m.view.activeKey, m.view.field.selection, Boolean(floatOf(m)), barOf(m)], [key, { start: 4, end: 25 }, true, null], "a block not being edited");
  await pressIn(m, 1, 0);
  m.view.field.select(4);
  await rightClick();
  assert.deepEqual([m.view.field.selection, Boolean(floatOf(m)), barOf(m)], [{ start: 4, end: 25 }, true, null], "the caret at its edge");
  m.view.field.select(26, 30);
  await rightClick();
  assert.deepEqual([floatOf(m), Boolean(barOf(m))], [null, true], "text beside it: the bar");
});

test("Change on a picture in text: the file chosen replaces its address, its title kept and an alt text that was the old file's name following; a reference picture is written inline, its definition left; Cmd+Z puts back the text and the selection", async () => {
  files.set(`${DESKTOP}/new shot.png`, OTHER);
  files.set(`${DIR}/b2.png`, OTHER);
  const doc = 'Intro\n\nSee ![cat](cat.png "T") and ![the b][pic] here\n\nOther\n\n[pic]: b.png "B"\n';
  const m = await inText(doc);
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  await changeTo(m, chosen(`${DESKTOP}/new shot.png`));
  const [sh] = ran("sh");
  assert.equal(sh.args.at(-1), DIR, "opens where the picture is");
  const changed = doc.replace('![cat](cat.png "T")', '![new shot](images/new-shot.png "T")');
  assert.deepEqual([m.view.text, m.view.field.selection, Boolean(floatOf(m)), m.view.history.entries.length], [changed, { start: 4, end: 40 }, true, 1]);
  assert.equal(m.view.field.focused, true, "the field has the keyboard back once the dialog closes");
  assertNoPictureSource(m, "images/new-shot.png", "after Change");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 4, end: 23 }]);
  await clickToken(m, 1, tokenShowing(m, 1, "b"));
  await changeTo(m, chosen(`${DIR}/b2.png`));
  const inline = doc.replace("![the b][pic]", '![the b](b2.png "B")');
  assert.equal(m.view.text, inline, "inline for that picture, its definition left");
  await changeTo(m, CANCELLED);
  assert.equal(m.view.text, inline, "Cancel writes nothing");
});

test("Change on a picture in text: an answer that comes after the line was edited writes nothing and says so; without osascript the address box opens", async () => {
  files.set(`${DIR}/b.png`, OTHER);
  const held = dialogHeld();
  const m = await inText();
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  pictureButton(m, "change");
  await flush();
  m.view.field.select(0);
  m.view.field.type("x", m.cx);
  held.answer(chosen(`${DIR}/b.png`));
  await polled(m);
  assert.equal(m.view.text, `Intro\n\nxSee ![a cat](cat.png "T") here\n\nOther\n`);
  assert.deepEqual(calls.notify.map(n => n.title), ["The picture changed meanwhile, so it wasn't replaced"]);
  reset();
  const left = dialogHeld(), away = await inText();
  files.set(`${DIR}/b.png`, OTHER);
  await clickToken(away, 1, tokenShowing(away, 1, "cat"));
  pictureButton(away, "change");
  await flush();
  escape(away);
  escape(away);
  assert.equal(away.view.activeKey, null);
  left.answer(chosen(`${DIR}/b.png`));
  await polled(away);
  assert.deepEqual([away.view.text, away.view.activeKey, away.view.field.selection, Boolean(floatOf(away))],
    ['Intro\n\nSee ![a cat](b.png "T") here\n\nOther\n', keyAt(away, 1), { start: 4, end: 23 }, true], "the line left meanwhile: written, the picture picked there again");
  reset();
  noDialog();
  const box = await inText();
  await clickToken(box, 1, tokenShowing(box, 1, "cat"));
  pictureButton(box, "change");
  await flush();
  assert.ok(find(box.tree(), "md-picture-box"));
  assert.deepEqual([box.view.addressField.value(), box.view.addressField.selection, box.view.addressField.focused], ["cat.png", { start: 0, end: 7 }, true]);
  box.view.addressField.set_value("my pic.png");
  act(box, "mdb-note-save");
  assert.deepEqual([box.view.text, box.view.field.selection, Boolean(floatOf(box))], ['Intro\n\nSee ![a cat](<my pic.png> "T") here\n\nOther\n', { start: 4, end: 30 }, true]);
});

test("Alt text on a picture in text: a box holding its alt text, all selected; Enter writes what was typed so that parseInline reads it back, one Cmd+Z that selects the picture again; Escape goes back to the float", async () => {
  const m = await inText(), key = keyAt(m, 1);
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  pictureButton(m, "alt");
  const box = must(m.tree(), "md-picture-box");
  assert.deepEqual([floatOf(m), box.style.key_context, all(box, n => n.kind === "input")[0].state], [null, NOTE, m.view.altField]);
  assert.deepEqual([m.view.altField.value(), m.view.altField.selection, m.view.altField.focused], ["a cat", { start: 0, end: 5 }, true]);
  m.view.field.blur(m.cx);
  assert.ok(find(m.tree(), "md-picture-box"), "the box keeps it when the field lets the keyboard go");
  for (const alt of ["a *b* [c]", "x\\y"]) {
    m.view.altField.set_value(alt);
    act(m, "mdb-note-save");
    const line = m.view.text.split("\n")[2];
    assert.equal(parseInline(line).spans.find(sp => sp.kind === "image").alt, alt, line);
    assert.deepEqual([Boolean(floatOf(m)), find(m.tree(), "md-picture-box"), m.view.activeKey, m.view.field.focused], [true, null, key, true], alt);
    assert.equal(selectedText(m), line.slice(4, -5), "the picture selected");
    assertNoPictureSource(m, "cat.png", alt);
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.selection], [PIC_LINE, { start: 4, end: 25 }], `${alt}: one entry`);
    await pressIn(m, 1, 0);
    await clickToken(m, 1, tokenShowing(m, 1, "cat"));
    pictureButton(m, "alt");
  }
  m.view.altField.set_value("other");
  act(m, "mdb-note-cancel");
  assert.deepEqual([m.view.text, Boolean(floatOf(m)), find(m.tree(), "md-picture-box"), m.view.field.selection], [PIC_LINE, true, null, { start: 4, end: 25 }], "Escape");
  pictureButton(m, "alt");
  m.view.altField.set_value("other");
  fire(must(m.tree(), "md-picture-box"), "on_mouse_down_out", press({ x: 5, y: 5 }), m.cx);
  await flush();
  assert.deepEqual([m.view.text, floatOf(m), find(m.tree(), "md-picture-box")], [PIC_LINE, null, null], "a press outside writes nothing");
});

test("Alt text on a picture whose alt text is its label rewrites it inline first, with the definition's address; unchanged writes nothing", async () => {
  const doc = 'Intro\n\nSee ![cat] here\n\nOther\n\n[cat]: cat.png "T"\n';
  const m = await inText(doc);
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  pictureButton(m, "alt");
  act(m, "mdb-note-save");
  assert.deepEqual([m.view.text, m.view.history.entries.length, Boolean(floatOf(m))], [doc, 0, true], "unchanged");
  pictureButton(m, "alt");
  m.view.altField.set_value("a cat");
  act(m, "mdb-note-save");
  assert.equal(m.view.text, doc.replace("![cat]", '![a cat](cat.png "T")'));
});

test("Delete on a picture in text, and Backspace or Delete with it picked: the picture goes with one of the spaces around it, the caret where it was, the float closed; one entry whose undo selects it again", async () => {
  const doc = "Intro\n\nsee ![a](a.png) here\n\nOther\n", gone = "Intro\n\nsee here\n\nOther\n";
  const m = await inText(doc);
  await clickToken(m, 1, tokenShowing(m, 1, "a"));
  pictureButton(m, "delete");
  assert.deepEqual([m.view.text, m.view.field.selection, floatOf(m), m.view.history.entries.length], [gone, { start: 4, end: 4 }, null, 1]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 4, end: 15 }]);
  for (const key of ["backspace", "delete"]) {
    await clickToken(m, 1, tokenShowing(m, 1, "a"));
    m.view.field[key](m.cx);
    assert.deepEqual([m.view.text, m.view.field.selection, floatOf(m)], [gone, { start: 4, end: 4 }, null], key);
    assertNoPictureSource(m, "a.png", key);
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 4, end: 15 }], `${key}: one entry`);
  }
});

test("typing or pasting with a picture in text picked replaces it with what is typed; one entry whose undo brings it back selected", async () => {
  const doc = "Intro\n\nsee ![a](a.png) here\n\nOther\n";
  const m = await inText(doc);
  await clickToken(m, 1, tokenShowing(m, 1, "a"));
  m.view.field.type("X", m.cx);
  assert.deepEqual([m.view.text, m.view.field.selection, floatOf(m)], ["Intro\n\nsee X here\n\nOther\n", { start: 5, end: 5 }, null]);
  assertNoPictureSource(m, "a.png", "typed over");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 4, end: 15 }]);
  await pressIn(m, 1, 0);
  await clickToken(m, 1, tokenShowing(m, 1, "a"));
  m.cx.write_to_clipboard("*XY*");
  act(m, "mdb-paste");
  assert.equal(m.view.text, "Intro\n\nsee *XY* here\n\nOther\n", "pasted over");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [doc, { start: 4, end: 15 }]);
  reset();
  const bold = await inText("Intro\n\n**see ![a](a.png)** here\n\nOther\n");
  await clickToken(bold, 1, tokenShowing(bold, 1, "a"));
  bold.view.field.type("X", bold.cx);
  assert.equal(bold.view.text, "Intro\n\n**see X** here\n\nOther\n", "with the formatting the picture had");
});

test("an <img> tag in text: its float has Copy address, Open and Delete only; Delete takes the tag away", async () => {
  const m = await inText('Intro\n\nsee <img src="a.png" alt="a cat"> here\n\nOther\n');
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  assert.deepEqual([floatButtons(m), pictureAddressOf(m), m.view.field.selection], [["copy", "open", "delete"], "a.png", { start: 4, end: 33 }]);
  assertNoPictureSource(m, "a.png", "an <img> tag picked");
  pictureButton(m, "delete");
  assert.equal(m.view.text, "Intro\n\nsee here\n\nOther\n");
});

test("Copy address and Open on a picture in text, as on a paragraph's: the file's full path, opened in the computer's app; the check until the float closes", async () => {
  const m = await inText();
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  pictureButton(m, "copy");
  const copy = must(m.tree(), "md-picture-copy");
  assert.deepEqual([m.cx.read_from_clipboard(), copy.style.tooltip, iconOf(copy).path], [`${DIR}/cat.png`, "Copied", icon("check")]);
  pictureButton(m, "open");
  await flush();
  assert.deepEqual(calls.exec.filter(c => c.command === "open").map(c => c.args), [[`${DIR}/cat.png`]]);
  assert.deepEqual([m.view.text, m.view.field.selection], [PIC_LINE, { start: 4, end: 25 }], "nothing else changes");
});

test("the field's Cmd+C of a picture picked in text copies its markdown, a reference picture written inline; Cmd+X copies it and takes it away with a space, one entry", async () => {
  const m = await inText();
  await clickToken(m, 1, tokenShowing(m, 1, "cat"));
  act(m, "mdb-copy");
  assert.deepEqual([m.cx.read_from_clipboard(), m.view.text], ['![a cat](cat.png "T")', PIC_LINE]);
  act(m, "mdb-cut");
  assert.deepEqual([m.cx.read_from_clipboard(), m.view.text, m.view.field.selection, m.view.history.entries.length], ['![a cat](cat.png "T")', "Intro\n\nSee here\n\nOther\n", { start: 4, end: 4 }, 1]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], [PIC_LINE, { start: 4, end: 25 }]);
  reset();
  const ref = await inText('Intro\n\nSee ![a cat][cat] here\n\nOther\n\n[cat]: cat.png "T"\n');
  await clickToken(ref, 1, tokenShowing(ref, 1, "cat"));
  act(ref, "mdb-copy");
  assert.equal(ref.cx.read_from_clipboard(), '![a cat](cat.png "T")');
});

// A page whose first block is a code block, opened with `range` selected in its field.
async function inCode(source, range) {
  reset();
  const m = await page(source, { 0: 26 + 3 * 19.5 });
  await openBlock(m, 0);
  m.view.field.select(range.start, range.end);
  return m;
}

test("typing in a code field stays raw: markdown, a slash and Cmd+B change nothing but the typed text, and no bar, menu or token shows", async () => {
  const m = await page("Intro\n\n```\nx\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await openBlock(m, 1, 0);
  typed(m, "# ");
  m.view.field.select(3);
  typed(m, " **a** / ");
  m.view.field.type("\n# h", m.cx);
  assert.equal(m.view.text, "Intro\n\n```\n# x **a** / \n# h\n```\n");
  assert.deepEqual([m.view.field.value(), m.view.field.tokens(), menuOf(m)], ["# x **a** / \n# h", [], null]);
  m.view.field.select(4, 9);
  keyUp(m, "right", { shift: true });
  await flush();
  act(m, "mdb-bold");
  assert.deepEqual([m.view.text, barOf(m)], ["Intro\n\n```\n# x **a** / \n# h\n```\n", null], "Cmd+B writes nothing and no bar shows");
  escape(m);
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "code"]);
});

test("Enter in code starts the new line with the spaces and tabs of the caret's line up to the caret, a selection replaced first", async () => {
  for (const [code, range, value, caret] of [
    ["  a", { start: 3, end: 3 }, "  a\n  ", 6],
    ["\ta", { start: 2, end: 2 }, "\ta\n\t", 4],
    ["  ab", { start: 2, end: 3 }, "  \n  b", 5],
    ["    a", { start: 2, end: 2 }, "  \n    a", 5],
    [" \t x", { start: 4, end: 4 }, " \t x\n \t ", 8],
  ]) {
    const m = await inCode(`\`\`\`\n${code}\n\`\`\`\n`, range);
    act(m, "mdb-enter");
    assert.deepEqual([m.view.field.value(), m.view.field.selection], [value, { start: caret, end: caret }], JSON.stringify(code));
    assert.equal(m.view.text, `\`\`\`\n${value}\n\`\`\`\n`);
    act(m, "mdb-undo");
    assert.equal(m.view.text, `\`\`\`\n${code}\n\`\`\`\n`, "one Cmd+Z");
  }
});

test("Enter in the source of a table kept as source, an HTML block or front matter is a plain line break, as the field's own was", async () => {
  for (const [doc, sizes, at, want] of [
    ["| a |\n|---|\n| b | c |\n", { 0: 26 + 60 }, 3, "| a\n |\n|---|\n| b | c |\n"],
    ["<div>\n  x\n</div>\n", { 0: 26 + 3 * 19.5 }, 9, "<div>\n  x\n\n</div>\n"],
    ["---\n  a: 1\n---\n\nText\n", { 0: 2 * 14 + 2 + 18, 1: 38 }, 10, "---\n  a: 1\n\n---\n\nText\n"],
  ]) {
    reset();
    const m = await page(doc, sizes);
    await openBlock(m, 0, at);
    act(m, "mdb-enter");
    assert.deepEqual([m.view.text, m.view.field.selection], [want, { start: at + 1, end: at + 1 }], JSON.stringify(doc));
  }
});

test("the third Enter after the last line of code leaves for a new paragraph below, the two blank lines gone; one Cmd+Z brings them back with the caret after them", async () => {
  const m = await page("```js\nlet a\n```\n\nAfter\n", { 0: 26 + 19.5, 1: 38 });
  await openBlock(m, 0, 5);
  act(m, "mdb-enter");
  act(m, "mdb-enter");
  assert.deepEqual([m.view.text, ...editing(m)], ["```js\nlet a\n\n\n```\n\nAfter\n", keyAt(m, 0), "let a\n\n", { start: 7, end: 7 }]);
  act(m, "mdb-enter");
  assert.equal(m.view.text, "```js\nlet a\n```\n\nAfter\n");
  assert.deepEqual([pendingOf(m)?.kind, m.view.order.indexOf(m.view.pending?.key)], ["paragraph", 1], "an empty paragraph right below the block");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], ["```js\nlet a\n\n\n```\n\nAfter\n", keyAt(m, 0), "let a\n\n", { start: 7, end: 7 }]);
  act(m, "mdb-enter");
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "```js\nlet a\n```\n\nx\n\nAfter\n");
  reset();
  const ind = await page("Intro\n\n    a\n\nAfter\n", { 0: 24, 1: 14 + 26 + 19.5, 2: 38 });
  await openBlock(ind, 1, 1);
  act(ind, "mdb-enter");
  act(ind, "mdb-enter");
  assert.deepEqual([ind.view.text, ...editing(ind)], ["Intro\n\n    a\n    \n    \n\nAfter\n", keyAt(ind, 1), "a\n\n", { start: 3, end: 3 }], "an indented block keeps its blank last lines");
  act(ind, "mdb-enter");
  assert.deepEqual([ind.view.text, pendingOf(ind)?.kind, ind.view.order.indexOf(ind.view.pending?.key)], ["Intro\n\n    a\n\nAfter\n", "paragraph", 2]);
  act(ind, "mdb-undo");
  assert.deepEqual([ind.view.text, ...editing(ind)], ["Intro\n\n    a\n    \n    \n\nAfter\n", keyAt(ind, 1), "a\n\n", { start: 3, end: 3 }]);
});

test("Enter on two blank lines in the middle of the code, or with a selection at its end, types a line break and stays", async () => {
  const m = await inCode("```\na\n\n\nb\n```\n", { start: 3, end: 3 });
  act(m, "mdb-enter");
  assert.deepEqual([m.view.text, m.view.pending], ["```\na\n\n\n\nb\n```\n", null]);
  const s = await inCode("```\na\n\n  \n```\n", { start: 3, end: 5 });
  act(s, "mdb-enter");
  assert.deepEqual([s.view.text, s.view.pending, s.view.field.selection], ["```\na\n\n\n\n```\n", null, { start: 4, end: 4 }]);
});

test("Tab in code types the block's indent unit at a caret, and adds it to every line a selection touches with the same text selected; Shift+Tab takes one unit off; one Cmd+Z each", async () => {
  const m = await inCode("```\nab\ncd\n```\n", { start: 1, end: 1 });
  act(m, "mdb-tab");
  assert.deepEqual([m.view.text, m.view.field.selection], ["```\na    b\ncd\n```\n", { start: 5, end: 5 }], "nothing indented: four spaces");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "```\nab\ncd\n```\n");
  m.view.field.select(1, 4);
  act(m, "mdb-tab");
  assert.deepEqual([m.view.text, m.view.field.selection], ["```\n    ab\n    cd\n```\n", { start: 5, end: 12 }]);
  act(m, "mdb-shift-tab");
  assert.deepEqual([m.view.text, m.view.field.selection], ["```\nab\ncd\n```\n", { start: 1, end: 4 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.field.selection], ["```\n    ab\n    cd\n```\n", { start: 5, end: 12 }], "Cmd+Z selects what was selected");
  const two = await inCode("```\nif x:\n  y\nz\n```\n", { start: 0, end: 11 });
  act(two, "mdb-tab");
  assert.deepEqual([two.view.text, two.view.field.selection], ["```\n  if x:\n    y\n  z\n```\n", { start: 2, end: 17 }], "the smallest indent of two spaces or more");
  two.view.field.select(11);
  act(two, "mdb-shift-tab");
  assert.deepEqual([two.view.text, two.view.field.selection], ["```\n  if x:\n  y\n  z\n```\n", { start: 9, end: 9 }], "a caret: its line only");
  const tabs = await inCode("```\nf() {\n\tx()\n}\n```\n", { start: 0, end: 12 });
  act(tabs, "mdb-tab");
  assert.equal(tabs.view.text, "```\n\tf() {\n\t\tx()\n\t}\n```\n", "a tab in a block indented with tabs");
  tabs.view.field.select(12);
  act(tabs, "mdb-shift-tab");
  assert.deepEqual([tabs.view.text, tabs.view.field.selection], ["```\n\tf() {\n\tx()\n\t}\n```\n", { start: 11, end: 11 }]);
});

test("Tab and Shift+Tab over three lines or more change only the code: each line keeps the indent and prefix its file line has, and an empty line stays empty", async () => {
  for (const [name, source, i, sizes, tabbed] of [
    ["a tab-indented block", "\ta\n\tb\n\tc\n", 0, { 0: 26 + 3 * 19.5 }, "\t    a\n\t    b\n\t    c\n"],
    ["lines indented less than their fence", "  ```\n a\n b\n c\n  ```\n", 0, { 0: 26 + 3 * 19.5 }, "  ```\n     a\n     b\n     c\n  ```\n"],
    ["an item's blank line without its prefix", "- item\n\n  ```\n  a\n\n  b\n  c\n  ```\n", 1, { 0: 24, 1: 14 + 26 + 4 * 19.5 }, "- item\n\n  ```\n      a\n\n      b\n      c\n  ```\n"],
  ]) {
    reset();
    const m = await page(source, sizes);
    await openBlock(m, i);
    m.view.field.select(0, m.view.field.value().length);
    act(m, "mdb-tab");
    assert.equal(m.view.text, tabbed, `${name}: Tab`);
    act(m, "mdb-shift-tab");
    assert.equal(m.view.text, source, `${name}: Shift+Tab`);
    act(m, "mdb-undo");
    assert.equal(m.view.text, tabbed, `${name}: one Cmd+Z`);
    act(m, "mdb-undo");
    assert.equal(m.view.text, source, `${name}: another`);
  }
});

test("Tab in a code block below an item indents its code and nests nothing, nor does Shift+Tab move a code block out of its item", async () => {
  reset();
  const m = await page("- item\n\n```\nx\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await openBlock(m, 1, 0);
  act(m, "mdb-tab");
  assert.deepEqual([m.view.text, m.view.doc.blocks.map(b => [b.kind, b.depth])], ["- item\n\n```\n    x\n```\n", [["item", 0], ["code", 0]]]);
  reset();
  const n = await page("- item\n\n  ```\n  x\n  ```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await openBlock(n, 1, 0);
  act(n, "mdb-shift-tab");
  assert.deepEqual([n.view.text, n.view.doc.blocks.map(b => [b.kind, b.depth])], ["- item\n\n  ```\n  x\n  ```\n", [["item", 0], ["code", 1]]]);
});

test("``` typed on a line of a ``` block, or pasted in, makes both fences longer in the same entry: left, it is one block holding that line, and one Cmd+Z takes back both", async () => {
  const m = await page("```js\na\n```\n\nAfter\n", { 0: 26 + 19.5, 1: 38 });
  await openBlock(m, 0, 1);
  act(m, "mdb-enter");
  typed(m, "```");
  assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], ["````js\na\n```\n````\n\nAfter\n", "a\n```", { start: 5, end: 5 }]);
  escape(m);
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.content]), [["code", "a\n```"], ["paragraph", "After"]]);
  await m.save();
  assert.equal(state.disk.get(FILE), "````js\na\n```\n````\n\nAfter\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, "```js\na\n\n```\n\nAfter\n", "the backticks and the longer fences go together");
  const p = await inCode("```\na\n```\n\nAfter\n", { start: 1, end: 1 });
  p.cx.held = "\n```\nb";
  act(p, "mdb-paste");
  assert.equal(p.view.text, "````\na\n```\nb\n````\n\nAfter\n");
  p.view.field.type("!", p.cx);
  assert.equal(p.view.text, "````\na\n```\nb!\n````\n\nAfter\n", "the field still maps the file");
  act(p, "mdb-undo");
  act(p, "mdb-undo");
  assert.equal(p.view.text, "```\na\n```\n\nAfter\n");
  const tilde = await inCode("~~~\na\n~~~\n", { start: 1, end: 1 });
  tilde.view.field.type("\n```", tilde.cx);
  assert.equal(tilde.view.text, "~~~\na\n```\n~~~\n", "backticks in a ~~~ block change nothing");
});

test("a code block inside a list item: its field holds only the code, and lines typed there get the item's indent", async () => {
  const m = await page("- step\n\n  ```sh\n  npm i\n  ```\n- next\n", { 0: 24, 1: 6 + 26 + 19.5, 2: 30 });
  await openBlock(m, 1, 5);
  assert.equal(m.view.field.value(), "npm i");
  act(m, "mdb-enter");
  m.view.field.type("npm t", m.cx);
  assert.equal(m.view.text, "- step\n\n  ```sh\n  npm i\n  npm t\n  ```\n- next\n");
  escape(m);
  assert.deepEqual(m.view.doc.blocks.map(b => [b.kind, b.depth]), [["item", 0], ["code", 1], ["item", 0]]);
});

// A point on block i's language chip, which sits at the right of the strip that starts its box.
const chipAt = (m, i) => {
  const d = m.view.data.get(keyAt(m, i));
  return { x: leftOf(m) + m.view.textWidth() - 1 - BOX.px - d.chipW + 5, y: topOf(m, i) + d.space + 1 + BOX.py + (CODE_HEAD - CHIP.h) / 2 + 5 };
};
const chipName = (m, i, t = m.tree()) => textOf(must(t, `md-chip-${keyAt(m, i)}`)).trim();
const langMenu = (m, t = m.tree()) => find(t, "md-lang");
const langRowEls = (m, t = m.tree()) => all(find(t, "md-lang"), n => /^md-lang-row-/.test(n.id ?? ""));
const langRows = (m, t = m.tree()) => langRowEls(m, t).map(n => textOf(n).trim());
const langHighlighted = m => langRowEls(m).filter(n => n.style.bg === "hover").map(n => textOf(n).trim());
const langChecked = m => langRowEls(m).filter(n => all(n, k => k.kind === "svg").length).map(n => textOf(n).trim());
const searchLanguages = (m, text) => m.view.langField.edit(text, m.cx);
const langRow = (m, id) => fire(must(m.tree(), `md-lang-row-${id}`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);

test("every code block's box starts with a strip holding its language chip at the right; a diagram's source being edited has one, its frame none", async () => {
  renderer({ width: 800, height: 400 });
  const doc = "```js title=x\nconst a = 1;\n```\n\n    indented\n\n```py\nprint()\n```\n\n```mermaid\ngraph TD\n```\n\n```zig\nx\n```\n";
  const m = await mount({ disk: doc });
  viewportOf(m);
  await drawn(m);
  const t = m.tree(), chip = must(t, `md-chip-${keyAt(m, 0)}`), head = must(t, `md-code-head-${keyAt(m, 0)}`);
  assert.deepEqual([0, 1, 2, 4].map(i => chipName(m, i, t)), ["JavaScript", "Plain text", "Python", "zig"], "a language's name, Plain text for none, a word the list doesn't know as written");
  assert.deepEqual([head.style.justify_end, head.kids.map(k => k.id)], [true, [chip.id]], "the chip at the strip's right");
  const box = blockAt(m, 0, t).kids[0];
  assert.deepEqual([box.kids[0].kids[0].id, textOf(box.kids[0].kids[1]).trim()], [head.id, "const a = 1;"], "the strip, then the code under it, in the box");
  assert.deepEqual([chip.style.cursor_pointer, all(chip, n => n.kind === "svg").length], [true, 1], "a chip to press, with a chevron after the name");
  assert.ok(find(t, `md-frame-${keyAt(m, 3)}`), "the diagram is drawn in its frame");
  assert.deepEqual([find(t, `md-chip-${keyAt(m, 3)}`), find(t, `md-code-head-${keyAt(m, 3)}`)], [null, null], "which has no strip");
  await openBlock(m, 2);
  assert.equal(chipName(m, 2), "Python", "the edited block keeps its strip");
  const edited = blockAt(m, 2).kids[0].kids[0];
  assert.deepEqual(edited.kids.map(k => k.id), [`md-code-head-${keyAt(m, 2)}`, `md-field-${keyAt(m, 2)}`], "over its field");
  const f = frameOn(m, 3);
  await doubleClickAt(m, { x: f.left + 50, y: f.top + 50 });
  assert.deepEqual([m.view.activeKey, m.view.field.value(), chipName(m, 3)], [keyAt(m, 3), "graph TD", "Mermaid"], "a diagram's source being edited names Mermaid");
  audit(m.tree());
});

test("in a file that can't be edited the chip is the language's name alone, none without a language, and a press on it is a press on the block", async () => {
  const m = await mountReadOnly({ disk: "```js\nx\n```\n\n    plain\n" });
  viewportOf(m);
  const t = m.tree(), chip = must(t, `md-chip-${keyAt(m, 0)}`);
  assert.deepEqual([textOf(chip).trim(), all(chip, n => n.kind === "svg").length, chip.hover, Boolean(chip.style.cursor_pointer), chip.style.w], ["JavaScript", 0, false, false, chipW("JavaScript", false)]);
  assert.ok(find(t, `md-code-head-${keyAt(m, 1)}`), "the strip all the same, so the file looks as it does when it can be edited");
  assert.equal(find(t, `md-chip-${keyAt(m, 1)}`), null, "no chip without a language");
  assert.equal(m.view.hit(chipAt(m, 0)).on, "block");
  await clickAt(m, chipAt(m, 0));
  assert.deepEqual([langMenu(m), m.view.activeKey], [null, null]);
});

test("a code block's estimated and placed height include its strip, and the edited block's rows sit under it", async () => {
  const m = await mount({ disk: "Intro\n\n```js\na\nb\nc\n```\n\n    x\n" });
  viewportOf(m);
  const row = m.view.data.get(keyAt(m, 1)).row, box = 2 * BOX.py + 2;
  assert.equal(m.view.sums[2] - m.view.sums[1], 14 + 3 * row + box + CODE_HEAD, "a fenced block");
  assert.equal(m.view.sums[3] - m.view.sums[2], 14 + row + box + CODE_HEAD, "an indented one");
  await openBlock(m, 1, 4);
  assert.equal(m.view.caretTop(1), m.view.sums[1] + 14 + 1 + BOX.py + CODE_HEAD + 2 * row, "the caret's row: the third, under the strip");
});

test("a press on the chip of a code block not being edited stops the editing and opens the language menu under the chip without opening the block", async () => {
  const m = await page("Intro\n\n```js\nconst a = 1;\n```\n", { 0: 24, 1: 14 + 26 + CODE_HEAD + 19.5 });
  await openBlock(m, 0, 5);
  m.view.field.type(" more", m.cx);
  await clickAt(m, chipAt(m, 1));
  assert.equal(m.view.activeKey, null, "editing stopped, and the code block was not opened");
  assert.equal(m.view.text, "Intro more\n\n```js\nconst a = 1;\n```\n", "what was typed is kept");
  const t = m.tree(), menu = must(t, "md-lang"), d = m.view.data.get(keyAt(m, 1));
  const chipRight = leftOf(m) + m.view.textWidth() - 1 - BOX.px, chipTop = topOf(m, 1) + d.space + 1 + BOX.py + (CODE_HEAD - CHIP.h) / 2;
  assert.deepEqual([menu.style.left + menu.style.w, menu.style.top], [chipRight, chipTop + CHIP.h + LANG_MENU.gap], "under the chip, right edges aligned");
  const search = must(t, "md-lang-search");
  assert.deepEqual([search.style.key_context, all(search, n => n.kind === "input")[0].state], [LANG, m.view.langField]);
  assert.deepEqual([m.view.langField.focused, m.view.langField.value()], [true, ""], "its search box takes the keyboard");
  assert.equal(must(t, `md-chip-${keyAt(m, 1)}`).style.bg, "hover", "the chip shows its menu open");
  assert.deepEqual(must(t, "md-viewport").kids.map(k => k.id).slice(-2), ["md-lang", "md-cal"], "drawn by the root over the page");
  audit(t);
});

test("the language menu goes on a right-press outside it, and when a write from outside takes its code block away; the page gets the keyboard back", async () => {
  const doc = "```js\nx\n```\n\nAfter\n";
  const m = await page(doc, { 0: 26 + CODE_HEAD + 19.5, 1: 24 });
  await clickAt(m, chipAt(m, 0));
  assert.ok(langMenu(m) && m.view.langField.focused);
  rightClickAt(m, { x: leftOf(m) + 10, y: topOf(m, 1) + 10 });
  assert.deepEqual([langMenu(m), m.view.lang, m.view.handle.focused], [null, null, true], "a right-press outside");
  await clickAt(m, chipAt(m, 0));
  assert.ok(langMenu(m) && m.view.langField.focused);
  state.disk.set(FILE, "After\n");
  await m.touch([FILE]);
  assert.deepEqual([langMenu(m), m.view.lang, m.view.handle.focused], [null, null, true], "its block went");
});

test("the language menu: Plain text and the common languages with a check on the block's own, then what typing finds, ranked; a word it doesn't know gets a row of its own", async () => {
  const m = await page("```javascript\nx\n```\n", { 0: 26 + CODE_HEAD + 19.5 });
  await clickAt(m, chipAt(m, 0));
  assert.equal(langRows(m)[0], "Plain text");
  assert.deepEqual([langChecked(m), langHighlighted(m)], [["JavaScript"], ["Plain text"]], "a check on the block's language, whatever alias wrote it; the first row highlighted");
  searchLanguages(m, "ty");
  assert.deepEqual([langRows(m), langHighlighted(m)], [["TypeScript", "Use “ty”"], ["TypeScript"]], "TypeScript first");
  searchLanguages(m, "zig");
  assert.deepEqual([langRows(m), must(m.tree(), "md-lang").style.h], [["Use “zig”"], languageMenuH(1)]);
  searchLanguages(m, "!!!");
  assert.deepEqual([langRows(m), textOf(must(m.tree(), "md-lang-none")).trim()], [[], "No results"]);
  assert.equal(m.view.text, "```javascript\nx\n```\n", "typing in the search box writes nothing");
});

test("Up and Down move the menu's highlight with wrap, the pointer highlights the row under it, and Enter picks the highlighted row: one entry, which Cmd+Z takes back", async () => {
  const m = await page("Intro\n\n```js title=\"a.js\"\nx\n```\n", { 0: 24, 1: 14 + 26 + CODE_HEAD + 19.5 });
  await clickAt(m, chipAt(m, 1));
  act(m, "mdb-lang-up");
  assert.deepEqual(langHighlighted(m), ["YAML"], "up from the first row wraps to the last");
  act(m, "mdb-lang-down");
  assert.deepEqual(langHighlighted(m), ["Plain text"], "and down from the last to the first");
  const stopped = m.cx.stopped;
  fire(must(m.tree(), "md-lang-row-ts"), "on_mouse_move", { position: { x: 0, y: 0 }, local_position: { x: 0, y: 0 }, modifiers: NO_MODS }, m.cx);
  assert.deepEqual([langHighlighted(m), m.cx.stopped - stopped], [["TypeScript"], 1]);
  act(m, "mdb-lang-down");
  m.view.handle.focused = false;
  act(m, "mdb-lang-pick");
  assert.equal(m.view.text, "Intro\n\n```yaml title=\"a.js\"\nx\n```\n", "the first word replaced, the rest kept");
  assert.deepEqual([langMenu(m), chipName(m, 1), m.view.activeKey, m.view.handle.focused], [null, "YAML", null, true], "the chip names it at once; the page has the keyboard");
  await m.key("cmd-z");
  assert.equal(m.view.text, "Intro\n\n```js title=\"a.js\"\nx\n```\n");
  assert.equal(m.view.history.canUndo, false, "one entry");
  assert.equal(chipName(m, 1), "JavaScript");
});

test("a press on the chip of the block being edited keeps it edited: after Escape and after a pick its field has the keyboard back with its caret", async () => {
  const m = await page("```py\nprint(1)\nprint(2)\n```\n", { 0: 26 + CODE_HEAD + 2 * 19.5 });
  await openBlock(m, 0, 12);
  await clickAt(m, chipAt(m, 0));
  assert.deepEqual([m.view.activeKey, Boolean(langMenu(m)), m.view.langField.focused, langChecked(m)], [keyAt(m, 0), true, true, ["Python"]]);
  m.view.field.focused = false;
  act(m, "mdb-lang-close");
  assert.deepEqual([langMenu(m), ...editing(m), m.view.field.focused], [null, keyAt(m, 0), "print(1)\nprint(2)", { start: 12, end: 12 }, true]);
  assert.equal(m.view.text, "```py\nprint(1)\nprint(2)\n```\n", "Escape writes nothing");
  await clickAt(m, chipAt(m, 0));
  m.view.field.focused = false;
  searchLanguages(m, "rus");
  act(m, "mdb-lang-pick");
  assert.equal(m.view.text, "```rust\nprint(1)\nprint(2)\n```\n");
  assert.deepEqual([...editing(m), m.view.field.focused, chipName(m, 0)], [keyAt(m, 0), "print(1)\nprint(2)", { start: 12, end: 12 }, true, "Rust"]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, "```py\nprint(1)\nprint(2)\n```\n");
  assert.deepEqual(editing(m), [keyAt(m, 0), "print(1)\nprint(2)", { start: 12, end: 12 }], "Cmd+Z puts the caret where it was");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...editing(m)], ["```rust\nprint(1)\nprint(2)\n```\n", keyAt(m, 0), "print(1)\nprint(2)", { start: 12, end: 12 }]);
});

test("a click on a row picks it; a press on the menu goes no further; Escape, a press outside it and a second press on the chip close it without writing", async () => {
  const doc = "Intro\n\n```js\nx\n```\n", m = await page(doc, { 0: 24, 1: 14 + 26 + CODE_HEAD + 19.5 });
  await clickAt(m, chipAt(m, 1));
  await clickAt(m, chipAt(m, 1));
  assert.equal(langMenu(m), null, "a second press on the chip");
  await clickAt(m, chipAt(m, 1));
  await clickAt(m, { x: 10, y: 10 });
  assert.equal(langMenu(m), null, "a press outside");
  await clickAt(m, chipAt(m, 1));
  m.view.handle.focused = false;
  act(m, "mdb-lang-close");
  assert.deepEqual([langMenu(m), m.view.handle.focused, m.view.activeKey], [null, true, null], "Escape: the page has the keyboard");
  assert.deepEqual([m.view.text, m.view.history.canUndo], [doc, false], "none of them wrote");
  await clickAt(m, chipAt(m, 1));
  const stopped = m.cx.stopped;
  for (const name of ["on_mouse_down:left", "on_mouse_up:left", "on_mouse_down:right"]) fire(must(m.tree(), "md-lang"), name, press({ x: 0, y: 0 }), m.cx);
  assert.deepEqual([Boolean(langMenu(m)), m.cx.stopped - stopped], [true, 3], "a press on the menu's padding picks nothing and reaches nothing under it");
  langRow(m, "python");
  assert.deepEqual([m.view.text, langMenu(m)], ["Intro\n\n```python\nx\n```\n", null]);
});

test("while the language menu is open its search box keeps the keyboard: the page's keys do nothing, a focus command goes to it, and the mouse-up of a press on the edited block's chip leaves it there", async () => {
  const doc = "Intro\n\n```js\nx\n```\n", m = await page(doc, { 0: 24, 1: 14 + 26 + CODE_HEAD + 19.5 }, 300);
  await clickAt(m, chipAt(m, 1));
  const offset = m.view.offset;
  for (const k of ["space", "enter", "cmd-z", "end"]) await m.key(k);
  assert.deepEqual([m.view.offset, m.view.activeKey, m.view.text, Boolean(langMenu(m))], [offset, null, doc, true], "no scroll, no block resumed, nothing undone");
  m.view.langField.focused = false;
  await m.send("focus");
  assert.equal(m.view.langField.focused, true);
  act(m, "mdb-lang-close");
  await openBlock(m, 1, 1);
  let last = null;
  for (const state of [m.view.field, m.view.langField]) {
    const focus = state.focus.bind(state);
    state.focus = () => { last = state; focus(); };
  }
  await clickAt(m, chipAt(m, 1));
  assert.equal(last, m.view.langField, "the field does not take it back");
});

test("the language menu goes with the Markdown view and does not come back with Reading", async () => {
  const m = await page("Intro\n\n```js\nx\n```\n", { 0: 24, 1: 14 + 26 + CODE_HEAD + 19.5 });
  await clickAt(m, chipAt(m, 1));
  await m.key("cmd-e");
  assert.equal(m.view.mode, "markdown");
  m.view.source.select(6);
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, m.view.activeKey], ["reading", null], "the caret on the blank line: no block opened");
  assert.deepEqual([langMenu(m), must(m.tree(), `md-chip-${keyAt(m, 1)}`).style.bg], [null, undefined]);
});

test("picking the block's own language writes nothing; a typed one is written as typed, less what an info string can't hold; Plain text removes the info string", async () => {
  const m = await page("```javascript x=1\ncode\n```\n", { 0: 26 + CODE_HEAD + 19.5 });
  await clickAt(m, chipAt(m, 0));
  langRow(m, "js");
  assert.deepEqual([m.view.text, langMenu(m), m.view.history.canUndo], ["```javascript x=1\ncode\n```\n", null, false], "JavaScript is what it has");
  await clickAt(m, chipAt(m, 0));
  searchLanguages(m, "c#!");
  assert.deepEqual(langRows(m), ["Use “c#”"]);
  act(m, "mdb-lang-pick");
  assert.deepEqual([m.view.text, chipName(m, 0)], ["```c# x=1\ncode\n```\n", "C#"]);
  await clickAt(m, chipAt(m, 0));
  langRow(m, "plain");
  assert.deepEqual([m.view.text, chipName(m, 0)], ["```\ncode\n```\n", "Plain text"]);
  await m.key("cmd-z");
  assert.equal(m.view.text, "```c# x=1\ncode\n```\n");
  escape(m);
  await m.key("cmd-z");
  assert.equal(m.view.text, "```javascript x=1\ncode\n```\n", "each pick its own entry");
});

test("a language picked for an indented block fences it in the same entry, its field showing the same code with the caret where it was; Plain text on it writes nothing", async () => {
  const doc = "- item\n\n      a\n      b\n", m = await page(doc, { 0: 24, 1: 6 + 26 + CODE_HEAD + 2 * 19.5 });
  await openBlock(m, 1, 3);
  await clickAt(m, chipAt(m, 1));
  assert.deepEqual(langChecked(m), ["Plain text"]);
  langRow(m, "plain");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "a\nb", { start: 3, end: 3 }], "Plain text: nothing written, still edited");
  await clickAt(m, chipAt(m, 1));
  searchLanguages(m, "go");
  langRow(m, "go");
  assert.equal(m.view.text, "- item\n\n  ```go\n  a\n  b\n  ```\n");
  assert.deepEqual(editing(m), [keyAt(m, 1), "a\nb", { start: 3, end: 3 }]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...editing(m)], [doc, keyAt(m, 1), "a\nb", { start: 3, end: 3 }]);
});

test("Mermaid picked on a code block makes it a diagram, drawn while not edited; another language picked on a diagram's source makes it code", async () => {
  const m = await page("Intro\n\n```\ngraph TD\nA-->B\n```\n", { 0: 24, 1: 14 + 26 + CODE_HEAD + 2 * 19.5 });
  await clickAt(m, chipAt(m, 1));
  langRow(m, "mermaid");
  assert.deepEqual([m.view.text, m.view.doc.blocks[1].kind, m.view.activeKey], ["Intro\n\n```mermaid\ngraph TD\nA-->B\n```\n", "mermaid", null]);
  assert.ok(find(m.tree(), `md-diagram-${keyAt(m, 1)}`), "drawn as a diagram");
  await clickAt(m, { x: X + 100, y: topOf(m, 1) + 14 + 50 });
  assert.deepEqual([m.view.activeKey, chipName(m, 1)], [keyAt(m, 1), "Mermaid"], "its source");
  m.view.field.select(5);
  keyUp(m, "right");
  await clickAt(m, chipAt(m, 1));
  assert.deepEqual(langChecked(m), ["Mermaid"]);
  searchLanguages(m, "js");
  act(m, "mdb-lang-pick");
  assert.deepEqual([m.view.text, m.view.doc.blocks[1].kind], ["Intro\n\n```js\ngraph TD\nA-->B\n```\n", "code"]);
  assert.deepEqual([...editing(m), chipName(m, 1)], [keyAt(m, 1), "graph TD\nA-->B", { start: 5, end: 5 }, "JavaScript"], "still edited, as code");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.doc.blocks[1].kind, m.view.activeKey], ["mermaid", keyAt(m, 1)]);
});

test("Backspace at the start of a block holding code does nothing; in an empty one it takes the block, the caret at the end of the block above", async () => {
  const m = await page("Above\n\n```\ncode\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await openBlock(m, 1, 0);
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, ...editing(m)], ["Above\n\n```\ncode\n```\n", keyAt(m, 1), "code", { start: 0, end: 0 }]);
  reset();
  const e = await page("Above\n\n```js\n```\n", { 0: 24, 1: 14 + 26 + 19.5 });
  await openBlock(e, 1);
  assert.deepEqual(editing(e), [keyAt(e, 1), "", { start: 0, end: 0 }], "an empty block: an empty field");
  act(e, "mdb-backspace-start");
  assert.deepEqual([e.view.text, ...editing(e)], ["Above\n", keyAt(e, 0), "Above", { start: 5, end: 5 }]);
  act(e, "mdb-undo");
  assert.equal(e.view.text, "Above\n\n```js\n```\n");
});

// Comments under a code block, a diagram or a table: a paragraph of point comments right after the block. Once it is
// hidden, the page's indices of the blocks after it are one less than their document's: these helpers go by key.
const { counters: noteCounters } = await import("../mods/potion/blocknotes.js");
const keyOfKind = (m, kind, n = 0) => m.view.doc.blocks.filter(b => b.kind === kind)[n].key;
const notesOf = (m, key) => m.view.doc.blocks[m.view.doc.blocks.findIndex(b => b.key === key) + 1].key;
const pageTop = (m, key) => 28 + m.view.sums[m.view.at.get(key)] - m.view.offset;
// Where a card level with block `key`'s top goes, in the scrolled page.
const levelWith = (m, key) => 28 + m.view.sums[m.view.at.get(key)] + m.view.data.get(key).space;
const blockCard = (m, key, n = 0, t = m.tree()) => find(t, `md-card-${key}-${n}`);
const frameOf = (m, key, t = m.tree()) => find(t, `md-comment-frame-${key}`);
async function openKey(m, key) {
  const d = m.view.data.get(key), boxed = ["code", "mermaid", "table", "html", "frontmatter"].includes(d.kind) ? 13 : 0;
  await clickAt(m, { x: leftOf(m) + d.depth * 24 + (d.kind === "item" ? 24 : 0) + boxed + 4, y: pageTop(m, key) + d.space + boxed + 5 });
  assert.equal(m.view.activeKey, key, `${d.kind} ${key} opened`);
}
const stacked = items => {
  let free = -Infinity;
  return items.map(([want, h]) => {
    const top = Math.max(want, free);
    free = top + h + CARDS.gap;
    return top;
  });
};
const CODE_H = 14 + 26 + CODE_HEAD + 19.5;
// The blocks: Intro, the code block (1) and its comments (2), the diagram (3) and its comments (4), the table (5) and
// its comments (6), End (7).
const BLOCK_NOTES = [
  "Intro {==x==}{>>2026-11-16 20:00 | on text<<}.", "",
  "```js", "let a = 1;", "```", "",
  "{>>2026-11-16 20:51 | why one?<<}", "{>>2026-11-15 09:00 | and here<<}", "",
  "```mermaid", "graph TD", "A-->B", "```", "",
  "{>>first on the diagram<<}", "{>>second<<}", "",
  "| a | b |", "|---|---|", "| 1 | 2 |", "",
  "{>>table one<<} {>>table two<<}", "",
  "End {==y==}{>>on end<<}.", "",
].join("\n");
const NOTED_SIZES = { 0: 24, 1: CODE_H, 3: 14 + 120, 5: 14 + 26 + 63, 7: 38 };

test("activate and refind never make a block's hidden comments paragraph the edited block", async () => {
  const doc = "```js\nlet a = 1;\n```\n\n{>>2026-11-16 20:51 | why?<<}\n\nEnd\n";
  const m = await page(doc, { 0: CODE_H, 2: 38 });
  const [code, notes] = m.view.doc.blocks.map(b => b.key), inNotes = m.view.doc.blocks[1].start + 3;
  assert.deepEqual([m.view.activate(notes, 0, m.cx), m.view.activeKey], [false, null], "activate opens nothing");
  await openKey(m, code);
  m.view.refind({ at: inNotes }, m.cx);
  assert.notEqual(m.view.activeKey, notes, "a re-parse whose caret lands in the comments opens nothing there");
});

test("a block's comments paragraph is not drawn: no view, no height, no field; Down and a click pass from the block to the one after it; a paragraph being edited stays until left", async () => {
  const doc = "```js\nlet a = 1;\n```\n\n{>>2026-11-16 20:51 | why?<<}\n\nEnd\n";
  const m = await page(doc, { 0: CODE_H, 2: 38 });
  const [code, notes, end] = m.view.doc.blocks.map(b => b.key), t = m.tree();
  assert.deepEqual(m.view.order, [code, end], "the page's list leaves it out");
  assert.deepEqual([find(t, `md-block-${notes}`), m.view.at.has(notes), m.view.sums.length, m.view.blockField(notes)], [null, false, 3, null]);
  assert.ok(!all(t, n => n.kind === "textview" || n.kind === "textarea").some(n => (n.markdown ?? n.state?.value() ?? "").includes("{>>")), "no {>> anywhere");
  await openKey(m, code);
  for (let i = 0; i < 2 && m.view.activeKey === code; i++) {
    keyUp(m, "down");
    await flush();
  }
  assert.equal(m.view.activeKey, end, "Down lands in the block after it");
  escape(m);
  await clickAt(m, { x: leftOf(m) + 10, y: pageTop(m, end) + 14 + 5 });
  assert.equal(m.view.activeKey, end, "a click under the code block opens the next block");
  act(m, "mdb-backspace-start");
  assert.equal(m.view.activeKey, code, "Backspace at its start crosses into the code block");
  reset();
  const w = await page("```\nx\n```\n\nWords\n\nEnd\n", { 0: CODE_H, 1: 38, 2: 38 });
  const words = keyAt(w, 1);
  await openKey(w, words);
  w.view.field.select(0, 5);
  for (const ch of "{>>n<<}") w.view.field.type(ch, w.cx);
  assert.equal(w.view.text, "```\nx\n```\n\n{>>n<<}\n\nEnd\n");
  w.view.commit(w.cx);
  assert.deepEqual([w.view.activeKey, w.view.at.has(words), Boolean(find(w.tree(), `md-block-${words}`))], [words, true, true], "edited: shown");
  w.view.field.select(0);
  act(w, "mdb-enter");
  assert.deepEqual([w.view.text, w.view.at.has(words), find(w.tree(), `md-block-${words}`), w.view.order.indexOf(w.view.pending.key)], ["```\nx\n```\n\n{>>n<<}\n\nEnd\n", false, null, 1], "left: hidden");
  w.view.field.type("y", w.cx);
  assert.equal(w.view.text, "```\nx\n```\n\n{>>n<<}\n\ny\n\nEnd\n", "a block opened before the comments goes after them");
  assert.ok(w.view.margin && blockCard(w, keyAt(w, 0), 0), "a block's comment is the file's first: the margin shows it");
});

test("a block and its comments are one: Cmd+Enter writes after them, Option+Up and Down move them together, the text exactly so, and undo never opens the comments", async () => {
  const doc = "Intro\n\n```\ncode\n```\n\n{>>n<<}\n\nEnd\n\nTail\n";
  const m = await page(doc, { 0: 24, 1: CODE_H, 3: 38, 4: 38 });
  const code = keyOfKind(m, "code");
  await openKey(m, code);
  act(m, "mdb-cmd-enter");
  assert.deepEqual([pendingOf(m).kind, m.view.order.indexOf(m.view.pending.key)], ["paragraph", 2]);
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, "Intro\n\n```\ncode\n```\n\n{>>n<<}\n\nx\n\nEnd\n\nTail\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
  await openKey(m, keyOfKind(m, "code"));
  act(m, "mdb-move-down");
  assert.deepEqual([m.view.text, m.view.blockByKey(m.view.activeKey)?.kind], ["Intro\n\nEnd\n\n```\ncode\n```\n\n{>>n<<}\n\nTail\n", "code"]);
  act(m, "mdb-move-up");
  assert.deepEqual([m.view.text, m.view.blockByKey(m.view.activeKey)?.kind], [doc, "code"], "and back, exactly");
  act(m, "mdb-move-up");
  assert.equal(m.view.text, "```\ncode\n```\n\n{>>n<<}\n\nIntro\n\nEnd\n\nTail\n");
  act(m, "mdb-undo");
  assert.equal(m.view.text, doc);
  const end = m.view.doc.blocks.find(b => b.content === "End").key;
  escape(m);
  await openKey(m, end);
  act(m, "mdb-move-up");
  assert.deepEqual([m.view.text, m.view.blockByKey(m.view.activeKey)?.content], ["Intro\n\nEnd\n\n```\ncode\n```\n\n{>>n<<}\n\nTail\n", "End"], "a block passes them together");
  act(m, "mdb-undo");
  const notes = notesOf(m, keyOfKind(m, "code"));
  assert.deepEqual([m.view.text, m.view.activeKey === notes, m.view.at.has(notes)], [doc, false, false]);
  reset();
  const q = await page("```\nx\n```\n\n>\n\n{>>n<<}\n\nEnd\n", { 0: CODE_H, 1: 38, 2: 38, 3: 38 });
  await openKey(q, keyAt(q, 1));
  act(q, "mdb-enter");
  q.view.field.type("y", q.cx);
  assert.equal(q.view.text, "```\nx\n```\n\n{>>n<<}\n\ny\n\nEnd\n", "an empty block left from between them: its paragraph goes after the comments");
});

test("a diagram drawn as a frame: a press on its count opens its card, not the frame; its active frame lies on the diagram's frame", async () => {
  const doc = "```mermaid\ngraph TD\nA-->B\n```\n\n{>>on the diagram<<}\n\nEnd\n";
  renderer({ width: 800, height: 400 });
  const m = await narrowPage(doc, {});
  await drawn(m);
  const key = keyOfKind(m, "mermaid"), d = m.view.data.get(key);
  assert.ok(d.frameW > 0 && d.notes === 1, "drawn as a frame, with its count");
  await clickAt(m, { x: leftOf(m) + d.notesX + 5, y: pageTop(m, key) + d.notesY + 5 });
  assert.ok(cardOf(m), "the count's card");
  reset();
  renderer({ width: 800, height: 400 });
  const w = await widePage(doc, {});
  await drawn(w);
  const wk = keyOfKind(w, "mermaid"), wd = w.view.data.get(wk);
  cardPress(w, `md-card-${wk}-0`);
  const frame = frameOf(w, wk);
  assert.deepEqual([frame.style.w, frame.style.h, frame.style.left, frame.style.bottom, frame.style.top], [wd.frameW, wd.frameH, wd.frameMl, 0, undefined]);
});

test("removing a commented block removes its comments in the same change: a block selection deleted, cut or copied, and Backspace in an empty code block", async () => {
  const doc = "Intro\n\n```\ncode\n```\n\n{>>n<<}\n\nEnd\n";
  const m = await page(doc, { 0: 24, 1: CODE_H, 3: 38 });
  const select = () => m.view.setSel({ from: keyOfKind(m, "code"), to: keyOfKind(m, "code") }, m.cx);
  select();
  assert.ok(m.view.selKeys.has(notesOf(m, keyOfKind(m, "code"))), "the selection reaches over its comments");
  rootKey(m, "cmd-c");
  assert.equal(m.cx.clipboard.at(-1), "```\ncode\n```\n\n{>>n<<}");
  rootKey(m, "backspace");
  assert.equal(m.view.text, "Intro\n\nEnd\n");
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, m.view.blockByKey(m.view.activeKey)?.kind], [doc, "code"], "one undo brings both back");
  escape(m);
  select();
  rootKey(m, "cmd-x");
  assert.deepEqual([m.cx.clipboard.at(-1), m.view.text], ["```\ncode\n```\n\n{>>n<<}", "Intro\n\nEnd\n"]);
  rootKey(m, "cmd-z");
  assert.equal(m.view.text, doc);
  reset();
  const empty = "Intro\n\n```\n```\n\n{>>n<<}\n\nEnd\n", e = await page(empty, { 0: 24, 1: CODE_H, 3: 38 });
  await openKey(e, keyOfKind(e, "code"));
  act(e, "mdb-backspace-start");
  assert.deepEqual([e.view.text, e.view.activeKey], ["Intro\n\nEnd\n", keyAt(e, 0)]);
  act(e, "mdb-undo");
  assert.deepEqual([e.view.text, e.view.blockByKey(e.view.activeKey)?.kind], [empty, "code"]);
});

test("Backspace in an empty commented code block or diagram with no block above it takes its comments too, and an empty paragraph takes their place", async () => {
  for (const fence of ["```", "```mermaid"]) {
    reset();
    const doc = `${fence}\n\`\`\`\n\n{>>n<<}\n\nEnd\n`, m = await page(doc, { 0: CODE_H, 2: 38 });
    await openKey(m, keyAt(m, 0));
    act(m, "mdb-backspace-start");
    assert.deepEqual([m.view.text, Boolean(pendingOf(m)), m.view.order.indexOf(m.view.pending?.key)], ["End\n", true, 0], fence);
    m.view.field.type("x", m.cx);
    assert.equal(m.view.text, "x\n\nEnd\n", fence);
  }
});

test("a table kept as source or an indented code block emptied by typing goes with its comments when it is left: by a click on another block, by Escape or by Cmd+E", async () => {
  for (const [block, h] of [["| a | b |\n|---|---|\n| 1 | 2 | 3 |", 14 + 26 + 63], ["    let a = 1;", CODE_H]]) {
    for (const how of ["click", "escape", "cmd-e"]) {
      reset();
      const doc = `Intro\n\n${block}\n\n{>>n<<}\n\nEnd\n`, m = await page(doc, { 0: 24, 1: h, 3: 38 });
      const end = keyAt(m, 3);
      await openKey(m, keyAt(m, 1));
      m.view.field.select(0, m.view.field.value().length);
      m.view.field.type("", m.cx);
      if (how === "click") await openKey(m, end);
      else if (how === "escape") escape(m);
      else await m.key("cmd-e");
      assert.equal(m.view.text, "Intro\n\nEnd\n", `${block.slice(0, 5)} left by ${how}`);
    }
  }
});

test("in the margin each comment of a code block, a diagram and a table is a card level with its block's top, in order, stacked with the text comments around them, moving with the page", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, { ...NOTED_SIZES, 7: 600 });
    const t = m.tree(), [code, diagram, table] = ["code", "mermaid", "table"].map(k => keyOfKind(m, k)), [intro, end] = [keyAt(m, 0), keyAt(m, 7)];
    const ids = [[intro, 0], [code, 0], [code, 1], [diagram, 0], [diagram, 1], [table, 0], [table, 1], [end, 0]].map(([k, n]) => `md-card-${k}-${n}`);
    assert.deepEqual(cardsOf(m, t).map(n => n.id), ids, "document order");
    const texts = ["on text", "why one?", "and here", "first on the diagram", "second", "table one", "table two", "on end"];
    const wants = [28, levelWith(m, code), levelWith(m, code), levelWith(m, diagram), levelWith(m, diagram), levelWith(m, table), levelWith(m, table), levelWith(m, end)];
    assert.deepEqual(cardsOf(m, t).map(n => n.style.top), stacked(wants.map((w, i) => [w, lookOfCard(texts[i]).h])));
    assert.deepEqual(ids.map(id => textOf(must(t, `${id}-text`)).trim()), texts);
    assert.deepEqual([1, 2, 3].map(i => textOf(must(t, `${ids[i]}-time`)).trim()), ["8:51 PM", "Nov 15", "Comment"]);
    assert.deepEqual(cardsOf(m, t).map(n => n.style.left), ids.map(() => WIDE.cardLeft));
    m.view.scrollTo(40, m.cx);
    const after = m.tree();
    assert.deepEqual([must(after, "md-scroller").style.top, blockCard(m, code, 0, after).style.top], [-40, cardsOf(m, t)[1].style.top], "they move with the page");
    audit(after);
  });
});

test("a press on a block's card makes its comment active: the card raised with its whole text and buttons, the block framed in the deep ochre; nothing opens; Escape, a press elsewhere or a text comment end it", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
    const [code, diagram, table] = ["code", "mermaid", "table"].map(k => keyOfKind(m, k));
    for (const key of [code, diagram, table]) {
      const stopped = m.cx.stopped;
      cardPress(m, `md-card-${key}-1`);
      await flush();
      const t = m.tree(), frame = frameOf(m, key, t), card = blockCard(m, key, 1, t);
      assert.equal(m.cx.stopped - stopped, 1, "the press goes no further");
      assert.deepEqual([m.view.activeKey, isRaised(card), isRaised(blockCard(m, key, 0, t))], [null, true, false]);
      assert.ok(find(card, `md-card-${key}-1-edit`) && find(card, `md-card-${key}-1-resolve`), "Edit and Resolve");
      assert.deepEqual([frame.style.border_color, frame.style.border_2, frame.style.rounded, frame.style.absolute], [deepHighlightColor(theme()), true, key === table ? GRID.radius : 8, true], "rounded as the box or grid it lies on");
      assert.equal(all(t, n => /^md-comment-frame-/.test(n.id ?? "")).length, 1, "one active at a time");
      audit(t);
    }
    await m.key("escape");
    assert.deepEqual([frameOf(m, table), isRaised(blockCard(m, table, 1))], [null, false], "Escape ends it");
    cardPress(m, `md-card-${code}-0`);
    await clickAt(m, { x: leftOf(m) + 10, y: pageTop(m, keyAt(m, 7)) + 14 + 5 });
    assert.deepEqual([frameOf(m, code), m.view.activeKey], [null, keyAt(m, 7)], "a press elsewhere ends it and acts as usual");
    cardPress(m, `md-card-${code}-0`);
    await flush();
    assert.deepEqual([frameOf(m, code) !== null, m.view.activeKey, m.view.handle.focused], [true, null, true], "another block's editing ends: the page has the keyboard");
    cardPress(m, cardId(m, 0, 0));
    await flush();
    assert.deepEqual([frameOf(m, code), isRaised(cardAt(m, 0, 0))], [null, true], "a text comment picked ends it");
    escape(m);
    await openKey(m, code);
    const caret = m.view.field.selection;
    cardPress(m, `md-card-${code}-1`);
    await flush();
    assert.deepEqual([m.view.activeKey, m.view.field.focused, m.view.field.selection, frameOf(m, code) !== null], [code, true, caret, true], "the edited block stays edited, the keyboard in its field");
    act(m, "mdb-escape");
    assert.deepEqual([frameOf(m, code), m.view.activeKey], [null, code], "its Escape ends the comment first");
  });
});

test("a block's active card edits in place: Enter saves the text with its time as one entry; Escape goes back to it active; an emptied one is resolved", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
    const code = keyOfKind(m, "code"), id = `md-card-${code}-0`;
    cardPress(m, id);
    cardPress(m, `${id}-text`);
    await flush();
    let card = blockCard(m, code, 0);
    assert.deepEqual([Boolean(find(card, `${id}-input`)), must(card, `${id}-input`).style.key_context, m.view.noteField.value(), m.view.noteField.focused, m.view.noteField.selection],
      [true, NOTE, "why one?", true, { start: 8, end: 8 }]);
    assert.ok(m.view.boxOpen(), "the box holds the keyboard");
    writeNote(m, "why not two?");
    const entries = m.view.history.entries.length;
    act(m, "mdb-note-save");
    card = blockCard(m, code, 0);
    assert.equal(m.view.text, BLOCK_NOTES.replace("20:51 | why one?", "20:51 | why not two?"));
    assert.deepEqual([m.view.history.entries.length, isRaised(card), find(card, `${id}-input`), textOf(must(card, `${id}-time`)).trim()], [entries + 1, true, null, "8:51 PM"], "active again, its time kept");
    assert.deepEqual([m.view.activeKey, m.view.handle.focused], [null, true]);
    cardPress(m, `${id}-edit`);
    writeNote(m, "never mind");
    act(m, "mdb-note-cancel");
    card = blockCard(m, code, 0);
    assert.deepEqual([m.view.text.includes("never mind"), isRaised(card), find(card, `${id}-input`), frameOf(m, code) !== null], [false, true, null, true], "Escape: active, nothing changed");
    cardPress(m, `${id}-text`);
    writeNote(m, "  ");
    act(m, "mdb-note-save");
    assert.equal(m.view.text, BLOCK_NOTES.replace("{>>2026-11-16 20:51 | why one?<<}\n", ""), "emptied: resolved");
    assert.deepEqual([frameOf(m, code), m.view.blockNote], [null, null]);
  });
});

test("a press outside a block's comment being edited closes the edit, writing nothing: its card in the margin, the floating box in a narrow pane", async () => {
  const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
  const code = keyOfKind(m, "code"), id = `md-card-${code}-0`;
  cardPress(m, id);
  cardPress(m, `${id}-text`);
  await flush();
  writeNote(m, "changed");
  fire(blockCard(m, code, 0), "on_mouse_down_out", press({ x: 10, y: 300 }), m.cx);
  const card = blockCard(m, code, 0);
  assert.deepEqual([m.view.text, find(card, `${id}-input`), isRaised(card), m.view.boxOpen()], [BLOCK_NOTES, null, true, false], "the card: active, not edited");
  reset();
  const n = await narrowPage(BLOCK_NOTES, NOTED_SIZES), nk = keyOfKind(n, "code"), d = n.view.data.get(nk);
  await clickAt(n, { x: leftOf(n) + d.notesX + 5, y: pageTop(n, nk) + d.notesY + 5 });
  cardPress(n, "md-note-edit-0");
  writeNote(n, "changed");
  fire(must(n.tree(), "md-note"), "on_mouse_down_out", press({ x: 10, y: 300 }), n.cx);
  assert.deepEqual([n.view.text, noteBoxOf(n), n.view.boxOpen()], [BLOCK_NOTES, null, false], "the box");
});

test("a press on a block's card lets a picked picture go", async () => {
  files.set(`${DIR}/a.png`, SHOT);
  const m = await widePage("![a](a.png)\n\n```\nx\n```\n\n{>>why?<<}\n\nEnd\n", { 0: 60, 1: CODE_H, 3: 38 });
  await flush();
  const picture = keyAt(m, 0), code = keyOfKind(m, "code");
  m.view.pick(picture, 0, m.cx);
  assert.deepEqual(pickedNow(m), [picture, 0]);
  cardPress(m, `md-card-${code}-0`);
  assert.deepEqual([pickedNow(m), ringsOf(m), frameOf(m, code) !== null], [null, [], true]);
});

test("a paragraph made only comments while it is edited shows them as its own cards and count, not as the code block's above it, until it is left", async () => {
  const doc = "```\nx\n```\n\nWords\n\nEnd {==e==}{>>on end<<}\n";
  for (const [open, wide] of [[widePage, true], [narrowPage, false]]) {
    reset();
    const m = await open(doc, { 0: CODE_H, 1: 38, 2: 38 }), [code, words] = [keyAt(m, 0), keyAt(m, 1)];
    await openKey(m, words);
    m.view.field.select(0, 5);
    for (const ch of "{>>n<<}") m.view.field.type(ch, m.cx);
    m.view.commit(m.cx);
    const counts = () => [code, words].map(k => m.view.data.get(k)?.notes ?? 0);
    const cards = () => cardsOf(m).map(n => n.id).filter(id => !id.startsWith(`md-card-${keyAt(m, 2)}`));
    assert.equal(m.view.activeKey, words);
    if (wide) assert.deepEqual(cards(), [`md-card-${words}-0`], "edited: one card, the paragraph's");
    else assert.deepEqual(counts(), [0, 1], "edited: one count, the paragraph's");
    escape(m);
    assert.equal(m.view.at.has(words), false, "left: hidden");
    if (wide) assert.deepEqual(cards(), [`md-card-${code}-0`], "left: the code block's");
    else assert.equal(counts()[0], 1, "left: the code block's");
  }
});

test("Resolve on a block's active card takes the comment out as one entry; its undo brings it back with its time and opens nothing, the last one takes its paragraph", async () => {
  const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
  const table = keyOfKind(m, "table");
  cardPress(m, `md-card-${table}-0`);
  fire(must(m.tree(), `md-card-${table}-0-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  const one = BLOCK_NOTES.replace("{>>table one<<} ", "");
  assert.deepEqual([m.view.text, frameOf(m, table), blockCard(m, table, 1)], [one, null, null]);
  assert.equal(textOf(must(blockCard(m, table, 0), `md-card-${table}-0-text`)).trim(), "table two");
  cardPress(m, `md-card-${table}-0`);
  fire(must(m.tree(), `md-card-${table}-0-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  assert.equal(m.view.text, one.replace("{>>table two<<}\n\n", ""), "the last one: its paragraph goes");
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, m.view.activeKey, m.view.handle.focused], [one, null, true], "undo opens nothing");
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, m.view.activeKey], [BLOCK_NOTES, null]);
  rootKey(m, "cmd-shift-z");
  assert.deepEqual([m.view.text, m.view.activeKey], [one, null], "nor does redo");
});

test("in a narrow pane a commented code block, diagram and table each show their count level with their top; its card edits in the floating box over the block and resolves; the footer counts them", async () => {
  await atTime(NOW, async () => {
    const m = await narrowPage(BLOCK_NOTES, NOTED_SIZES);
    const t = m.tree(), [code, diagram, table] = ["code", "mermaid", "table"].map(k => keyOfKind(m, k));
    assert.deepEqual([code, diagram, table].map(k => textOf(must(t, `md-notes-${k}`)).trim()), ["2", "2", "2"]);
    assert.deepEqual(cardsOf(m, t), [], "no margin");
    assert.equal(textOf(must(t, "md-comments")), "8 comments", "the footer counts the blocks' comments too");
    for (const key of [diagram, table]) assert.equal(m.view.data.get(key).notesY, m.view.data.get(key).space, "level with the block's top");
    const chip = m.view.chipIn(m.view.data.get(code)), d = m.view.data.get(code);
    assert.ok(d.notesX + NOTES.w <= chip.x, "beside the language chip, not over it");
    const countOf = async key => clickAt(m, { x: leftOf(m) + m.view.data.get(key).notesX + 5, y: pageTop(m, key) + m.view.data.get(key).notesY + 5 });
    await countOf(code);
    let card = must(m.tree(), "md-notes-card");
    assert.deepEqual([textOf(must(card, "md-note-0")), textOf(must(card, "md-note-1"))], ["8:51 PM why one? Edit Resolve", "Nov 15 and here Edit Resolve"]);
    assert.equal(m.view.activeKey, null);
    cardPress(m, "md-note-edit-1");
    const box = must(m.tree(), "md-note"), top = pageTop(m, code) + d.space, over = top - BAR.gap - NOTE_BOX.h;
    assert.deepEqual([box.style.top, box.style.left, box.style.key_context], [over >= BAR.margin ? over : top + BAR.gap, leftOf(m), NOTE]);
    assert.deepEqual([m.view.noteField.value(), m.view.noteField.focused, cardOf(m), frameOf(m, code) !== null], ["and here", true, null, true]);
    writeNote(m, "and there");
    act(m, "mdb-note-save");
    assert.deepEqual([m.view.text, noteBoxOf(m)], [BLOCK_NOTES.replace("09:00 | and here", "09:00 | and there"), null]);
    await countOf(diagram);
    cardPress(m, "md-note-resolve-0");
    assert.equal(m.view.text, BLOCK_NOTES.replace("09:00 | and here", "09:00 | and there").replace("{>>first on the diagram<<}\n", ""));
    assert.equal(textOf(must(m.tree(), `md-notes-${diagram}`)).trim(), "1");
    await countOf(table);
    cardPress(m, "md-note-edit-0");
    act(m, "mdb-note-cancel");
    assert.deepEqual([noteBoxOf(m), m.view.text.includes("{>>table one<<}")], [null, true], "Escape cancels");
  });
});

test("a file that can't be edited shows a block's comments without buttons, in the margin and in a narrow pane's card", async () => {
  const doc = "```\nx\n```\n\n{>>first<<}\n";
  const m = await mountReadOnly({ disk: doc });
  viewportOf(m, NARROW_PANE);
  await heights(m, { 0: CODE_H });
  const code = keyOfKind(m, "code");
  await clickAt(m, { x: leftOf(m) + m.view.data.get(code).notesX + 5, y: pageTop(m, code) + m.view.data.get(code).notesY + 5 });
  const card = must(m.tree(), "md-notes-card");
  assert.deepEqual([textOf(must(card, "md-note-0")), find(card, "md-note-edit-0"), find(card, "md-note-resolve-0")], ["first", null, null]);
  reset();
  const w = await mountReadOnly({ disk: doc });
  viewportOf(w, WIDE_PANE);
  await heights(w, { 0: CODE_H });
  const key = keyOfKind(w, "code");
  cardPress(w, `md-card-${key}-0`);
  assert.deepEqual([frameOf(w, key), find(w.tree(), `md-card-${key}-0-resolve`), w.view.at.has(notesOf(w, key))], [null, null, false], "hidden there too");
});

test("back from the Markdown view with the caret in a block's comments, Reading opens nothing, shows the block and the page has the keyboard", async () => {
  const doc = "Intro\n\n```\nx\n```\n\n{>>n<<}\n\nEnd\n";
  const m = await page(doc, { 0: 24, 1: CODE_H, 3: 38 });
  await m.key("cmd-e");
  m.view.source.select(doc.indexOf("{>>n") + 3);
  m.view.handle.focused = false;
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, m.view.activeKey, m.view.reveal?.key, m.view.handle.focused], ["reading", null, keyOfKind(m, "code"), true]);
});

test("the blocks' comments are paired again only when the document changes: not on a draw or a scroll; a block made a diagram keeps them, one made text shows them", async () => {
  const doc = "```js\nx\n```\n\n{>>n<<}\n\nEnd\n";
  const m = await widePage(doc, { 0: CODE_H, 2: 38 });
  const before = noteCounters.pairings;
  m.tree();
  m.view.scrollTo(10, m.cx);
  m.tree();
  m.view.redraw([keyAt(m, 0)], m.cx);
  assert.equal(noteCounters.pairings, before, "none for draws and scrolls");
  state.disk.set(FILE, doc.replace("```js", "```mermaid"));
  await m.touch([FILE]);
  m.tree();
  assert.equal(noteCounters.pairings, before + 1, "once for the new document");
  const diagram = keyOfKind(m, "mermaid");
  assert.deepEqual([m.view.at.has(notesOf(m, diagram)), Boolean(blockCard(m, diagram, 0))], [false, true], "a diagram keeps them");
  state.disk.set(FILE, doc.replace("```js\nx\n```", "Words"));
  await m.touch([FILE]);
  assert.deepEqual([m.view.order.length, Boolean(find(m.tree(), `md-block-${keyAt(m, 1)}`))], [3, true], "after text they are a paragraph again");
});
// Adding a comment to a code block, a diagram or a table: the Comment button beside the language chip, at a table's top
// right and beside a diagram frame's − % + group, and Cmd+Alt+M.
const CMD_ALT_M = { key: "m", modifiers: { ...NO_MODS, platform: true, alt: true } };
const TABLE_H = 14 + 26 + 63;
const buttonOf = (m, key, t = m.tree()) => find(t, `md-block-comment-${key}`);
const buttonsIn = t => all(t, n => /^md-(block|frame)-comment-/.test(n.id ?? "")).map(n => n.id);
// A point inside block `key`'s box, away from its strip and its top right corner.
const overBlock = (m, key) => ({ x: leftOf(m) + 60, y: pageTop(m, key) + m.view.data.get(key).space + 34 });
// The button is placed from its block's left edge, which a grid spreading left of the text column takes with it.
const buttonPoint = (m, key) => {
  const s = must(m.tree(), `md-block-comment-${key}`).style, d = m.view.data.get(key), edge = d.grid ? Math.min(0, d.gridLeft) : 0;
  return { x: leftOf(m) + edge + s.left + s.w / 2, y: pageTop(m, key) + s.top + s.h / 2 };
};
// The pointer comes over the block, then onto its button, and presses it on the page.
async function pressButton(m, key) {
  hover(m, overBlock(m, key));
  const p = buttonPoint(m, key);
  hover(m, p);
  await clickAt(m, p);
}
const newCardOf = (m, t = m.tree()) => find(t, NEW_CARD_ID);
const NEW_CARD_ID = "md-card-new";
const CODE_AND_TABLE = "Intro\n\n```js\nlet a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd\n";
const CODE_AND_TABLE_SIZES = { 0: 24, 1: CODE_H, 2: TABLE_H, 3: 38 };

test("a code block's and a table's Comment button shows while the pointer is over the block: 4 px left of the code block's language chip, which stays put, and 4 px right of the table's grid by its top right corner; hovering redraws that block alone", async () => {
  const m = await page(CODE_AND_TABLE, CODE_AND_TABLE_SIZES);
  const [code, table, intro] = [keyOfKind(m, "code"), keyOfKind(m, "table"), keyAt(m, 0)];
  const chipBefore = m.view.chipIn(m.view.data.get(code)), head = must(m.tree(), `md-code-head-${code}`).kids.length, data = m.view.data.get(code);
  assert.deepEqual(buttonsIn(m.tree()), [], "none without the pointer");
  m.cx.notifiedEntities.length = 0;
  hover(m, overBlock(m, code));
  assert.deepEqual(m.cx.notifiedEntities, [m.view.entities.get(code)], "the block alone draws again");
  assert.equal(m.view.data.get(code), data, "its data stays: nothing is rebuilt");
  let t = m.tree(), button = must(t, `md-block-comment-${code}`);
  const chip = m.view.chipIn(m.view.data.get(code));
  assert.deepEqual(chip, chipBefore, "the chip where it was");
  assert.equal(must(t, `md-code-head-${code}`).kids.length, head, "the strip holds the chip alone");
  assert.deepEqual([button.style.absolute, button.style.left, button.style.top, button.style.w, button.style.h], [true, chip.x - 4 - CHIP.h, chip.y, CHIP.h, CHIP.h], "in the strip, as tall as the chip, 4 px left of it");
  audit(t);
  m.cx.notifiedEntities.length = 0;
  hover(m, overBlock(m, table));
  assert.deepEqual(m.cx.notifiedEntities, [m.view.entities.get(code), m.view.entities.get(table)]);
  t = m.tree();
  assert.equal(buttonOf(m, code, t), null, "off the code block it goes");
  button = must(t, `md-block-comment-${table}`);
  const d = m.view.data.get(table);
  assert.deepEqual([button.style.left, button.style.top, button.style.w, button.style.h], [d.grid.w + 4, d.space + 6, CHIP.h, CHIP.h], "4 px right of the grid, 6 px below its top");
  hover(m, overBlock(m, intro));
  assert.deepEqual(buttonsIn(m.tree()), [], "none over a paragraph");
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  assert.equal(m.view.pointer, null);
  reset();
  const r = await mountReadOnly({ disk: CODE_AND_TABLE });
  viewportOf(r);
  await heights(r, CODE_AND_TABLE_SIZES);
  hover(r, overBlock(r, keyOfKind(r, "code")));
  assert.deepEqual(buttonsIn(r.tree()), [], "not in a file that can't be edited");
});

test("the Comment button follows a scroll under a resting pointer, and shows without the pointer on the code block, table or diagram source being edited", async () => {
  const doc = `Intro\n\n\`\`\`js\nlet a = 1;\n\`\`\`\n\n${paragraphs(2)}\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\`\`\`mermaid\ngraph TD\nA-->B\n\`\`\`\n\n${paragraphs(30)}`;
  const m = await page(doc, { 0: 24, 1: CODE_H, 2: 38, 3: 38, 4: TABLE_H, 5: 14 + 120 }, 300);
  const [code, table, diagram] = ["code", "table", "mermaid"].map(k => keyOfKind(m, k));
  const p = overBlock(m, code);
  hover(m, p);
  assert.ok(buttonOf(m, code));
  m.view.scrollTo(pageTop(m, table) - pageTop(m, code) + m.view.offset, m.cx);
  assert.deepEqual(buttonsIn(m.tree()), [`md-block-comment-${table}`], "the table came under the pointer");
  fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
  m.view.scrollTo(0, m.cx);
  for (const key of [code, table, diagram]) {
    await openKey(m, key);
    fire(must(m.tree(), "md-viewport"), "on_hover", false, m.cx);
    assert.deepEqual(buttonsIn(m.tree()), [`md-block-comment-${key}`], `edited ${m.view.data.get(key).kind}`);
    if (key !== table) {
      const chip = m.view.chipIn(m.view.data.get(key)), s = buttonOf(m, key).style;
      assert.deepEqual([s.left, s.top], [chip.x - 4 - CHIP.h, chip.y], "in the strip");
    }
    escape(m);
  }
});

test("a press on a code block's Comment button opens a new card level with the block, after its cards, and frames the block in the highlight; Enter writes the comment as a last line of its comments, one undo step that opens nothing", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
    const code = keyOfKind(m, "code"), stopped = m.cx.stopped;
    await pressButton(m, code);
    let t = m.tree();
    const card = must(t, NEW_CARD_ID), ids = cardsOf(m, t).map(n => n.id);
    assert.equal(ids.indexOf(NEW_CARD_ID), ids.indexOf(`md-card-${code}-1`) + 1, "after the block's cards");
    const last = blockCard(m, code, 1, t);
    assert.deepEqual([card.style.top, card.style.left, isRaised(card)], [last.style.top + lookOfCard("and here").h + CARDS.gap, WIDE.cardLeft, true]);
    assert.deepEqual([cardInput(card)?.state, m.view.noteField.value(), m.view.noteField.focused, m.view.noteField.options.placeholder], [m.view.noteField, "", true, "Add a comment…"]);
    const frame = frameOf(m, code, t);
    assert.deepEqual([frame.style.border_color, frame.style.border_2, frame.style.rounded], [highlightColor(theme()), true, 8], "the block framed in the highlight colour");
    assert.deepEqual([m.view.activeKey, m.view.boxOpen(), m.cx.stopped - stopped], [null, true, 0], "the block not opened");
    audit(t);
    m.view.handle.focused = false;
    writeNote(m, "looks fine");
    const entries = m.view.history.entries.length;
    saveNote(m);
    const written = BLOCK_NOTES.replace("09:00 | and here<<}", "09:00 | and here<<}\n{>>2026-11-16 22:00 | looks fine<<}");
    t = m.tree();
    assert.equal(m.view.text, written);
    assert.deepEqual([m.view.history.entries.length, newCardOf(m, t), frameOf(m, code, t), m.view.activeKey, m.view.handle.focused], [entries + 1, null, null, null, true]);
    assert.deepEqual([textOf(must(t, `md-card-${code}-2-text`)).trim(), textOf(must(t, `md-card-${code}-2-time`)).trim(), isRaised(blockCard(m, code, 2, t))], ["looks fine", "10:00 PM", false], "its card, not active");
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, m.view.activeKey, newCardOf(m), blockCard(m, code, 2)], [BLOCK_NOTES, null, null, null], "undo takes it out and opens nothing");
    rootKey(m, "cmd-shift-z");
    assert.deepEqual([m.view.text, m.view.activeKey], [written, null], "redo writes it back");
  });
});

test("a code block's first comment is a paragraph after it, a blank line between; Escape and an empty Enter write nothing and give the page the keyboard back", async () => {
  await atTime(NOW, async () => {
    const doc = "Intro {==x==}{>>n<<}.\n\n```\ncode\n```\n\nEnd\n";
    const m = await widePage(doc, { 0: 24, 1: CODE_H, 2: 38 });
    const code = keyOfKind(m, "code");
    for (const close of [() => act(m, "mdb-note-cancel"), () => { writeNote(m, "  "); saveNote(m); }]) {
      await pressButton(m, code);
      assert.ok(newCardOf(m) && frameOf(m, code));
      m.view.handle.focused = false;
      close();
      assert.deepEqual([newCardOf(m), frameOf(m, code), m.view.text, m.view.history.canUndo, m.view.handle.focused, m.view.boxOpen()], [null, null, doc, false, true, false]);
    }
    await pressButton(m, code);
    assert.equal(newCardOf(m).style.top, stacked([[28, lookOfCard("n").h], [levelWith(m, code), cardLook({ text: "", header: true, full: true }).h]])[1], "level with the block's top, below the card above");
    writeNote(m, "not this");
    m.view.handle.focused = false;
    fire(newCardOf(m), "on_mouse_down_out", press({ x: 10, y: 400 }), m.cx);
    assert.deepEqual([newCardOf(m), frameOf(m, code), m.view.text, m.view.handle.focused], [null, null, doc, true], "a press outside the card closes it, writing nothing");
    await pressButton(m, code);
    writeNote(m, "first");
    saveNote(m);
    const first = "Intro {==x==}{>>n<<}.\n\n```\ncode\n```\n\n{>>2026-11-16 22:00 | first<<}\n\nEnd\n";
    assert.equal(m.view.text, first);
    assert.equal(textOf(must(m.tree(), `md-card-${code}-0-text`)).trim(), "first");
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, m.view.activeKey], [doc, null], "undo takes the paragraph too");
  });
});

test("the Comment button of the block being edited keeps it edited with its caret; Enter writes the comment and the field gets the keyboard back there, so does Escape after Cmd+Alt+M", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
    const code = keyOfKind(m, "code");
    await openKey(m, code);
    m.view.field.select(3);
    await pressButton(m, code);
    assert.deepEqual([m.view.activeKey, m.view.field.selection, Boolean(newCardOf(m)), m.view.noteField.focused], [code, { start: 3, end: 3 }, true, true], "still edited, its caret kept");
    m.view.field.focused = false;
    writeNote(m, "x");
    saveNote(m);
    assert.equal(m.view.text, BLOCK_NOTES.replace("09:00 | and here<<}", "09:00 | and here<<}\n{>>2026-11-16 22:00 | x<<}"));
    assert.deepEqual([m.view.activeKey, m.view.field.selection, m.view.field.focused, newCardOf(m)], [code, { start: 3, end: 3 }, true, null]);
    act(m, "mdb-comment");
    assert.ok(newCardOf(m), "Cmd+Alt+M in the code field");
    m.view.field.focused = false;
    act(m, "mdb-note-cancel");
    assert.deepEqual([m.view.activeKey, m.view.field.selection, m.view.field.focused, newCardOf(m), frameOf(m, code)], [code, { start: 3, end: 3 }, true, null, null]);
  });
});

test("a new block comment scrolled out of sight, so no longer drawn, closes on a press on the page and writes nothing", async () => {
  const filler = Array.from({ length: 30 }, (_, i) => `Para ${i}`).join("\n\n");
  const doc = `\`\`\`js\nlet a = 1;\n\`\`\`\n\n${filler}\n`;
  const sizes = Object.fromEntries([[0, CODE_H], ...Array.from({ length: 30 }, (_, i) => [i + 1, 38])]);
  const m = await page(doc, sizes, 300);
  const code = keyAt(m, 0);
  m.view.setSel({ from: code, to: code }, m.cx);
  rootKey(m, "alt-cmd-m", CMD_ALT_M);
  assert.equal(m.view.blockAdd?.key, code);
  m.view.scrollTo(900, m.cx);
  assert.equal(noteBoxOf(m), null, "its box is no longer drawn");
  await clickAt(m, { x: 5, y: 100 });
  assert.deepEqual([m.view.blockAdd, m.view.text], [null, doc], "a press beside the page");
});

test("Cmd+Alt+M comments the code block or diagram source being edited, and with one of them or a table selected as a block the page's alt-cmd-m does; with two blocks, another kind or a file that can't be edited it does nothing", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
    const [code, diagram, table] = ["code", "mermaid", "table"].map(k => keyOfKind(m, k));
    for (const key of [code, diagram]) {
      await openKey(m, key);
      act(m, "mdb-comment");
      assert.deepEqual([Boolean(newCardOf(m)), m.view.blockAdd?.key, frameOf(m, key)?.style.border_color], [true, key, highlightColor(theme())], m.view.data.get(key).kind);
      act(m, "mdb-note-cancel");
      escape(m);
    }
    m.view.setSel({ from: table, to: table }, m.cx);
    rootKey(m, "alt-cmd-m", CMD_ALT_M);
    assert.deepEqual([m.view.blockAdd?.key, Boolean(newCardOf(m)), m.view.noteField.focused], [table, true, true], "one table selected");
    for (const key of ["backspace", "space", "enter", "escape", "cmd-z"]) rootKey(m, key);
    assert.deepEqual([m.view.text, m.view.sel, m.view.offset, m.view.blockAdd?.key], [BLOCK_NOTES, { from: table, to: table }, 0, table], "keys typed into the box reach the page too, which leaves them to the box");
    m.view.handle.focused = false;
    writeNote(m, "on the table");
    saveNote(m);
    assert.equal(m.view.text, BLOCK_NOTES.replace("{>>table one<<} {>>table two<<}", "{>>table one<<} {>>table two<<}\n{>>2026-11-16 22:00 | on the table<<}"));
    assert.deepEqual([m.view.sel, m.view.handle.focused, m.view.activeKey], [{ from: table, to: table }, true, null], "the selection stays, the page has the keyboard");
    m.view.setSel({ from: code, to: table }, m.cx);
    rootKey(m, "alt-cmd-m", CMD_ALT_M);
    assert.deepEqual([m.view.blockAdd, newCardOf(m)], [null, null], "two blocks: nothing");
    m.view.setSel({ from: keyAt(m, 0), to: keyAt(m, 0) }, m.cx);
    rootKey(m, "alt-cmd-m", CMD_ALT_M);
    assert.deepEqual([m.view.blockAdd, newCardOf(m)], [null, null], "a paragraph: nothing");
    m.view.setSel(null, m.cx);
    await openKey(m, keyAt(m, 0));
    act(m, "mdb-comment");
    assert.deepEqual([m.view.note?.kind, m.view.blockAdd], ["add", null], "in a paragraph it is the text comment");
    reset();
    const r = await mountReadOnly({ disk: BLOCK_NOTES });
    viewportOf(r, WIDE_PANE);
    await heights(r, NOTED_SIZES);
    const rc = keyOfKind(r, "code");
    r.view.setSel({ from: rc, to: rc }, r.cx);
    rootKey(r, "alt-cmd-m", CMD_ALT_M);
    assert.deepEqual([r.view.blockAdd, newCardOf(r)], [null, null], "a file that can't be edited");
  });
});

test("a diagram frame's Comment button: level with the − % + group, left of it, as large as the area its presses are taken in, and shown with it; a press opens the new comment and neither pans nor opens the source; none in a file that can't be edited, none on a diagram drawn without a frame", async () => {
  const m = await framed();
  const key = keyAt(m, 2), f = frameOn(m);
  hover(m, { x: 900, y: f.top + 300 });
  let t = m.tree();
  const tools = must(t, `md-frame-tools-${key}`), button = must(t, `md-frame-comment-${key}`);
  assert.deepEqual([button.style.absolute, button.style.top, button.style.right], [true, tools.style.top, 8 + 102 + 6]);
  assert.deepEqual([button.style.w, button.style.h], [FRAME.tools.comment, FRAME.tools.h], "as large as the area its presses are taken in");
  audit(t);
  const p = { x: f.left + f.w - 116 - 13, y: f.top + tools.style.top + 13 };
  down(m, p);
  hover(m, { x: p.x + 40, y: p.y + 40 });
  up(m, { x: p.x + 40, y: p.y + 40 }, { click_count: 0 });
  assert.deepEqual([m.view.frames.has(key), m.view.activeKey], [false, null], "a drag from it doesn't pan");
  hover(m, p);
  await clickAt(m, p);
  t = m.tree();
  assert.deepEqual([m.view.blockAdd?.key, Boolean(noteBoxOf(m)), m.view.frames.has(key), m.view.activeKey, frameOf(m, key, t)?.style.border_color], [key, true, false, null, highlightColor(theme())], "no margin yet: the box over the diagram");
  fire(must(t, "md-note"), "on_mouse_down_out", press({ x: 10, y: 10 }), m.cx);
  assert.deepEqual([noteBoxOf(m), m.view.blockAdd, frameOf(m, key)], [null, null, null], "a press outside the box closes it");
  const stopped = m.cx.stopped;
  fire(must(m.tree(), `md-frame-comment-${key}`), "on_mouse_down:left", press({ x: 5, y: 5 }), m.cx);
  assert.deepEqual([m.cx.stopped - stopped, m.view.blockAdd?.key], [1, key], "the button takes its own press too");
  reset();
  const r = await framed({ readOnly: true });
  hover(r, { x: 900, y: frameOn(r).top + 300 });
  assert.deepEqual([Boolean(find(r.tree(), `md-frame-tools-${keyAt(r, 2)}`)), buttonsIn(r.tree())], [true, []], "a file that can't be edited: zoom only");
  reset();
  const n = await page(BLOCK_NOTES, NOTED_SIZES);
  const diagram = keyOfKind(n, "mermaid");
  assert.equal(n.view.data.get(diagram).frameW, 0, "no renderer: no frame");
  hover(n, overBlock(n, diagram));
  assert.deepEqual(buttonsIn(n.tree()), []);
});

test("in a narrow pane, and in a file with no comment yet, the new comment is a box over the block's top edge, under it at the top of the pane; Enter writes the time too and the first comment makes room for the margin", async () => {
  await atTime(NOW, async () => {
    const doc = "```js\nlet a = 1;\n```\n\nMiddle\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd\n";
    const m = await narrowPage(doc, { 0: CODE_H, 1: 38, 2: TABLE_H, 3: 38 });
    const [code, table] = [keyOfKind(m, "code"), keyOfKind(m, "table")];
    for (const key of [code, table]) {
      await pressButton(m, key);
      const box = must(m.tree(), "md-note"), top = pageTop(m, key) + m.view.data.get(key).space, over = top - BAR.gap - NOTE_BOX.h;
      assert.deepEqual([box.style.top, box.style.left, box.style.key_context, newCardOf(m)], [over >= BAR.margin ? over : top + BAR.gap, leftOf(m), NOTE, null]);
      assert.deepEqual([all(box, n => n.kind === "textarea")[0].state, m.view.noteField.focused], [m.view.noteField, true]);
      if (key === code) assert.equal(box.style.top, top + BAR.gap, "the code block is at the top of the pane: under its edge");
      else assert.equal(box.style.top, over, "over the table's top edge");
      act(m, "mdb-note-cancel");
    }
    await pressButton(m, table);
    writeNote(m, "why a table?");
    act(m, "mdb-note-save");
    assert.equal(m.view.text, doc.replace("| 1 | 2 |\n", "| 1 | 2 |\n\n{>>2026-11-16 22:00 | why a table?<<}\n"));
    assert.deepEqual([noteBoxOf(m), frameOf(m, table), m.view.margin], [null, null, null], "an 800 px pane has no margin");
    assert.equal(textOf(must(m.tree(), `md-notes-${table}`)).trim(), "1");
    await pressButton(m, code);
    writeNote(m, "on code");
    saveNote(m);
    for (const key of [table, code]) {
      hover(m, overBlock(m, key));
      const d = m.view.data.get(key), s = buttonOf(m, key).style;
      if (key === code) assert.deepEqual([s.left, s.top], [d.notesX - 4 - CHIP.h, d.notesY], "left of the block's count, which would be under it");
      else assert.deepEqual([s.left, s.top, d.notesX > s.left + CHIP.h], [d.grid.w + 4, d.space + 6, true], "right of the grid, clear of the count at the column's edge");
      hover(m, buttonPoint(m, key));
      assert.equal(m.view.hit(buttonPoint(m, key)).on, "comment");
    }
    assert.ok(m.view.data.get(code).notesX + NOTES.w <= m.view.chipIn(m.view.data.get(code)).x, "the code block's count beside its chip");
    reset();
    const w = await widePage(doc, { 0: CODE_H, 1: 38, 2: TABLE_H, 3: 38 });
    const wc = keyOfKind(w, "code");
    assert.equal(w.view.margin, null, "no comment yet: no margin");
    await pressButton(w, wc);
    assert.ok(noteBoxOf(w), "the box");
    writeNote(w, "first");
    saveNote(w);
    assert.deepEqual([w.view.text.includes("```\n\n{>>2026-11-16 22:00 | first<<}\n\nMiddle"), Boolean(w.view.margin), Boolean(blockCard(w, wc, 0))], [true, true, true], "then the margin, with its card");
  });
});

test("one comment box at a time: a Comment press while a text comment is being written, or a block's comment edited, closes that one writing nothing", async () => {
  await atTime(NOW, async () => {
    const doc = "A {==b==}{>>first<<} c.\n\nHello world.\n\n```\ncode\n```\n\n{>>on code<<}\n\nEnd\n";
    const m = await widePage(doc, { 0: 24, 1: 38, 2: CODE_H, 4: 38 });
    const code = keyOfKind(m, "code");
    await openBlock(m, 1);
    await selectByMouse(m, 6, 11);
    act(m, "mdb-comment");
    writeNote(m, "never");
    assert.ok(newCardOf(m) && m.view.note);
    await pressButton(m, code);
    assert.deepEqual([m.view.note, m.view.activeKey, m.view.blockAdd?.key, m.view.text, m.view.noteField.value()], [null, null, code, doc, ""], "the text comment closed, the block's opened");
    act(m, "mdb-note-cancel");
    cardPress(m, `md-card-${code}-0`);
    cardPress(m, `md-card-${code}-0-edit`);
    writeNote(m, "changed");
    await pressButton(m, code);
    assert.deepEqual([m.view.blockNote, m.view.blockAdd?.key, m.view.text, m.view.noteField.value()], [null, code, doc, ""], "the edit closed");
  });
});

test("the Comment button takes its own press, so a table's never reaches the source field under it while the table is edited; a press on it while another block is edited ends that editing", async () => {
  const m = await page(CODE_AND_TABLE, CODE_AND_TABLE_SIZES);
  const [code, table] = [keyOfKind(m, "code"), keyOfKind(m, "table")];
  await openKey(m, table);
  m.view.field.select(2);
  const button = must(m.tree(), `md-block-comment-${table}`), stopped = m.cx.stopped;
  fire(button, "on_mouse_down:left", press({ x: 5, y: 5 }), m.cx);
  fire(button, "on_mouse_up:left", press({ x: 5, y: 5 }), m.cx);
  assert.deepEqual([m.cx.stopped - stopped, m.view.blockAdd?.key, m.view.activeKey, m.view.field.selection], [2, table, table, { start: 2, end: 2 }]);
  act(m, "mdb-note-cancel");
  hover(m, overBlock(m, code));
  m.view.handle.focused = false;
  fire(must(m.tree(), `md-block-comment-${code}`), "on_mouse_down:left", press({ x: 5, y: 5 }), m.cx);
  assert.deepEqual([m.view.activeKey, m.view.blockAdd?.key], [null, code], "the table no longer edited");
  act(m, "mdb-note-cancel");
  assert.equal(m.view.handle.focused, true, "the page has the keyboard after");
});

test("a press on the text of a block's card edits it at once, as a text comment's card does; in a narrow pane the frame goes with the floating box", async () => {
  const m = await widePage(BLOCK_NOTES, NOTED_SIZES);
  const code = keyOfKind(m, "code"), id = `md-card-${code}-1`;
  cardPress(m, `${id}-text`);
  await flush();
  const card = blockCard(m, code, 1);
  assert.deepEqual([Boolean(find(card, `${id}-input`)), m.view.noteField.value(), m.view.noteField.focused, frameOf(m, code) !== null], [true, "and here", true, true]);
  reset();
  const n = await narrowPage(BLOCK_NOTES, NOTED_SIZES), nk = keyOfKind(n, "code");
  for (const close of [() => act(n, "mdb-note-cancel"), () => { writeNote(n, "and there"); act(n, "mdb-note-save"); }, () => fire(must(n.tree(), "md-note"), "on_mouse_down_out", press({ x: 10, y: 300 }), n.cx)]) {
    await clickCount(n, 1);
    cardPress(n, "md-note-edit-1");
    assert.ok(noteBoxOf(n) && frameOf(n, nk));
    close();
    assert.deepEqual([noteBoxOf(n), frameOf(n, nk), n.view.blockNote], [null, null, null]);
  }
  assert.equal(n.view.text, BLOCK_NOTES.replace("09:00 | and here", "09:00 | and there"));
});

const TALL_LINES = Array.from({ length: 60 }, (_, i) => `let a${i} = ${i};`);
const TALL_CODE = `\`\`\`js\n${TALL_LINES.join("\n")}\n\`\`\``;
const TALL_H = 14 + 26 + CODE_HEAD + TALL_LINES.length * 19.5;
const edgeOf = (m, key) => pageTop(m, key) + m.view.data.get(key).space;

test("Cmd+Alt+M low in a code block taller than the pane scrolls the page the least that shows its top edge with the box under it; Escape and Enter give the field the keyboard with its caret on the pane again", async () => {
  const m = await narrowPage(`Intro\n\n${TALL_CODE}\n\n${paragraphs(20)}`, { 0: 24, 1: TALL_H });
  const code = keyOfKind(m, "code"), caret = TALL_LINES.slice(0, 50).join("\n").length;
  const caretOnPane = () => {
    const y = 28 + m.view.caretTop(m.view.at.get(code)) - m.view.offset;
    return y >= 0 && y < 600;
  };
  await openKey(m, code);
  m.view.field.select(caret);
  for (const close of [() => act(m, "mdb-note-cancel"), () => { writeNote(m, "long"); saveNote(m); }]) {
    m.view.scrollTo(m.view.offset + edgeOf(m, code) + 500, m.cx);
    assert.deepEqual([edgeOf(m, code), caretOnPane()], [-500, true], "the block's top above the pane, its caret on it");
    act(m, "mdb-comment");
    assert.deepEqual([edgeOf(m, code), noteBoxOf(m)?.style.top, m.view.noteField.focused], [REVEAL.top, REVEAL.top + BAR.gap, true], "the top edge on the pane, the box under it");
    m.view.field.focused = false;
    close();
    assert.deepEqual([m.view.activeKey, m.view.field.selection, m.view.field.focused, caretOnPane()], [code, { start: caret, end: caret }, true, true], "the caret back on the pane");
  }
  assert.ok(m.view.text.includes("```\n\n{>>"), "the comment written");
});

test("alt-cmd-m with a block selected whose top is below or above the pane scrolls the page the least that shows its new card", async () => {
  const doc = `${paragraphs(30)}\n${TALL_CODE}\n\n{>>on code<<}\n\n${paragraphs(10)}`;
  const w = await widePage(doc, { ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i, 38])), 30: TALL_H });
  const wc = keyOfKind(w, "code"), newH = cardLook({ text: "", header: true, full: true }).h;
  w.view.setSel({ from: wc, to: wc }, w.cx);
  assert.ok(edgeOf(w, wc) > 600 + 200, "below the pane");
  rootKey(w, "alt-cmd-m", CMD_ALT_M);
  let card = newCardOf(w);
  assert.deepEqual([card?.style.top - w.view.offset + newH, w.view.noteField.focused], [600 - REVEAL.bottom, true], "the new card at the pane's foot");
  act(w, "mdb-note-cancel");
  w.view.scrollTo(w.view.offset + edgeOf(w, wc) + 800, w.cx);
  assert.equal(edgeOf(w, wc), -800);
  rootKey(w, "alt-cmd-m", CMD_ALT_M);
  card = newCardOf(w);
  assert.deepEqual([card?.style.top - w.view.offset, w.view.sel], [REVEAL.top, { from: wc, to: wc }], "the new card at the pane's top, after the block's card");
});

test("the Markdown view forgets the pointer: back in Reading no Comment button, nor a diagram frame's − % + group, shows until the pointer comes over its block again", async () => {
  const m = await page(CODE_AND_TABLE, CODE_AND_TABLE_SIZES);
  const code = keyOfKind(m, "code");
  hover(m, overBlock(m, code));
  assert.ok(buttonOf(m, code));
  await m.key("cmd-e");
  await m.key("cmd-e");
  assert.deepEqual([m.view.mode, buttonsIn(m.tree())], ["reading", []]);
  hover(m, overBlock(m, code));
  assert.ok(buttonOf(m, code), "the pointer over it again");
  reset();
  const f = await framed(), key = keyAt(f, 2), over = () => hover(f, { x: 900, y: frameOn(f).top + 300 });
  over();
  assert.ok(find(f.tree(), `md-frame-tools-${key}`));
  await f.key("cmd-e");
  await f.key("cmd-e");
  await drawn(f);
  assert.deepEqual([f.view.mode, Boolean(find(f.tree(), `md-frame-tools-${key}`))], ["reading", false]);
  over();
  assert.ok(find(f.tree(), `md-frame-tools-${key}`), "the pointer over it again");
});

// A picture's comment is written around it, `{==![alt](address)==}{>>…<<}`; the picture shows a frame, the comment a card.
const PIC_NOTE = "{>>2026-11-16 20:51 | why this one?<<}", C_NOTE = "{>>2026-11-15 09:00 | and c<<}";
// a bare, b and c commented, d highlighted with no comment and missing.
const PIC_ROW = `# Title\n\n![a](a.png) {==![b](b.png)==}${PIC_NOTE} {==![c](c.png)==}${C_NOTE} {==![d](gone.png)==}\n\nBye\n`;
const PIC_STACK = `# Title\n\n{==![a](a.png)==}${PIC_NOTE}\n![b](b.png)\n{==![c](c.png)==}${C_NOTE}\n\nBye\n`;
const TALL_SHOT = png(2000, 400);
// Pictures a, b and c loaded and every block measured, in a pane `width` wide; `tall` ones are wider than the column,
// so each takes a row of its own.
async function notedPictures(disk, { width = WIDE_PANE, tall = false } = {}) {
  for (const name of ["a", "b", "c"]) files.set(`${DIR}/${name}.png`, tall ? TALL_SHOT : SHOT);
  const m = await mount({ disk });
  viewportOf(m, width, 600);
  await flush();
  const sizes = {};
  m.view.blocks.forEach((b, i) => {
    const d = m.view.data.get(b.key);
    sizes[i] = d.look === "picture" ? d.space + d.pictureH : 30;
  });
  await heights(m, sizes);
  return m;
}
const onPic = (m, n, i = 1) => {
  const d = m.view.data.get(keyAt(m, i)), box = pictureBox(m, n, i);
  return { x: leftOf(m) + d.depth * INDENT + box.x + 5, y: topOf(m, i) + d.space + box.y + 5 };
};
const picFrame = (m, n, i = 1, t = m.tree()) => find(t, `md-pictures-${keyAt(m, i)}-${n}-comment`);
const frameColor = (m, n, i = 1, t = m.tree()) => picFrame(m, n, i, t)?.style.border_color ?? null;
// Where a card level with picture n's top goes, in the scrolled page.
const picLevel = (m, n, i = 1) => levelWith(m, keyAt(m, i)) + pictureBox(m, n, i).y;

test("a paragraph of pictures holding commented ones is still pictures: a commented or highlighted picture framed 2 px in the highlight colour on its box's edge, a failed box's frame rounded; each comment's card level with its picture's top, side by side or stacked; no markdown drawn", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), t = m.tree(), light = highlightColor(theme());
    assert.equal(m.view.doc.blocks[1].image, true, "a paragraph of pictures");
    assert.ok(find(t, picsOf(m)), "drawn as pictures");
    assert.deepEqual(all(blockAt(m, 1, t), n => n.kind === "textview" || n.kind === "textarea"), [], "never as text");
    assert.deepEqual([0, 1, 2, 3].map(n => frameColor(m, n, 1, t)), [null, light, light, light], "b and c commented, d highlighted");
    const b = pictureBox(m, 1), frame = picFrame(m, 1, 1, t);
    assert.deepEqual([frame.style.left, frame.style.top, frame.style.w, frame.style.h, frame.style.border_2, frame.style.rounded], [b.x, b.y, b.w, b.h, true, undefined]);
    assert.equal(picFrame(m, 3, 1, t).style.rounded, 8, "the box of a picture that can't be shown, rounded as it is");
    assert.deepEqual(cardsOf(m, t).map(n => n.id), [`md-card-${key}-0`, `md-card-${key}-1`], "a card a comment, none for the highlight alone");
    assert.deepEqual(cardsOf(m, t).map(n => n.style.top), stacked([[picLevel(m, 1), lookOfCard("why this one?").h], [picLevel(m, 2), lookOfCard("and c").h]]), "level with the row's top, in order");
    assert.deepEqual([0, 1].map(n => [textOf(must(t, `md-card-${key}-${n}-time`)).trim(), textOf(must(t, `md-card-${key}-${n}-text`)).trim()]), [["8:51 PM", "why this one?"], ["Nov 15", "and c"]]);
    audit(t);
    reset();
    const s = await notedPictures(PIC_STACK, { tall: true });
    assert.ok(pictureBox(s, 2).y > pictureBox(s, 0).y + lookOfCard("why this one?").h + CARDS.gap, "stacked, a row each");
    assert.deepEqual(cardsOf(s).map(n => n.style.top), [picLevel(s, 0), picLevel(s, 2)], "each level with its picture's top");
  });
});

test("in a narrow pane a paragraph of pictures shows its comments' count level with its top; its card names each picture by its alt text, else its file's name, never its markdown; Edit opens the box over that picture, Resolve takes the comment off", async () => {
  await atTime(NOW, async () => {
    const doc = `# Title\n\n{==![](a.png)==}${PIC_NOTE} {==![The c](c.png)==}${C_NOTE}\n\nBye\n`;
    const m = await notedPictures(doc, { width: NARROW_PANE }), key = keyAt(m, 1), d = m.view.data.get(key);
    assert.deepEqual([m.view.margin, d.notes, d.notesY, textOf(badgeOf(m, 1)).trim()], [null, 2, d.space, "2"]);
    await clickCount(m, 1);
    const entries = [0, 1].map(n => textOf(must(cardOf(m), `md-note-${n}`)));
    assert.ok(entries[0].startsWith("a.png") && entries[0].includes("why this one?"), entries[0]);
    assert.ok(entries[1].startsWith("The c") && entries[1].includes("and c"), entries[1]);
    assert.ok(entries.every(e => !/!\[|\]\(|\{==|\{>>/.test(e)), "no markdown");
    cardPress(m, "md-note-edit-1");
    const box = must(m.tree(), "md-note");
    assert.deepEqual([box.style.left, box.style.top], [leftOf(m) + pictureBox(m, 1).x, pictureTop(m, 1) - BAR.gap - NOTE_BOX.h], "over the picture's top edge, at its left");
    assert.deepEqual([m.view.noteField.value(), m.view.noteField.focused, frameColor(m, 1), cardOf(m)], ["and c", true, deepHighlightColor(theme()), null]);
    writeNote(m, "changed c");
    saveNote(m);
    const edited = doc.replace("09:00 | and c", "09:00 | changed c");
    assert.deepEqual([m.view.text, noteBoxOf(m), frameColor(m, 1)], [edited, null, highlightColor(theme())], "saved; the box closed, the comment no longer active");
    await clickCount(m, 1);
    cardPress(m, "md-note-resolve-0");
    assert.deepEqual([m.view.text, m.view.doc.blocks[1].image, m.view.data.get(key).notes], [edited.replace(`{==![](a.png)==}${PIC_NOTE}`, "![](a.png)"), true, 1]);
  });
});

test("a press on a picture comment's card makes it active, the card raised and the picture's frame deep, picking nothing and letting a picked picture go; Escape and a press elsewhere end it", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), deep = deepHighlightColor(theme()), light = highlightColor(theme());
    await clickAt(m, onPic(m, 0));
    assert.deepEqual(pickedNow(m), [key, 0]);
    cardPress(m, `md-card-${key}-0`);
    let t = m.tree();
    assert.deepEqual([isRaised(blockCard(m, key, 0, t)), frameColor(m, 1, 1, t), frameColor(m, 2, 1, t)], [true, deep, light]);
    assert.equal(frameOf(m, key, t), null, "the picture framed, not the whole block");
    assert.deepEqual([m.view.picked, floatOf(m), ringsOf(m, t), m.view.activeKey], [null, null, [], null], "nothing picked");
    rootKey(m, "escape");
    t = m.tree();
    assert.deepEqual([isRaised(blockCard(m, key, 0, t)), frameColor(m, 1, 1, t)], [false, light], "Escape ends it");
    cardPress(m, `md-card-${key}-1`);
    assert.deepEqual([isRaised(blockCard(m, key, 1)), frameColor(m, 2)], [true, deep]);
    await clickAt(m, { x: leftOf(m) + 10, y: topOf(m, 2) + 20 });
    assert.deepEqual([isRaised(blockCard(m, key, 1)), frameColor(m, 2)], [false, light], "a press elsewhere ends it");
  });
});

test("in the margin a press on a commented picture picks it, its ring outside its frame and its float showing, and makes its comment active; picking another picture ends it, Escape ends both; in a narrow pane only the float shows", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), deep = deepHighlightColor(theme()), light = highlightColor(theme());
    await clickAt(m, onPic(m, 1));
    let t = m.tree();
    assert.deepEqual([pickedNow(m), Boolean(floatOf(m)), ringsOf(m, t), frameColor(m, 1, 1, t), isRaised(blockCard(m, key, 0, t))], [[key, 1], true, [`md-pictures-${key}-1-picked`], deep, true]);
    rootKey(m, "right");
    t = m.tree();
    assert.deepEqual([pickedNow(m), frameColor(m, 1, 1, t), isRaised(blockCard(m, key, 0, t)), isRaised(blockCard(m, key, 1, t))], [[key, 2], light, false, false], "picking another ends it");
    await clickAt(m, onPic(m, 2));
    assert.deepEqual([frameColor(m, 2), isRaised(blockCard(m, key, 1))], [deep, true]);
    rootKey(m, "escape");
    t = m.tree();
    assert.deepEqual([m.view.picked, frameColor(m, 2, 1, t), isRaised(blockCard(m, key, 1, t))], [null, light, false], "Escape lets both go");
    await clickAt(m, onPic(m, 1));
    cardPress(m, `md-card-${key}-0`);
    assert.deepEqual([m.view.picked, floatOf(m), isRaised(blockCard(m, key, 0))], [null, null, true], "a press on its card: the comment alone");
    await clickAt(m, onPic(m, 1));
    rightClickAt(m, { x: leftOf(m) + 10, y: topOf(m, 2) + 20 });
    assert.deepEqual([m.view.picked, isRaised(blockCard(m, key, 0)), frameColor(m, 1)], [null, false, light], "a right-press elsewhere lets both go");
    m.view.locked = "Read-only: unusual characters";
    await clickAt(m, onPic(m, 1));
    assert.deepEqual([pickedNow(m), isRaised(blockCard(m, key, 0))], [[key, 1], false], "a file that can't be edited: picked, its card as it was");
    reset();
    const n = await notedPictures(PIC_ROW, { width: NARROW_PANE });
    await clickAt(n, onPic(n, 1));
    t = n.tree();
    assert.deepEqual([pickedNow(n), Boolean(floatOf(n)), find(t, "md-card-float"), frameColor(n, 1, 1, t), cardOf(n)], [[keyAt(n, 1), 1], true, null, light, null], "the float alone");
  });
});

test("a picture's comment is edited on its card, Enter keeping its time as one undo step and Escape leaving it, and resolved, the paragraph still pictures; undo and redo of each pick the picture", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), edited = PIC_ROW.replace("20:51 | why this one?", "20:51 | why b?");
    cardPress(m, `md-card-${key}-0-text`);
    assert.deepEqual([cardInput(blockCard(m, key, 0))?.state, m.view.noteField.value(), m.view.noteField.focused], [m.view.noteField, "why this one?", true], "edited on its card");
    writeNote(m, "not this");
    act(m, "mdb-note-cancel");
    assert.deepEqual([m.view.text, isRaised(blockCard(m, key, 0)), cardInput(blockCard(m, key, 0))], [PIC_ROW, true, null], "Escape leaves it, active");
    cardPress(m, `md-card-${key}-0-edit`);
    writeNote(m, "why b?");
    saveNote(m);
    assert.deepEqual([m.view.text, m.view.history.entries.length, isRaised(blockCard(m, key, 0))], [edited, 1, true]);
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, pickedNow(m), m.view.activeKey], [PIC_ROW, [key, 1], null], "undo picks the picture");
    rootKey(m, "cmd-shift-z");
    assert.deepEqual([m.view.text, pickedNow(m)], [edited, [key, 1]], "and redo");
    cardPress(m, `md-card-${key}-1`);
    cardPress(m, `md-card-${key}-1-resolve`);
    const resolved = edited.replace(`{==![c](c.png)==}${C_NOTE}`, "![c](c.png)");
    assert.deepEqual([m.view.text, m.view.doc.blocks[1].image, m.view.history.entries.length, cardsOf(m).map(n => n.id)], [resolved, true, 2, [`md-card-${key}-0`]]);
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, pickedNow(m)], [edited, [key, 2]]);
  });
});

test("a picture's comment saved emptied is resolved: its highlight and comment go, the paragraph still pictures, one undo step that picks the picture", async () => {
  const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), resolved = PIC_ROW.replace(`{==![c](c.png)==}${C_NOTE}`, "![c](c.png)");
  cardPress(m, `md-card-${key}-1`);
  cardPress(m, `md-card-${key}-1-edit`);
  writeNote(m, "  ");
  saveNote(m);
  assert.deepEqual([m.view.text, m.view.doc.blocks[1].image, m.view.history.entries.length, m.view.blockNote, cardsOf(m).map(n => n.id)], [resolved, true, 1, null, [`md-card-${key}-0`]]);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], [PIC_ROW, [key, 2]]);
});

test("the picture float's first button is Comment: in the margin a new card opens level with the picture's top, the picture framed in the highlight colour, the float staying; Enter wraps exactly that picture with the stamped comment, one undo step, the picture still picked; Cmd+Alt+M does the same", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1), light = highlightColor(theme());
    await clickAt(m, onPic(m, 0));
    assert.deepEqual(floatButtons(m), ["comment", "change", "alt", "copy", "open", "delete"]);
    pictureButton(m, "comment");
    let t = m.tree();
    const card = must(t, NEW_CARD_ID);
    assert.deepEqual(cardsOf(m, t).map(n => n.id), [NEW_CARD_ID, `md-card-${key}-0`, `md-card-${key}-1`], "before the cards of the pictures after it");
    assert.deepEqual([card.style.top, isRaised(card), cardInput(card)?.state, m.view.noteField.value(), m.view.noteField.focused], [picLevel(m, 0), true, m.view.noteField, "", true]);
    assert.deepEqual([frameColor(m, 0, 1, t), Boolean(floatOf(m)), pickedNow(m)], [light, true, [key, 0]], "framed, the float staying");
    audit(t);
    writeNote(m, "why a?");
    m.view.handle.focused = false;
    saveNote(m);
    const written = PIC_ROW.replace("![a](a.png)", "{==![a](a.png)==}{>>2026-11-16 22:00 | why a?<<}");
    t = m.tree();
    assert.deepEqual([m.view.text, m.view.history.entries.length, pickedNow(m), newCardOf(m, t), Boolean(floatOf(m)), m.view.handle.focused], [written, 1, [key, 0], null, true, true]);
    assert.deepEqual([textOf(must(t, `md-card-${key}-0-text`)).trim(), isRaised(blockCard(m, key, 0, t))], ["why a?", false], "its card, not active");
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, pickedNow(m)], [PIC_ROW, [key, 0]], "undo takes it out, the picture picked");
    rootKey(m, "alt-cmd-m", CMD_ALT_M);
    assert.deepEqual([Boolean(newCardOf(m)), m.view.noteField.focused, frameColor(m, 0)], [true, true, light], "Cmd+Alt+M");
    m.view.handle.focused = false;
    saveNote(m);
    assert.deepEqual([m.view.text, newCardOf(m), pickedNow(m), frameColor(m, 0), m.view.handle.focused], [PIC_ROW, null, [key, 0], null, true], "an empty Enter writes nothing");
  });
});

test("in a file with no comment yet the float becomes the comment box in its place, Escape going back to the float; Enter writes a linked picture's comment around all of it, the picture still picked, and the margin comes", async () => {
  await atTime(NOW, async () => {
    const m = await pictured(LINKED), key = keyAt(m, 1);
    await clickAt(m, onPicture(m));
    rootKey(m, "alt-cmd-m", CMD_ALT_M);
    const t = m.tree(), box = must(t, "md-note");
    assert.deepEqual([floatOf(m), box.style.key_context, box.style.left, box.style.top], [null, NOTE, X, pictureTop(m, 0) - BAR.gap - NOTE_BOX.h], "the box in the float's place");
    assert.deepEqual([all(box, n => n.kind === "textarea")[0].state, m.view.noteField.focused, m.view.noteField.options.placeholder, frameColor(m, 0, 1, t)], [m.view.noteField, true, "Add a comment…", highlightColor(theme())]);
    m.view.handle.focused = false;
    act(m, "mdb-note-cancel");
    assert.deepEqual([noteBoxOf(m), Boolean(floatOf(m)), pickedNow(m), m.view.text, m.view.handle.focused], [null, true, [key, 0], LINKED, true], "Escape: back to the float");
    pictureButton(m, "comment");
    assert.ok(noteBoxOf(m) && !floatOf(m), "the float's Comment: the same box");
    writeNote(m, "a badge");
    saveNote(m);
    assert.equal(m.view.text, "# Title\n\n{==[![x](a.png)](https://e.com/page)==}{>>2026-11-16 22:00 | a badge<<}\n\nBye\n");
    assert.deepEqual([pickedNow(m), Boolean(floatOf(m)), Boolean(m.view.margin), Boolean(blockCard(m, key, 0))], [[key, 0], true, true, true], "still picked; the margin for its card");
  });
});

test("Comment or Cmd+Alt+M on a picture that has a comment opens that comment for editing: on its card in the margin, the float staying; in a narrow pane in the box in the float's place, Escape going back to the float; a new one there too", async () => {
  await atTime(NOW, async () => {
    const m = await notedPictures(PIC_ROW), key = keyAt(m, 1);
    await clickAt(m, onPic(m, 1));
    pictureButton(m, "comment");
    assert.deepEqual([cardInput(blockCard(m, key, 0))?.state, m.view.noteField.value(), newCardOf(m), Boolean(floatOf(m))], [m.view.noteField, "why this one?", null, true]);
    writeNote(m, "why b?");
    saveNote(m);
    assert.deepEqual([m.view.text, pickedNow(m)], [PIC_ROW.replace("20:51 | why this one?", "20:51 | why b?"), [key, 1]]);
    reset();
    const n = await notedPictures(PIC_ROW, { width: NARROW_PANE }), nk = keyAt(n, 1);
    await clickAt(n, onPic(n, 2));
    rootKey(n, "alt-cmd-m", CMD_ALT_M);
    const box = must(n.tree(), "md-note");
    assert.deepEqual([floatOf(n), n.view.noteField.value(), box.style.left, frameColor(n, 2)], [null, "and c", leftOf(n) + pictureBox(n, 2).x, deepHighlightColor(theme())]);
    act(n, "mdb-note-cancel");
    assert.deepEqual([noteBoxOf(n), Boolean(floatOf(n)), pickedNow(n), frameColor(n, 2), n.view.text], [null, true, [nk, 2], highlightColor(theme()), PIC_ROW]);
    await clickAt(n, onPic(n, 0));
    pictureButton(n, "comment");
    assert.ok(noteBoxOf(n) && !floatOf(n) && !newCardOf(n), "a new one in the box too");
    writeNote(n, "why a?");
    saveNote(n);
    assert.deepEqual([n.view.text, pickedNow(n)], [PIC_ROW.replace("![a](a.png)", "{==![a](a.png)==}{>>2026-11-16 22:00 | why a?<<}"), [nk, 0]]);
  });
});

test("a commented picture's Change and Alt text rewrite the picture inside its highlight; Delete and Cmd+X take it with its highlight and comment as one step, whose undo brings both back, picked", async () => {
  const doc = `# Title\n\n![a](a.png) {==![b](b.png)==}${PIC_NOTE}\n\nBye\n`;
  const m = await notedPictures(doc), key = keyAt(m, 1);
  await clickAt(m, onPic(m, 1));
  pictureButton(m, "alt");
  m.view.altField.set_value("the b");
  act(m, "mdb-note-save");
  const named = doc.replace("![b](b.png)", "![the b](b.png)");
  assert.deepEqual([m.view.text, pickedNow(m)], [named, [key, 1]]);
  files.set(`${DIR}/new.png`, OTHER);
  await changeTo(m, chosen(`${DIR}/new.png`));
  const changed = named.replace("(b.png)", "(new.png)");
  assert.deepEqual([m.view.text, pickedNow(m)], [changed, [key, 1]]);
  rootKey(m, "backspace");
  assert.deepEqual([m.view.text, pickedNow(m), m.view.history.entries.length], ["# Title\n\n![a](a.png)\n\nBye\n", [key, 0], 3]);
  rootKey(m, "cmd-z");
  assert.deepEqual([m.view.text, pickedNow(m)], [changed, [key, 1]], "both back, picked");
  rootKey(m, "cmd-x");
  assert.deepEqual([m.cx.read_from_clipboard(), m.view.text], [`{==![the b](new.png)==}${PIC_NOTE}`, "# Title\n\n![a](a.png)\n\nBye\n"]);
});

test("Delete or Cmd+X of a picture whose comment is active ends that comment: the commented picture picked after it shows its own comment as it was, not active", async () => {
  const doc = `# Title\n\n{==![a](a.png)==}${PIC_NOTE} {==![b](b.png)==}${C_NOTE}\n\nBye\n`, left = `# Title\n\n{==![b](b.png)==}${C_NOTE}\n\nBye\n`;
  const m = await notedPictures(doc), key = keyAt(m, 1), light = highlightColor(theme());
  for (const k of ["backspace", "cmd-x"]) {
    await clickAt(m, onPic(m, 0));
    assert.deepEqual([pickedNow(m), isRaised(blockCard(m, key, 0)), frameColor(m, 0)], [[key, 0], true, deepHighlightColor(theme())], `${k}: a's comment active`);
    rootKey(m, k);
    const t = m.tree();
    assert.deepEqual([m.view.text, pickedNow(m), m.view.blockNote, isRaised(blockCard(m, key, 0, t)), frameColor(m, 0, 1, t)], [left, [key, 0], null, false, light], `${k}: b picked, its comment not active`);
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, pickedNow(m)], [doc, [key, 0]], `${k}: undo brings a back, picked`);
  }
});

test("a picture inside a line of text: its float's Comment comments the picture's source as a selection is commented, the new card level with its row; a press on that picture then picks the picture, not its comment", async () => {
  await atTime(NOW, async () => {
    const doc = 'Intro\n\nSee ![a cat](cat.png "T") here\n\nOther {==x==}{>>n<<}\n';
    const m = await page(doc, { 0: 24, 1: 24, 2: 38 }, 600, WIDE_PANE);
    await clickToken(m, 1, tokenShowing(m, 1, "a "), { share: 0.1 });
    assert.deepEqual(floatButtons(m), ["comment", "change", "alt", "copy", "open", "delete"]);
    pictureButton(m, "comment");
    const card = must(m.tree(), NEW_CARD_ID);
    assert.deepEqual([card.style.top, floatOf(m), m.view.noteField.focused], [wantTop(m, 1), null, true], "a new card level with the picture's row, the float gone");
    writeNote(m, "a cat?");
    saveNote(m);
    assert.equal(m.view.text, 'Intro\n\nSee {==![a cat](cat.png "T")==}{>>2026-11-16 22:00 | a cat?<<} here\n\nOther {==x==}{>>n<<}\n');
    await clickToken(m, 1, tokenShowing(m, 1, "a "), { share: 0.1 });
    assert.deepEqual([m.view.elementNow()?.kind, Boolean(floatOf(m))], ["image", true], "the picture, the innermost element");
  });
});

// Comments in table cells, written in the cell with every | of the note escaped. The blocks: Intro (0), the table (1)
// with a comment in its header's first cell, in the second row's second and a point comment alone in the third row's
// second, its own comments paragraph (2, hidden), End (3).
const CELL_DOC = [
  "Intro", "",
  "| {==Name==}{>>2026-11-16 21:00 \\| a header<<} | Size |",
  "|---|---|",
  "| apple | {==12==}{>>2026-11-16 20:51 \\| too big?<<} |",
  "| pear | {>>2026-11-15 09:00 \\| fill in<<} |",
  "",
  "{>>on the table<<}", "",
  "End", "",
].join("\n");
// A grid row of one-line cells: a line of the cell style in its padding; each row but the last has a line under it,
// and the grid a line round it.
const GRID_ROW = 2 * GRID.padY + STYLES.cell.size * STYLES.cell.lh;
const CELL_ROW = GRID_ROW + GRID.line;
const gridH = rows => rows * CELL_ROW - GRID.line + 2 * GRID.line;
const CELL_SIZES = { 0: 24, 1: 14 + gridH(4), 3: 38 };
const cellCard = (m, key, n, t = m.tree()) => find(t, `md-card-${key}-cell-${n}`);
// Where a card level with grid row `row` of table `key` goes, the rows as estimated: one line each, under the grid's line.
const rowLevel = (m, key, row) => levelWith(m, key) + GRID.line + row * CELL_ROW;
const gridOfKey = (m, key, t = m.tree()) => must(t, `md-table-${key}`);
const cellViews = (m, key, t = m.tree()) => all(gridOfKey(m, key, t), n => n.kind === "textview");
const rowReport = (m, key, r, height) => fire(must(m.tree(), `md-row-${key}-${r}`), "on_size_change", { width: 300, height }, m.cx);

test("Reading draws a table's cell comments as highlighted text, notes and marks hidden, a point comment a highlighted 💬; an edited cell's field and an HTML block hold them as written", async () => {
  const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), light = highlightColor(theme());
  const cells = [0, 1, 2].flatMap(r => [0, 1].map(c => m.view.cellField(table, r, c)));
  assert.deepEqual(cells.map(s => s.tokens().map(x => [x.token.label, x.token.id])), [
    [["Name", "h:4"]], [], [], [["12", "h:2"]], [], [[POINT, `N:${POINT.length}`]],
  ], "each in its grid cell's field: the marked text highlighted, the notes and marks hidden");
  const state = await pressCell(m, table, 1, 1, 0);
  assert.equal(state.value(), "{==12==}{>>2026-11-16 20:51 \\| too big?<<}", "edited: the cell's text, its comment as written");
  reset();
  const readOnly = await mountReadOnly({ disk: CELL_DOC });
  viewportOf(readOnly);
  assert.deepEqual(cellViews(readOnly, keyOfKind(readOnly, "table")).map(v => v.markdown), [
    `<mark color="${light}">Name</mark>`, "Size", "apple", `<mark color="${light}">12</mark>`, "pear", `<mark color="${light}">${POINT}</mark>`,
  ], "a file that can't be edited: each cell's TextView");
  reset();
  const html = "<div>{==x==}{>>y<<}</div>\n\nEnd\n", h = await page(html, { 0: 14 + 26 + 21, 1: 38 });
  assert.equal(viewAt(h, 0).markdown, "<div>{==x==}{>>y<<}</div>", "an HTML block's box as before");
});

test("in the margin each comment in a table's cells is a card level with its row's top, after the table's own, in row order and pushed down as all cards are; while a cell of the table is edited, still level with its row", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), t = m.tree();
    const ids = [`md-card-${table}-0`, ...[0, 1, 2].map(n => `md-card-${table}-cell-${n}`)], texts = ["on the table", "a header", "too big?", "fill in"];
    const wants = [levelWith(m, table), ...[0, 1, 2].map(row => rowLevel(m, table, row))];
    assert.deepEqual(cardsOf(m, t).map(n => n.id), ids);
    assert.deepEqual(m.view.cardList().map(e => 28 + e.want), wants, "the table's own at its top, each cell's at its row's");
    assert.deepEqual(cardsOf(m, t).map(n => n.style.top), stacked(wants.map((w, i) => [w, lookOfCard(texts[i]).h])));
    assert.deepEqual(ids.map(id => textOf(must(t, `${id}-text`)).trim()), texts, "the notes read through their escaped pipes");
    assert.deepEqual(ids.slice(1).map(id => textOf(must(t, `${id}-time`)).trim()), ["9:00 PM", "8:51 PM", "Nov 15"]);
    audit(t);
    m.view.commentPress(table, m.cx);
    assert.deepEqual(cardsOf(m).map(n => n.id), [ids[0], NEW_CARD_ID, ...ids.slice(1)], "a new comment on the whole table: after its own, before its cells'");
    act(m, "mdb-note-cancel");
    await openKey(m, table);
    assert.deepEqual([m.view.cell, m.view.cardList().map(e => 28 + e.want)], [{ r: 0, c: 0 }, wants], "the grid's rows, a cell edited");
    assert.deepEqual(cardsOf(m).map(n => n.id), ids);
  });
});

test("in a table kept as source each cell comment's card is level with its row as the TextView draws the table, in the line the TextView is drawn in", async () => {
  await atTime(NOW, async () => {
    const doc = "Intro\n\n| {==Name==}{>>2026-11-16 21:00 \\| a header<<} | Size |\n|---|---|\n| apple | 12 |\n| pear | {==3==}{>>2026-11-16 20:51 \\| too few?<<} | extra |\n\nEnd\n";
    const m = await widePage(doc, { 0: 24, 1: 26 + 3 * 40, 2: 38 }), table = keyOfKind(m, "table"), d = m.view.data.get(table);
    assert.equal(d.look, "boxed", "kept as source");
    const view = viewAt(m, 1), type = all(blockAt(m, 1), n => n.kids.includes(view))[0].style;
    const textTop = m.view.sums[1] + m.view.chromeOf(d, false).y, lineH = type.text_size * type.line_height;
    const want = n => m.view.cardList().find(e => e.id === `md-card-${table}-cell-${n}`).want;
    assert.deepEqual([want(0), want(1)], [textTop + tableRowTop(0, lineH), textTop + tableRowTop(2, lineH)], "the header's, then the third row's");
  });
});

test("a press on a cell comment's card makes it active: the card raised, that cell's marked text in the deep ochre and no frame on the table; Escape, another card's press or a press elsewhere ends it", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), [light, deep] = [highlightColor(theme()), deepHighlightColor(theme())];
    cardPress(m, `md-card-${table}-cell-1`);
    await flush();
    let t = m.tree();
    assert.deepEqual([isRaised(cellCard(m, table, 1, t)), isRaised(cellCard(m, table, 0, t)), frameOf(m, table, t), m.view.activeKey], [true, false, null, null]);
    assert.ok(find(t, `md-card-${table}-cell-1-edit`) && find(t, `md-card-${table}-cell-1-resolve`), "Edit and Resolve");
    const looks = () => [0, 1, 2].flatMap(r => [0, 1].map(c => m.view.cellField(table, r, c).tokens().map(x => x.token.id).join(",")));
    assert.deepEqual([looks()[3], looks()[0], looks()[5]], ["hd:2", "h:4", `N:${POINT.length}`], "its cell's text deep, the others light");
    assert.deepEqual([m.view.deep, m.view.highlight], [deep, light]);
    audit(t);
    const deepAnywhere = () => looks().some(id => /(^|,)N?h?d/.test(id));
    await m.key("escape");
    t = m.tree();
    assert.deepEqual([isRaised(cellCard(m, table, 1, t)), deepAnywhere()], [false, false], "Escape ends it");
    cardPress(m, `md-card-${table}-cell-2`);
    assert.equal(looks()[5], `Nd:${POINT.length}`, "a point comment's 💬 deep");
    cardPress(m, `md-card-${table}-0`);
    await flush();
    t = m.tree();
    assert.deepEqual([isRaised(cellCard(m, table, 2, t)), isRaised(cellCard(m, table, 0, t)), isRaised(blockCard(m, table, 0, t)), Boolean(frameOf(m, table, t)), deepAnywhere()],
      [false, false, true, true, false], "the table's own comment: its frame, the cells back in the highlight colour");
    cardPress(m, `md-card-${table}-cell-0`);
    await flush();
    t = m.tree();
    assert.deepEqual([frameOf(m, table, t), isRaised(cellCard(m, table, 0, t)), isRaised(blockCard(m, table, 0, t))], [null, true, false], "and back: the cell's first, not the table's first");
    await clickAt(m, { x: leftOf(m) + 10, y: pageTop(m, keyAt(m, 3)) + 14 + 5 });
    assert.deepEqual([isRaised(cellCard(m, table, 0)), m.view.activeKey], [false, keyAt(m, 3)], "a press elsewhere ends it and acts as usual");
  });
});

test("a cell comment's card edits in place: Enter writes the note escaped with its time as one entry, Escape leaves it, an emptied one resolves; Resolve leaves the cell's text; undo opens nothing", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), id = `md-card-${table}-cell-1`;
    cardPress(m, id);
    cardPress(m, `${id}-text`);
    await flush();
    assert.deepEqual([m.view.noteField.value(), m.view.noteField.focused, m.view.boxOpen(), must(cellCard(m, table, 1), `${id}-input`).style.key_context], ["too big?", true, true, NOTE], "the note unescaped, without its stamp");
    writeNote(m, "too | big");
    const entries = m.view.history.entries.length, edited = CELL_DOC.replace("\\| too big?", "\\| too \\| big");
    act(m, "mdb-note-save");
    assert.deepEqual([m.view.text, m.view.history.entries.length, isRaised(cellCard(m, table, 1)), textOf(must(m.tree(), `${id}-time`)).trim()], [edited, entries + 1, true, "8:51 PM"], "escaped, one entry, its time kept, active again");
    cardPress(m, `${id}-edit`);
    writeNote(m, "never mind");
    act(m, "mdb-note-cancel");
    assert.deepEqual([m.view.text, isRaised(cellCard(m, table, 1)), m.view.boxOpen()], [edited, true, false], "Escape: nothing changed, still active");
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, m.view.activeKey, m.view.handle.focused], [CELL_DOC, null, true], "undo opens nothing");
    cardPress(m, id);
    fire(must(m.tree(), `${id}-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
    const resolved = CELL_DOC.replace("{==12==}{>>2026-11-16 20:51 \\| too big?<<}", "12");
    assert.deepEqual([m.view.text, m.view.blockNote, cellCard(m, table, 2)], [resolved, null, null], "the cell's text kept");
    cardPress(m, id);
    cardPress(m, `${id}-text`);
    writeNote(m, " ");
    act(m, "mdb-note-save");
    assert.equal(m.view.text, resolved.replace(" {>>2026-11-15 09:00 \\| fill in<<} |", "  |"), "emptied: resolved, a point comment alone leaves its cell empty");
    rootKey(m, "cmd-z");
    rootKey(m, "cmd-z");
    assert.deepEqual([m.view.text, m.view.activeKey], [CELL_DOC, null]);
    rootKey(m, "cmd-shift-z");
    assert.deepEqual([m.view.text, m.view.activeKey], [resolved, null], "nor does redo");
  });
});

test("a table in a list item keeps its indentation through a cell comment's edit and resolve", async () => {
  const listed = "- item\n\n  | a | {==b==}{>>2026-11-16 20:51 \\| why?<<} |\n  |---|---|\n  | {>>here<<} | c |\n\nEnd\n";
  const m = await widePage(listed, { 0: 24, 1: 14 + 26 + 3 * CELL_ROW, 2: 38 }), table = keyOfKind(m, "table");
  cardPress(m, `md-card-${table}-cell-0`);
  cardPress(m, `md-card-${table}-cell-0-text`);
  writeNote(m, "why | not");
  act(m, "mdb-note-save");
  const edited = listed.replace("\\| why?", "\\| why \\| not");
  assert.equal(m.view.text, edited);
  fire(must(m.tree(), `md-card-${table}-cell-0-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  assert.equal(m.view.text, edited.replace("{==b==}{>>2026-11-16 20:51 \\| why \\| not<<}", "b"));
  cardPress(m, `md-card-${table}-cell-0`);
  fire(must(m.tree(), `md-card-${table}-cell-0-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  assert.equal(m.view.text, "- item\n\n  | a | b |\n  |---|---|\n  |  | c |\n\nEnd\n");
});

test("counts take in cell comments: the footer, the margin for a file whose only comment is in a cell, and in a narrow pane the table's count and its card, its own comment first, each cell's named by the cell's text as shown, with Edit (the box over the cell's row) and Resolve", async () => {
  await atTime(NOW, async () => {
    const only = "Intro\n\n| a | b |\n|---|---|\n| {==**x** \\| y==}{>>why?<<} | 2 |\n\nEnd\n";
    const w = await widePage(only, { 0: 24, 1: 14 + 26 + 2 * CELL_ROW, 2: 38 });
    assert.ok(w.view.margin && cellCard(w, keyOfKind(w, "table"), 0), "a cell's comment alone makes room for the margin");
    reset();
    const n = await narrowPage(only, { 0: 24, 1: 14 + 26 + 2 * CELL_ROW, 2: 38 }), nt = keyOfKind(n, "table"), nd = n.view.data.get(nt);
    await clickAt(n, { x: leftOf(n) + nd.notesX + 5, y: pageTop(n, nt) + nd.notesY + 5 });
    assert.equal(textOf(must(n.tree(), "md-note-0")), "x | y why? Edit Resolve", "the cell's text as Reading shows it");
    reset();
    const m = await narrowPage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), t = m.tree(), d = m.view.data.get(table);
    assert.deepEqual([textOf(must(t, `md-notes-${table}`)).trim(), textOf(must(t, "md-comments")), cardsOf(m, t), d.notesY], ["4", "4 comments", [], d.space], "its own and its cells', level with its top");
    const count = () => clickAt(m, { x: leftOf(m) + d.notesX + 5, y: pageTop(m, table) + d.notesY + 5 });
    await count();
    const card = must(m.tree(), "md-notes-card");
    assert.deepEqual([0, 1, 2, 3].map(i => textOf(must(card, `md-note-${i}`))), ["on the table Edit Resolve", "Name 9:00 PM a header Edit Resolve", "12 8:51 PM too big? Edit Resolve", "Nov 15 fill in Edit Resolve"]);
    cardPress(m, "md-note-edit-2");
    const box = must(m.tree(), "md-note"), top = pageTop(m, table) + d.space + GRID.line + CELL_ROW, over = top - BAR.gap - NOTE_BOX.h;
    assert.deepEqual([box.style.top, box.style.left, m.view.noteField.value(), m.view.noteField.focused, cardOf(m)], [over >= BAR.margin ? over : top + BAR.gap, leftOf(m), "too big?", true, null], "the box over the cell's row");
    writeNote(m, "a | b");
    act(m, "mdb-note-save");
    const edited = CELL_DOC.replace("\\| too big?", "\\| a \\| b");
    assert.deepEqual([m.view.text, noteBoxOf(m), m.view.blockNote], [edited, null, null]);
    await count();
    cardPress(m, "md-note-resolve-3");
    const resolved = edited.replace(" {>>2026-11-15 09:00 \\| fill in<<} |", "  |");
    assert.equal(m.view.text, resolved);
    assert.equal(textOf(must(m.tree(), `md-notes-${table}`)).trim(), "3");
    const state = await pressCell(m, table, 1, 0, 5);
    for (const ch of " {>>n<<}") state.type(ch, m.cx);
    m.view.redraw([table], m.cx);
    const typed = m.tree();
    assert.deepEqual([textOf(must(typed, `md-notes-${table}`)).trim(), textOf(must(typed, "md-comments"))], ["4", "4 comments"], "the edited cell counts what its field holds");
    escape(m);
    const counted = m.tree();
    assert.deepEqual([textOf(must(counted, `md-notes-${table}`)).trim(), textOf(must(counted, "md-comments"))], ["4", "4 comments"], "and so once it is left");
  });
});

test("a table's cell comments are read once per table text: not again for a draw, a scroll or an active comment, again when its text changes", async () => {
  const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), memo = m.view.cellMemo.get(table);
  assert.ok(memo?.cards.length === 3);
  m.tree();
  m.view.scrollTo(10, m.cx);
  m.tree();
  m.view.redraw([table], m.cx);
  cardPress(m, `md-card-${table}-cell-0`);
  m.tree();
  assert.equal(m.view.cellMemo.get(table), memo, "the same");
  fire(must(m.tree(), `md-card-${table}-cell-0-resolve`), "on_mouse_down:left", press({ x: 0, y: 0 }), m.cx);
  m.tree();
  assert.equal(m.view.cellMemo.get(table).cards.length, 2, "read again");
});

// Tables drawn as a grid of cells in Reading. The blocks of GRID_DOC: Intro (0), the table (1), End (2).
const GRID_DOC = [
  "Intro", "",
  "| A | B | C |", "|---|:-:|--:|",
  "| **b** | [l](https://e.com) | {==c==}{>>2026-11-16 20:51 \\| a note<<} |",
  "| a \\| b | `x\\|y` | # not a heading |",
  "", "End", "",
].join("\n");

test("Reading draws a table as a grid of cells: no pipe and no delimiter row; each cell's text by a TextView of its own as a paragraph's where no field draws it, its comments highlighted without their notes, \\| as | in code too, a block start kept as text", async () => {
  const r = await mountReadOnly({ disk: GRID_DOC }), light = highlightColor(theme());
  viewportOf(r);
  const rt = r.tree(), rtable = keyAt(r, 1);
  assert.deepEqual(cellViews(r, rtable, rt).map(v => v.markdown), [
    "A", "B", "C", "**b**", "[l](https://e.com)", `<mark color="${light}">c</mark>`, "a | b", "`x|y`", "\\# not a heading",
  ]);
  assert.equal(all(blockAt(r, 1, rt), n => n.kind === "textview").length, 9, "no TextView of the source");
  reset();
  const m = await page(GRID_DOC, { 0: 24, 1: 14 + gridH(3), 2: 38 }), table = keyAt(m, 1);
  const t = m.tree(), grid = gridOfKey(m, table, t);
  assert.deepEqual(grid.kids.map(k => k.id), [0, 1, 2].map(row => `md-row-${table}-${row}`));
  assert.deepEqual(all(grid, n => n.kind === "textarea").map(n => n.state.value()), [
    "A", "B", "C", "**b**", "[l](https://e.com)", "{==c==}{>>2026-11-16 20:51 \\| a note<<}", "a \\| b", "`x\\|y`", "# not a heading",
  ], "a file that can be edited: each cell's field, holding its text as written");
  assert.deepEqual([grid.kids[0].style.bg, all(must(t, `md-cell-${table}-0-0`), n => n.style.font_weight === 600).length > 0], ["surface", true], "the header at 600 on the surface");
  assert.equal(m.view.data.get(table).look, "grid");
  audit(t);
});

test("a grid's columns are as wide as their widest shown text with the padding, within the page column less the block's indent; the widths stay one object while the table, the room and the calibration do", async () => {
  const long = "long words ".repeat(30).trim();
  const doc = `Intro\n\n| a | b |\n|---|---|\n| **short** | x |\n\n- item\n\n  | one | two | three |\n  |---|---|---|\n  | ${long} | ${long} | ${long} |\n\nEnd\n`;
  const m = await page(doc, {}), [narrow, wide] = [keyOfKind(m, "table"), keyOfKind(m, "table", 1)];
  const dn = m.view.data.get(narrow), dw = m.view.data.get(wide), adv = 14 * 0.47;
  assert.deepEqual(dn.grid.widths, columnWidths([5 * adv, 1 * adv], m.view.textWidth() - 3), "**short** shows five characters");
  assert.equal(dn.grid.w, dn.grid.widths[0] + dn.grid.widths[1] + 3);
  assert.ok(dw.grid.w <= m.view.textWidth() - 24 && dw.grid.w > m.view.textWidth() - 24 - 3, "a wide table fills the room beside its item's indent");
  const widths = dn.grid.widths;
  m.view.scrollTo(10, m.cx);
  m.view.rebuild(m.cx, null);
  assert.equal(m.view.data.get(narrow).grid.widths, widths, "the same object");
  assert.equal(m.view.data.get(narrow), dn, "so the table is not drawn again");
  viewportOf(m, 500, 600);
  await flush();
  assert.ok(m.view.data.get(wide).grid.w <= m.view.textWidth() - 24, "a narrower pane: narrower columns");
});

test("a table not measured yet is estimated row by row: one-row cells within 2 px of their parts' sum, a cell that wraps raising its row; measured rows are kept without drawing anything again", async () => {
  const m = await page("| a | b | c |\n|---|---|---|\n| d | e | f |\n| g | h | i |\n\nEnd\n", {}), table = keyAt(m, 0);
  const parts = 3 * (2 * GRID.padY + STYLES.head.size * STYLES.head.lh) + 2 + 2;
  assert.ok(Math.abs(m.view.sums[1] - m.view.sums[0] - parts) <= 2, `${m.view.sums[1] - m.view.sums[0]} vs ${parts}`);
  reset();
  const long = "word ".repeat(60).trim();
  const w = await page(`| a | b |\n|---|---|\n| ${long} | e |\n| g | h |\n`, {}), d = w.view.data.get(keyAt(w, 0));
  assert.ok(d.grid.heights[1] > 2 * d.grid.heights[2], "the wrapped row");
  assert.equal(w.view.sums[1] - w.view.sums[0], d.grid.h);
  const entity = m.view.entities.get(table), data = m.view.data.get(table);
  m.cx.notifiedEntities.length = 0;
  rowReport(m, table, 1, 60);
  await flush();
  assert.deepEqual([m.view.rowHeights.get(table)[1], m.view.data.get(table), m.cx.notifiedEntities.includes(entity)], [60, data, false], "kept for the table, nothing redrawn");
});

test("a press on a table's grid left of a cell's text opens that cell with the caret at its start, the cell found from the measured rows and the columns' widths", async () => {
  const table = "| name | value |\n|------|-------|\n| a    | 12345 |\n| b    | 6     |";
  const m = await page(`Intro\n\n${table}\n`, { 0: 24, 1: 14 + 34 + 60 + 34 + 33 + 2 }), key = keyAt(m, 1), d = m.view.data.get(key);
  rowReport(m, key, 0, 34);
  rowReport(m, key, 1, 60);
  await flush();
  const second = leftOf(m) + 1 + d.grid.widths[0] + 1 + 5, rowTop = r => topOf(m, 1) + d.space + 1 + [0, 34, 94][r];
  const opened = () => [m.view.activeKey, m.view.cell, m.view.field.value(), m.view.field.selection];
  await clickAt(m, { x: second, y: rowTop(2) + 5 });
  assert.deepEqual(opened(), [key, { r: 2, c: 1 }, "6", { start: 0, end: 0 }], "the third row by its measured top");
  escape(m);
  await clickAt(m, { x: second, y: rowTop(1) + 50 });
  assert.deepEqual(opened(), [key, { r: 1, c: 1 }, "12345", { start: 0, end: 0 }], "a tall row");
  escape(m);
  await clickAt(m, { x: leftOf(m) + 5, y: rowTop(0) + 5 });
  assert.deepEqual(opened(), [key, { r: 0, c: 0 }, "name", { start: 0, end: 0 }]);
});

test("a table kept as source: one whose rows hold more cells than its header, or of more than 1,000 cells, is drawn and opened as before, a press at the start of the pressed cell", async () => {
  const irregular = "| a | b |\n|---|---|\n| c | d |\n| e | f | g |";
  const m = await page(`${irregular}\n\n| a |\n|---|\n| b |\n`, { 0: 26 + 3 * 30, 1: 14 + gridH(2) });
  assert.deepEqual([m.view.data.get(keyAt(m, 0)).look, find(m.tree(), `md-table-${keyAt(m, 0)}`), viewAt(m, 0).markdown], ["boxed", null, irregular]);
  assert.deepEqual([m.view.data.get(keyAt(m, 1)).look, Boolean(gridOfKey(m, keyAt(m, 1)))], ["grid", true], "the regular one beside it");
  // TextView spreads a row's cells over the box's width, three columns of one character each here, rows 30 px tall.
  const box = m.view.chromeOf(m.view.data.get(keyAt(m, 0)), false);
  const cellAt = (row, column) => ({ x: X + box.x + ((column + 0.5) * box.w) / 3, y: topOf(m, 0) + box.y + row * 30 + 5 });
  await clickAt(m, cellAt(1, 1));
  assert.equal(m.view.field.value(), irregular, "opened as before");
  assert.deepEqual(m.view.field.selection, { start: irregular.indexOf("d"), end: irregular.indexOf("d") }, "the second row's second cell");
  escape(m);
  await clickAt(m, cellAt(2, 2));
  assert.deepEqual(m.view.field.selection, { start: irregular.indexOf("g"), end: irregular.indexOf("g") }, "the extra cell of the last row");
  reset();
  const rows = n => `${"| x ".repeat(7)}|\n${"|---".repeat(7)}|\n${`${"| y ".repeat(7)}|\n`.repeat(n)}`;
  const b = await page(`${rows(141)}\n${rows(142)}`, { 0: 2000, 1: 2000 });
  assert.deepEqual([0, 1].map(i => b.view.data.get(keyAt(b, i)).look), ["grid", "boxed"], "1,000 cells less 6 and 1,001");
});

test("a file that can't be edited draws its tables as grids too, and a link clicked in a cell opens", async () => {
  const m = await mountReadOnly({ disk: GRID_DOC });
  viewportOf(m);
  const table = keyAt(m, 1), link = cellViews(m, table).find(v => v.markdown.includes("https://e.com"));
  fire(link, "on_link_click", "https://e.com", m.cx);
  assert.deepEqual(m.cx.opened, ["https://e.com"]);
  assert.equal(m.view.activeKey, null);
});

test("a table's comments on its grid: the active frame over the grid, the Comment button 4 px right of its top right corner (in the column's padding for a table as wide as the column), a cell's card level with its grid row", async () => {
  await atTime(NOW, async () => {
    const wideCells = "| " + "word ".repeat(40).trim() + " | " + "more ".repeat(40).trim() + " |";
    const doc = `Intro\n\n| a | {==b==}{>>2026-11-16 20:51 \\| on b<<} |\n|---|---|\n| c | {==d==}{>>2026-11-16 20:52 \\| on d<<} |\n\n{>>2026-11-16 20:00 | on the table<<}\n\n${wideCells}\n|---|---|\n\nEnd\n`;
    const m = await widePage(doc, { 0: 24, 1: 14 + gridH(2), 3: 14 + 2 * GRID_ROW + 200, 4: 38 }), [table, full] = [keyOfKind(m, "table"), keyOfKind(m, "table", 1)];
    const d = m.view.data.get(table);
    cardPress(m, `md-card-${table}-0`);
    const frame = must(m.tree(), `md-comment-frame-${table}`);
    assert.deepEqual([frame.style.left, frame.style.top, frame.style.w, frame.style.bottom], [0, d.space, d.grid.w, 0], "the frame over the grid");
    escape(m);
    hover(m, { x: leftOf(m) + 10, y: pageTop(m, table) + d.space + 10 });
    let button = must(m.tree(), `md-block-comment-${table}`);
    assert.deepEqual([button.style.left, button.style.top], [d.grid.w + 4, d.space + 6], "right of the grid's corner");
    rowReport(m, table, 0, 50);
    await flush();
    assert.equal(28 + m.view.cardList().find(e => e.id === `md-card-${table}-cell-1`).want, levelWith(m, table) + 1 + 50, "a cell's card level with its measured row's top");
    assert.equal(28 + m.view.cardList().find(e => e.id === `md-card-${table}-cell-0`).want, levelWith(m, table) + 1, "the header's");
    const df = m.view.data.get(full);
    assert.ok(df.grid.w > m.view.textWidth() - 3, "a table as wide as the column");
    hover(m, { x: leftOf(m) + 10, y: pageTop(m, full) + df.space + 10 });
    button = must(m.tree(), `md-block-comment-${full}`);
    assert.equal(button.style.left, df.grid.w + 4, "in the column's right padding");
    await pressButton(m, full);
    assert.deepEqual([m.view.blockAdd?.key, Boolean(newCardOf(m))], [full, true], "a press on it through the page opens the new comment");
  });
});

test("a table's source offset revealed in Reading goes to the top of its grid row, the measured rows counted; the delimiter row's goes to the header's", async () => {
  const table = "| a |\n|---|\n| b |\n| c |";
  const m = await page(`Intro\n\n${table}\n`, { 0: 24, 1: 14 + gridH(3) }), key = keyAt(m, 1), d = m.view.data.get(key), start = m.view.doc.blocks[1].start;
  rowReport(m, key, 0, 40);
  await flush();
  m.view.revealOffset(start + table.indexOf("c"));
  assert.equal(m.view.reveal.rowY, d.space + GRID.line + 40 + d.grid.heights[1]);
  m.view.revealOffset(start + table.indexOf("---"));
  assert.equal(m.view.reveal.rowY, d.space + GRID.line);
});

// The blocks of CELLS_DOC: the intro (0), the table (1), End (2).
const CELLS_DOC = [
  "Intro with **bold** words", "",
  "| Name | Size |", "|---|---|",
  "| apple **pie** | 12 |",
  "| [pear](https://e.com/p) | `x\\|y` |",
  "", "End", "",
].join("\n");
const CELLS_SIZES = { 0: 24, 1: 14 + gridH(3), 2: 38 };
const cellInputOf = (m, key, r, c, t = m.tree()) => all(must(t, `md-cell-${key}-${r}-${c}`), n => n.kind === "textarea")[0] ?? null;
const liveCells = m => [...m.view.cellFields.values()].reduce((n, table) => n + table.cells.size, 0);
const labelsOf = state => state.tokens().map(x => x.token.label);
// A press in cell (r, c)'s field: its wrapper hears it, the field puts its selection at [at, end) and takes the keyboard,
// then the mouse-up and the readout 30 ms after it.
async function pressCell(m, key, r, c, at, end = at, modifiers = NO_MODS) {
  const state = m.view.cellField(key, r, c), p = { x: X + 30, y: 120 }, id = `md-field-${key}-${r}-${c}`;
  fire(must(m.tree(), id), "on_mouse_down:left", press(p, { modifiers }), m.cx);
  state.select(at, end);
  if (!modifiers.platform) state.handlers.focus({}, m.cx);
  fire(must(m.tree(), id), "on_mouse_up:left", press(p, { modifiers }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  return state;
}
// Grid row r's top and column c's left edge of table block i on the screen.
const gridY = (m, i, r) => {
  const d = m.view.data.get(keyAt(m, i));
  return topOf(m, i) + d.space + GRID.line + m.view.gridHeights(d).slice(0, r).reduce((a, h) => a + h, 0);
};
const gridX = (m, i, c) => {
  const d = m.view.data.get(keyAt(m, i));
  return leftOf(m) + d.gridLeft + GRID.line + d.grid.widths.slice(0, c).reduce((a, w) => a + w + GRID.line, 0);
};
const cellKeyUp = (m, key, r, c, k, modifiers = {}) => fire(must(m.tree(), `md-field-${key}-${r}-${c}`), "on_key_up", { key: k, keystroke: k, modifiers: { ...NO_MODS, ...modifiers } }, m.cx);

test("cells are fields: every cell of a table row near the page has a field of its own holding its text with its words as tokens, \\| drawn | in code, the header's at 600; a table kept as source and a file that can't be edited get none", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), t = m.tree();
  for (const [r, c, value] of [[0, 0, "Name"], [0, 1, "Size"], [1, 0, "apple **pie**"], [1, 1, "12"], [2, 0, "[pear](https://e.com/p)"], [2, 1, "`x\\|y`"]]) {
    const state = m.view.cellField(table, r, c), input = cellInputOf(m, table, r, c, t);
    assert.ok(state && input?.state === state, `cell ${r}, ${c} is drawn by its own field`);
    assert.equal(state.value(), value);
    assert.equal(typeof input.token, "function", "its tokens are drawn");
    assert.equal(must(t, `md-field-${table}-${r}-${c}`).style.key_context, undefined, "not edited: no keys");
  }
  assert.deepEqual([texts(m.view.cellField(table, 1, 0)), labelsOf(m.view.cellField(table, 2, 1))], [["**pie**"], ["x|y"]], "a cell's \\| shows as | in code");
  assert.deepEqual([0, 1].map(r => cellInputOf(m, table, r, 0, t).style.font_weight), [600, 400], "the header at 600");
  assert.deepEqual([cellViews(m, table, t).length, liveCells(m), m.view.activeKey], [0, 6, null], "no TextView where a field draws");
  audit(t);
  reset();
  const irregular = await page("| a | b |\n|---|---|\n| c | d | e |\n\nEnd\n", { 0: 100, 1: 38 });
  assert.deepEqual([liveCells(irregular), irregular.view.data.get(keyAt(irregular, 0)).look], [0, "boxed"], "kept as source");
  reset();
  const readOnly = await mountReadOnly({ disk: CELLS_DOC });
  viewportOf(readOnly);
  assert.deepEqual([liveCells(readOnly), cellViews(readOnly, keyAt(readOnly, 1)).length], [0, 6], "a file that can't be edited: TextViews");
});

test("a 500-row table gets fields for its rows within a screen of the page, at most 240 a pass and the rest in the next; rows more than three screens away let theirs go", async () => {
  const rows = n => `| a | b |\n|---|---|\n${Array.from({ length: n }, (_, i) => `| r${i} | s${i} |`).join("\n")}\n`;
  const m = await mount({ disk: rows(499) }), table = keyAt(m, 0);
  await flush();
  const first = liveCells(m);
  assert.ok(first > 0 && first <= 240, `${first} before the viewport is sized`);
  viewportOf(m, 900, 9000);
  const one = liveCells(m);
  assert.ok(one > first && one - first <= 240, `${one - first} made in that pass`);
  for (let i = 0; i < 8 && liveCells(m) < 1000; i++) await flush();
  assert.equal(liveCells(m), 1000, "every cell, in passes");
  viewportOf(m, 900, 600);
  const far = m.view.cellField(table, 0, 0);
  m.view.scrollTo(m.view.sums[1] - 700, m.cx);
  await flush();
  assert.equal(far.released, true, "the header, far above, let go");
  assert.equal(m.view.cellField(table, 0, 0), null);
  assert.ok(m.view.cellField(table, 499, 1), "the last row, near the page");
  assert.ok(liveCells(m) < 400, `${liveCells(m)} fields`);
});

test("a press in a cell's field makes it the edited cell with no set_value: the caret where the press put it, the table the edited block, and nothing in the grid moves", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  calibrate(m);
  const state = m.view.cellField(table, 1, 0), from = state.log.length, widths = m.view.data.get(table).grid.widths;
  const look = () => all(gridOfKey(m, table), n => n.id !== null && !n.id.startsWith("md-field-")).map(n => [n.id, n.kind, n.style.w, n.style.font_weight, n.style.text_size, n.style.line_height, n.style.font_family, n.style.pb]);
  const was = look();
  await pressCell(m, table, 1, 0, 3);
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field], [table, { r: 1, c: 0 }, state], "the cell is the edited one, by its own field");
  assert.deepEqual(state.log.slice(from).filter(([c]) => c === "set_value"), [], "no set_value: its value was there");
  assert.deepEqual([state.selection, m.view.known], [{ start: 3, end: 3 }, { start: 3, end: 3, valid: true }], "the caret the press placed");
  assert.deepEqual(look(), was, "the same elements, widths, fonts and sizes");
  assert.equal(m.view.data.get(table).grid.widths, widths);
  assert.deepEqual(texts(state), ["**pie**"], "the same tokens: the caret is in a plain word");
  assert.equal(must(m.tree(), `md-field-${table}-1-0`).style.key_context, `${TEXT} rows=one`, "the text keys reach it, its column as wide as its text");
  assert.equal(must(m.tree(), `md-field-${table}-1-1`).style.key_context, undefined, "and no other cell");
  assert.equal(m.view.data.get(table).look, "grid", "never shown as source");
  await pressCell(m, table, 2, 1, 0);
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field], [table, { r: 2, c: 1 }, m.view.cellField(table, 2, 1)], "another cell of the same table");
  assert.equal(m.view.text, CELLS_DOC, "nothing written");
  audit(m.tree());
});

test("a press only the page hears on a cell's padding opens that cell, the caret at the end of its text or at its start left of it; on the line between two cells, the one to its left", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), g = m.view.data.get(table).grid;
  await clickAt(m, { x: gridX(m, 1, 1) + g.widths[1] - 3, y: gridY(m, 1, 1) + 12 });
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field.selection], [table, { r: 1, c: 1 }, { start: 2, end: 2 }], "right of 12: its end");
  await clickAt(m, { x: gridX(m, 1, 0) + 4, y: gridY(m, 1, 2) + 12 });
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 2, c: 0 }, { start: 0, end: 0 }], "left of the link: its start");
  await clickAt(m, { x: gridX(m, 1, 1) - GRID.line, y: gridY(m, 1, 1) + 12 });
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 1, c: 0 }, { start: 13, end: 13 }], "the line after apple pie");
  assert.equal(m.view.field, m.view.cellField(table, 1, 0));
});

test("a press only the page hears on a cell its row lacks opens that cell, empty, in its own field, and what is typed there writes it", async () => {
  const doc = CELLS_DOC.replace("| [pear](https://e.com/p) | `x\\|y` |", "| pear |");
  const m = await page(doc, CELLS_SIZES), table = keyAt(m, 1), g = m.view.data.get(table).grid;
  await clickAt(m, { x: gridX(m, 1, 1) + g.widths[1] - 3, y: gridY(m, 1, 2) + 12 });
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field, m.view.field.value(), m.view.field.selection],
    [table, { r: 2, c: 1 }, m.view.cellField(table, 2, 1), "", { start: 0, end: 0 }], "right of where its text would be");
  escape(m);
  await clickAt(m, { x: gridX(m, 1, 1) + 3, y: gridY(m, 1, 2) + 12 });
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 2, c: 1 }, { start: 0, end: 0 }], "left of it");
  m.view.field.type("7", m.cx);
  assert.equal(m.view.text, doc.replace("| pear |", "| pear | 7 |"));
});

test("in a cell, Cmd+press on a link opens it and opens no cell; a plain press on the link selects it and shows its popover", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), state = m.view.cellField(table, 2, 0), [word] = state.tokens(), id = `md-field-${table}-2-0`;
  const cmd = { ...NO_MODS, platform: true }, bounds = { x: 100, y: 0, width: 100, height: 21 };
  fire(must(m.tree(), id), "on_mouse_down:left", press({ x: 150, y: 10 }, { modifiers: cmd }), m.cx);
  fire(cellInputOf(m, table, 2, 0), "on_token_click", { ...word, bounds, modifiers: cmd }, m.cx);
  fire(must(m.tree(), id), "on_mouse_up:left", press({ x: 150, y: 10 }, { modifiers: cmd }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual([m.cx.opened, m.view.activeKey], [["https://e.com/p"], null]);
  fire(must(m.tree(), id), "on_mouse_down:left", press({ x: 150, y: 10 }), m.cx);
  fire(cellInputOf(m, table, 2, 0), "on_token_click", { ...state.tokens()[0], bounds, modifiers: NO_MODS }, m.cx);
  fire(must(m.tree(), id), "on_mouse_up:left", press({ x: 150, y: 10 }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.known], [table, { r: 2, c: 0 }, { start: 0, end: 23, valid: true }], "the whole link");
  assert.deepEqual([addressOf(m), m.cx.opened.length], ["https://e.com/p", 1], "its popover, nothing opened");
});

test("typing in a cell writes that cell alone: letters; a | written \\| (the field holds it, its token draws |); a paste of two lines and a pipe as one line", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), state = await pressCell(m, table, 1, 1, 2);
  const row = text => CELLS_DOC.replace("| 12 |", `| ${text} |`);
  state.type("3", m.cx);
  assert.equal(m.view.text, row("123"));
  state.type("|", m.cx);
  assert.equal(m.view.text, row("123\\|"));
  assert.deepEqual([state.value(), state.selection], ["123\\|", { start: 5, end: 5 }], "the field holds what the file does, the caret after it");
  assert.equal(drawnField(m), "123|", "drawn as |");
  state.type("4", m.cx);
  assert.equal(m.view.text, row("123\\|4"));
  m.cx.clipboardText = "one\ntwo|three";
  act(m, "mdb-paste");
  assert.equal(m.view.text, row("123\\|4one two\\|three"));
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field.value()], [table, { r: 1, c: 1 }, "123\\|4one two\\|three"]);
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "table", "paragraph"]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, row("123\\|4"), "the paste: one entry");
  assert.deepEqual([m.view.cell, m.view.field.value()], [{ r: 1, c: 1 }, "123\\|4"], "undo puts the caret back in that cell");
});

test("in a cell, Backspace at a bold run's edge keeps the bold, words copied from a paragraph keep their formatting, a typed **w** turns bold, # stays text, / opens no menu, Enter and Shift+Enter write nothing", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  let state = await pressCell(m, table, 1, 0, 13);
  state.backspace(m.cx);
  assert.equal(m.view.text, CELLS_DOC.replace("apple **pie**", "apple **pi**"), "the bold kept");
  act(m, "mdb-shift-enter");
  act(m, "mdb-enter");
  assert.deepEqual([m.view.text, m.view.cell], [CELLS_DOC.replace("apple **pie**", "apple **pi**"), { r: 2, c: 0 }], "Shift+Enter: nothing; Enter: down a row");
  escape(m);
  await openBlock(m, 0);
  m.view.field.select(11, 25);
  keyUp(m, "right", { shift: true });
  await flush();
  act(m, "mdb-copy");
  state = await pressCell(m, table, 1, 1, 2);
  act(m, "mdb-paste");
  assert.ok(m.view.text.includes("| 12**bold** words |"), m.view.text);
  state = await pressCell(m, table, 2, 1, 6);
  for (const ch of " **w**") state.type(ch, m.cx);
  assert.ok(m.view.text.includes("| `x\\|y` **w** |"), m.view.text);
  assert.equal(drawnField(m), "x|y w", "the marks hidden");
  for (const ch of " /") state.type(ch, m.cx);
  assert.equal(m.view.slash, null, "no menu");
  state = await pressCell(m, table, 0, 1, 0);
  for (const ch of "# ") state.type(ch, m.cx);
  escape(m);
  assert.deepEqual(m.view.doc.blocks.map(b => b.kind), ["paragraph", "table", "paragraph"], "no heading");
  assert.ok(m.view.text.includes("| Name | # Size |") && m.view.text.includes("| `x\\|y` **w** / |"), m.view.text);
});

test("format keys act on a cell's selection as in a paragraph, one entry each; a selection in a cell shows the bar, Cmd+K opens the address box, and Cmd+Alt+M comments the selected text", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), state = await pressCell(m, table, 1, 1, 0, 2);
  assert.ok(barOf(m), "the bar over a selection in a cell");
  act(m, "mdb-bold");
  assert.equal(m.view.text, CELLS_DOC.replace("| 12 |", "| **12** |"));
  assert.deepEqual([m.view.cell, state.value()], [{ r: 1, c: 1 }, "**12**"]);
  act(m, "mdb-link");
  assert.deepEqual([Boolean(linkBoxOf(m)), barOf(m)], [true, null], "Cmd+K: the address box");
  act(m, "mdb-note-cancel");
  act(m, "mdb-undo");
  assert.equal(m.view.text, CELLS_DOC, "one Cmd+Z");
  act(m, "mdb-comment");
  assert.deepEqual([m.view.note?.kind, m.view.note?.range, m.view.blockAdd, m.view.cell], ["add", { start: 0, end: 2 }, null, { r: 1, c: 1 }], "a new comment on the cell's text");
});

test("Escape leaves the cell, once the bar over its selection has gone, and Enter on the page comes back to it with its selection; a press outside the table commits and leaves; a long word typed leaves the widths alone until the caret leaves the table", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  const state = await pressCell(m, table, 1, 1, 0, 2), widths = m.view.data.get(table).grid.widths;
  escape(m);
  assert.deepEqual([barOf(m), m.view.cell], [null, { r: 1, c: 1 }], "the bar goes first, as in a paragraph");
  escape(m);
  assert.deepEqual([m.view.activeKey, m.view.cell], [null, null]);
  await m.key("enter");
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field, state.selection], [table, { r: 1, c: 1 }, state, { start: 0, end: 2 }], "back in the cell, its selection");
  state.select(2);
  const long = "x".repeat(60);
  state.type(long, m.cx);
  act(m, "mdb-tab");
  assert.deepEqual([m.view.cell, m.view.data.get(table).grid.widths], [{ r: 2, c: 0 }, widths], "the widths stay while the caret is in the table");
  await clickAt(m, { x: X + 10, y: topOf(m, 2) + 20 });
  assert.equal(m.view.activeKey, keyAt(m, 2), "a press outside the table");
  assert.ok(m.view.text.includes(`| 12${long} |`));
  assert.notDeepEqual(m.view.data.get(table).grid.widths, widths, "worked out again once it left");
  await pressCell(m, table, 1, 1, 0, 0);
  m.view.field.type("", m.cx);
  m.view.field.select(0, m.view.field.value().length);
  m.view.field.type("", m.cx);
  escape(m);
  assert.ok(m.view.text.includes("| apple **pie** |  |"), "a cell typed empty stays an empty cell");
});

test("Tab and Shift+Tab select the next and the previous cell's whole text in reading order, the header first; before the first nothing", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 0, 0, 1);
  const at = () => [m.view.cell, m.view.field.value(), m.view.field.selection];
  act(m, "mdb-shift-tab");
  assert.deepEqual(at(), [{ r: 0, c: 0 }, "Name", { start: 1, end: 1 }], "before the first: nothing");
  act(m, "mdb-tab");
  assert.deepEqual(at(), [{ r: 0, c: 1 }, "Size", { start: 0, end: 4 }]);
  act(m, "mdb-tab");
  assert.deepEqual(at(), [{ r: 1, c: 0 }, "apple **pie**", { start: 0, end: 13 }], "the next row");
  for (let i = 0; i < 3; i++) act(m, "mdb-tab");
  assert.deepEqual(at(), [{ r: 2, c: 1 }, "`x\\|y`", { start: 0, end: 6 }]);
  act(m, "mdb-shift-tab");
  assert.deepEqual(at(), [{ r: 2, c: 0 }, "[pear](https://e.com/p)", { start: 0, end: 23 }]);
  assert.equal(m.view.text, CELLS_DOC);
});

test("undo and redo of a cell's typing open that cell; a merge from disk keeps the edited cell; a change elsewhere sets the value of the changed cells' fields alone", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  let field = await pressCell(m, table, 2, 1, 6);
  field.type("z", m.cx);
  field.type("z", m.cx);
  await clickAt(m, { x: X + 10, y: topOf(m, 2) + 20 });
  act(m, "mdb-undo");
  assert.equal(m.view.text, CELLS_DOC, "one run");
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field.selection], [table, { r: 2, c: 1 }, { start: 6, end: 6 }], "back in the cell");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.cell, m.view.field.value(), m.view.field.selection], [{ r: 2, c: 1 }, "`x\\|y`zz", { start: 8, end: 8 }]);
  field = m.view.field;
  field.type("!", m.cx);
  await m.save();
  field.select(4);
  const theirs = m.view.text.replace("Intro with", "Intro, with").replace("| apple **pie** |", "| apple tart |");
  const sets = [0, 1, 2].flatMap(r => [0, 1].map(c => m.view.cellField(table, r, c))).map(s => [s, s.log.filter(([x]) => x === "set_value").length]);
  state.disk.set(FILE, theirs);
  await m.touch([FILE]);
  assert.ok(m.view.text.includes("| apple tart |") && m.view.text.includes("`x\\|y`zz! |"), m.view.text);
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field], [table, { r: 2, c: 1 }, field], "the merge keeps the edited cell");
  const setNow = sets.map(([s, n]) => s.log.filter(([x]) => x === "set_value").length - n);
  assert.deepEqual(setNow, [0, 0, 1, 0, 0, 0], "only apple's field took a value");
  assert.equal(m.view.cellField(table, 1, 0).value(), "apple tart");
});

test("a merge from disk that leaves the edited cell's table kept as source ends the editing: the table drawn as its source, its cells' fields let go", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  const field = await pressCell(m, table, 1, 1, 2);
  field.type("3", m.cx);
  await m.save();
  const theirs = m.view.text.replace("| apple **pie** | 123 |", "| apple **pie** | 123 | extra |");
  state.disk.set(FILE, theirs);
  await m.touch([FILE]);
  assert.equal(m.view.text, theirs);
  const d = m.view.data.get(keyAt(m, 1));
  assert.deepEqual([m.view.activeKey, m.view.cell, d.look, d.mode, liveCells(m)], [null, null, "boxed", "rendered", 0]);
  assert.equal(viewAt(m, 1).markdown, theirs.split("\n").slice(2, 6).join("\n"), "its source, in Reading's TextView");
});

test("blanks typed at a cell's ends stay in its field through a merge from disk and Alt+Up, and what is typed next goes after them", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  const row = text => `| ${text} |`, field = () => [m.view.cell, m.view.field.value(), m.view.field.selection];
  const state0 = await pressCell(m, table, 1, 1, 0);
  state0.type(" ", m.cx);
  state0.select(3);
  state0.type(" ", m.cx);
  assert.ok(m.view.text.includes(row(" 12 ")), m.view.text);
  await m.save();
  state.disk.set(FILE, m.view.text.replace("Intro with", "Intro, with"));
  await m.touch([FILE]);
  assert.ok(m.view.text.startsWith("Intro, with"), m.view.text);
  assert.deepEqual(field(), [{ r: 1, c: 1 }, " 12 ", { start: 4, end: 4 }], "the merge keeps both blanks and the caret");
  m.view.field.type("b", m.cx);
  m.view.field.type(" ", m.cx);
  assert.ok(m.view.text.includes(row(" 12 b ")), m.view.text);
  act(m, "mdb-move-up");
  assert.ok(m.view.text.startsWith("| Name | Size |"), m.view.text);
  assert.deepEqual(field(), [{ r: 1, c: 1 }, " 12 b ", { start: 6, end: 6 }], "Alt+Up keeps them");
  m.view.field.type("c", m.cx);
  m.view.field.type(" ", m.cx);
  assert.ok(m.view.text.includes(row(" 12 b c ")), m.view.text);
  const g = m.view.data.get(table).grid;
  await clickAt(m, { x: gridX(m, 0, 1) + g.widths[1] - 3, y: gridY(m, 0, 1) + 12 });
  assert.deepEqual(field(), [{ r: 1, c: 1 }, " 12 b c ", { start: 8, end: 8 }], "a press on its padding: the end of what it shows");
});

test("Alt+Up in a cell moves the whole table up and the caret stays where it was in that cell", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 1, 1, 1);
  act(m, "mdb-move-up");
  assert.ok(m.view.text.startsWith("| Name | Size |"), m.view.text);
  assert.deepEqual([m.view.blockByKey(m.view.activeKey).kind, m.view.cell, m.view.field.value(), m.view.field.selection], ["table", { r: 1, c: 1 }, "12", { start: 1, end: 1 }]);
});

// The blocks of SHORT_ROW_DOC: the intro (0), a table of three columns whose last row has its first cell alone (1), End
// (2). Every cell that row lacks starts where its line ends.
const SHORT_ROW_DOC = ["Intro", "", "| A | B | C |", "|---|---|---|", "| pear |", "", "End", ""].join("\n");
const SHORT_ROW_SIZES = { 0: 24, 1: 14 + gridH(2), 2: 38 };
async function lastCellOfShortRow(m, table) {
  await pressCell(m, table, 1, 0, 4);
  act(m, "mdb-tab");
  act(m, "mdb-tab");
  assert.deepEqual([m.view.cell, m.view.field, m.view.field.value()], [{ r: 1, c: 2 }, m.view.cellField(table, 1, 2), ""], "the row's last cell, which it lacks");
  return m.view.field;
}

test("a cell its row lacks, opened with nothing typed in it, stays the edited cell through a merge from disk, and what is typed then writes it", async () => {
  const m = await page(SHORT_ROW_DOC, SHORT_ROW_SIZES), table = keyAt(m, 1), field = await lastCellOfShortRow(m, table);
  const theirs = SHORT_ROW_DOC.replace("Intro", "Intro, merged");
  state.disk.set(FILE, theirs);
  await m.touch([FILE]);
  assert.equal(m.view.text, theirs);
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field, field.value(), field.selection], [table, { r: 1, c: 2 }, field, "", { start: 0, end: 0 }], "the merge keeps it");
  field.type("7", m.cx);
  assert.equal(m.view.text, theirs.replace("| pear |", "| pear | | 7 |"));
});

test("undo of the letters typed into a cell its row lacks opens that cell again, empty, from the cell or from outside the table; redo puts them back in it", async () => {
  const m = await page(SHORT_ROW_DOC, SHORT_ROW_SIZES), table = keyAt(m, 1), field = await lastCellOfShortRow(m, table);
  const typed = SHORT_ROW_DOC.replace("| pear |", "| pear | | 78 |"), at = () => [m.view.activeKey, m.view.cell, m.view.field.value(), m.view.field.selection];
  field.type("7", m.cx);
  field.type("8", m.cx);
  assert.equal(m.view.text, typed);
  act(m, "mdb-undo");
  assert.equal(m.view.text, SHORT_ROW_DOC, "one run");
  assert.deepEqual(at(), [table, { r: 1, c: 2 }, "", { start: 0, end: 0 }], "back in the cell typed in");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...at()], [typed, table, { r: 1, c: 2 }, "78", { start: 2, end: 2 }]);
  await clickAt(m, { x: X + 10, y: topOf(m, 2) + 20 });
  assert.equal(m.view.activeKey, keyAt(m, 2), "left for End");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...at()], [SHORT_ROW_DOC, table, { r: 1, c: 2 }, "", { start: 0, end: 0 }], "from outside the table");
});

test("Page Down past the last block from a cell of a table that ends the note goes to the end of its last cell, Page Up past the first to its first cell's start", async () => {
  const doc = "| Name | Size |\n|---|---|\n| apple | 12 |\n| pear | 7 |\n";
  const m = await page(doc, { 0: 14 + gridH(3) }), table = keyAt(m, 0);
  await pressCell(m, table, 0, 1, 2);
  act(m, "mdb-pagedown");
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 2, c: 1 }, { start: 1, end: 1 }]);
  act(m, "mdb-pageup");
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 0, c: 0 }, { start: 0, end: 0 }]);
});

test("while a cell of a table is edited its cells' cards stay level with their grid rows and follow what is typed: a comment typed in gets its card, one deleted loses it", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table");
    const wants = () => m.view.cardList().map(e => 28 + e.want);
    const was = wants();
    const state = await pressCell(m, table, 2, 0, 4);
    state.type("s", m.cx);
    assert.deepEqual([m.view.cell, wants()], [{ r: 2, c: 0 }, was]);
    assert.deepEqual(was.slice(1), [0, 1, 2].map(row => rowLevel(m, table, row)));
    for (const ch of " {>>new<<}") state.type(ch, m.cx);
    const ids = () => m.view.cardList().map(e => e.id).filter(id => id.includes("-cell-"));
    assert.deepEqual([m.view.cell, ids(), wants().slice(1)], [{ r: 2, c: 0 }, [0, 1, 2, 3].map(n => `md-card-${table}-cell-${n}`), [0, 1, 2, 2].map(row => rowLevel(m, table, row))], "the typed comment's card, level with its row");
    assert.equal(textOf(must(m.tree(), "md-comments")), "5 comments");
    state.select(5, state.value().length);
    state.type("", m.cx);
    assert.deepEqual([m.view.cell, state.value(), ids().length, textOf(must(m.tree(), "md-comments"))], [{ r: 2, c: 0 }, "pears", 3, "4 comments"], "deleted: its card gone");
  });
});

test("cell fields go with their rows: scrolling a note of tables to and fro, a reload, Markdown and back end with exactly the fields of the rows near the page and the edited cell's; every one let go was released once, and the pane closing releases the rest", async () => {
  const table = n => `| a | b |\n|---|---|\n${Array.from({ length: n }, (_, i) => `| r${i} | **s${i}** |`).join("\n")}`;
  const doc = Array.from({ length: 6 }, (_, k) => `Para ${k}\n\n${table(60)}`).join("\n\n") + "\n";
  const made = [], realNew = TextareaState.new;
  TextareaState.new = function (options) {
    const s = realNew.call(this, options);
    made.push(s);
    return s;
  };
  let m;
  try {
    m = await mount({ disk: doc });
    viewportOf(m, 900, 600);
    await flush();
    await scrollThrough(m);
    const edited = await pressCell(m, keyAt(m, 1), 3, 1, 1);
    await m.key("cmd-e");
    assert.equal(liveCells(m), 0, "none in the Markdown view");
    await m.key("cmd-e");
    state.disk.set(FILE, doc.replace("| r5 |", "| R5 |"));
    await m.touch([FILE]);
    await scrollThrough(m);
    m.view.scrollTo(m.view.contentH(), m.cx);
    await flush();
    m.view.scrollTo(m.view.sums[3] - 100, m.cx);
    await flush();
    assert.equal(edited.released, true, "the cell left by Markdown went with the rest");
  } finally { delete TextareaState.new; }
  const view = m.view, screen = view.viewH(), top = view.offset - 28, near = [];
  for (let i = 0; i < view.blocks.length; i++) {
    const d = view.data.get(view.blocks[i].key);
    if (d.look !== "grid") continue;
    const heights = view.gridHeights(d);
    let y = view.sums[i] + d.space + GRID.line;
    heights.forEach((h, r) => {
      if (y < top + 2 * screen && y + h > top - screen) near.push(...[0, 1].map(c => `${view.blocks[i].key}:${r}:${c}`));
      y += h;
    });
  }
  if (view.cell) near.push(`${view.activeKey}:${view.cell.r}:${view.cell.c}`);
  const live = [...view.cellFields.entries()].flatMap(([key, t]) => [...t.cells.keys()].map(rc => `${key}:${rc}`));
  assert.deepEqual(live.sort(), [...new Set(near)].sort(), "the rows within a screen of the page, and the cell Reading opened again");
  const cells = made.filter(s => view.cellKeys.has(s) || s.releases);
  assert.ok(cells.length > 2 * live.length, `${cells.length} cell fields made`);
  for (const s of cells) assert.equal(s.releases ?? 0, view.cellKeys.has(s) ? 0 : 1, "live ones never released, the others once");
  const left = [...view.cellKeys.keys()];
  await view.close(m.cx);
  assert.ok(left.length > 0 && left.every(s => s.releases === 1), "closing the pane releases every cell field");
});

// The words of the third row's second cell of MIDDLE_DOC, 71 characters that wrap in that column's 340 px: the first
// row ends after "from the ".
const LATE = "ripe and sweet, picked late in the autumn from the old tree by the wall";
// The blocks of MIDDLE_DOC: the intro (0), a table of four rows and three columns (1), End (2).
const MIDDLE_DOC = ["Intro", "", "| Name | Notes | Size |", "|---|---|---|", "| apple | crisp | 1 |", `| pear | ${LATE} | 2 |`, "| plum | dark | 3 |", "", "End", ""].join("\n");
const MIDDLE_SIZES = { 0: 24, 1: 14 + gridH(4) + STYLES.cell.size * STYLES.cell.lh, 2: 38 };
// The blocks of LINK_CELLS: the intro (0), a table whose second column is centred, its third row's second cell holding a
// link after 19 letters, in a text box narrower than the column (1), End (2).
const LINK_CELLS = ["Intro", "", "| Name | Notes |", "|---|:---:|", "| apple | crisp and cold from the shelf by the door |", "| pear | a few words before [the docs](https://e.com/d) now |", "| plum | dark |", "", "End", ""].join("\n");
const LINK_CELL_SIZES = { 0: 24, 1: 14 + gridH(4), 2: 38 };
const BEFORE_LINK = "a few words before ".length;
// How far apart a cell's field draws its letters here: closer than the editor's estimate (STYLES.cell.size * 0.47), so
// a float placed from where a press was is told apart from one the estimate places.
const DRAWN_CELL = 6;
// Where cell (r, c) of table block i draws its text on the screen: inside its padding, and in a centred or right-aligned
// column inside the box as wide as its text.
const cellOrigin = (m, i, r, c) => {
  const g = m.view.data.get(keyAt(m, i)).grid, inner = g.widths[c] - 2 * GRID.padX, box = g.boxes[r][c] || inner;
  const room = g.aligns[c] === "center" ? (inner - box) / 2 : g.aligns[c] === "right" ? inner - box : 0;
  return { x: gridX(m, i, c) + GRID.padX + room, y: gridY(m, i, r) + GRID.padY };
};
// A press on cell (r, c)'s field of table block i at `local`, from its text's top-left, as the cell's wrapper hears it.
const cellPress = (m, i, r, c, local, more = {}) => {
  const o = cellOrigin(m, i, r, c);
  return press({ x: o.x + local.x, y: o.y + local.y }, { local_position: { ...local }, ...more });
};
// A drag in cell (r, c)'s field of table block i from `from` to `to` ({ x, y } from its text's top-left), the field
// selecting `range`; with clicks 2 a double-click at `from`. Read out 30 ms after the mouse-up.
async function dragInCell(m, i, r, c, from, to, range, clicks = 1) {
  const key = keyAt(m, i), state = m.view.cellField(key, r, c), wrap = () => must(m.tree(), `md-field-${key}-${r}-${c}`);
  fire(wrap(), "on_mouse_down:left", cellPress(m, i, r, c, from, { click_count: clicks }), m.cx);
  state.select(range.start, range.end);
  if (m.view.field !== state) state.handlers.focus({}, m.cx);
  fire(wrap(), "on_mouse_up:left", cellPress(m, i, r, c, to, { click_count: clicks }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
}
// A click on token `t` of cell (r, c)'s field of table block i, `share` of the way across it, the token on the field's
// first row with its letters `advance` px apart: as clickToken does for a block's field.
async function clickCellToken(m, i, r, c, t, { modifiers = NO_MODS, share = 0.5, advance = DRAWN_CELL } = {}) {
  const key = keyAt(m, i), state = m.view.cellField(key, r, c), wrap = () => must(m.tree(), `md-field-${key}-${r}-${c}`);
  const row = m.view.data.get(key).row, o = cellOrigin(m, i, r, c);
  const x = drawnBefore(state, t.range.start) * advance, width = t.token.label.length * advance, local = { x: x + share * width, y: row / 2 };
  fire(wrap(), "on_mouse_down:left", cellPress(m, i, r, c, local, { modifiers }), m.cx);
  if (m.view.field !== state && !modifiers.platform) state.handlers.focus({}, m.cx);
  state.select(t.range.start, t.range.end);
  fire(cellInputOf(m, key, r, c), "on_token_click", { ...t, bounds: { x: o.x + x, y: o.y, width, height: row }, modifiers }, m.cx);
  fire(wrap(), "on_mouse_up:left", cellPress(m, i, r, c, local, { modifiers }), m.cx);
  await flush();
  await fire_timers(m.cx, { ms: 30 });
}
const BAR_H = BAR.button + 2 * (BAR.pad + 1);
const wordIn = (text, word) => ({ start: text.indexOf(word), end: text.indexOf(word) + word.length });

test("the format bar over words selected in a cell of the third row and second column: after a drag forward or back, over the row and at the x the mouse gave; after a double-click, left of the press by at most the word; after Shift+arrows and a right-click, where the text wrapped at the cell's width puts it; Comment first, no Text style or List; Bold is one entry and the Colour menu colours the words", async () => {
  const m = await page(MIDDLE_DOC, MIDDLE_SIZES), table = keyAt(m, 1), state = m.view.cellField(table, 2, 1);
  const advance = m.view.calOf("cell").advance, row = m.view.data.get(table).row, w = m.view.data.get(table).grid.widths[1] - 2 * GRID.padX;
  const drawnRows = referenceRows(LATE, w / DRAWN_CELL), estimatedRows = referenceRows(LATE, w / advance);
  assert.deepEqual([w, drawnRows, estimatedRows], [340, [0, 55], [0, 51]], "two rows in the cell's 340 px, as drawn and as estimated");
  const placeIn = (rows, px) => k => {
    const r = rows.findLastIndex(s => s <= k);
    return { x: (k - rows[r]) * px, y: (r + 0.5) * row, row: r };
  };
  const place = placeIn(drawnRows, DRAWN_CELL), estimate = placeIn(estimatedRows, advance);
  const over = (p, why, lowest = p.x) => {
    const o = cellOrigin(m, 1, 2, 1), bar = barOf(m)?.style;
    assert.ok(bar, `${why}: the bar`);
    assert.equal(bar.top, o.y + p.row * row - BAR.gap - BAR_H, `${why}: over row ${p.row}`);
    assert.ok(bar.left >= o.x + lowest - 1e-6 && bar.left <= o.x + p.x + 1e-6, `${why}: ${bar.left} for ${o.x + lowest} to ${o.x + p.x}`);
  };
  const tree = wordIn(LATE, "old tree"), by = wordIn(LATE, "by the"), wall = wordIn(LATE, "wall"), old = wordIn(LATE, "old"), autumn = wordIn(LATE, "autumn");
  assert.deepEqual([place(tree.start).row, estimate(tree.start).row], [0, 1], "\"old\" drawn on the first row, estimated on the second");
  await dragInCell(m, 1, 2, 1, place(tree.start), place(tree.end), tree);
  assert.deepEqual([m.view.cell, selectedText(m)], [{ r: 2, c: 1 }, "old tree"]);
  over(place(tree.start), "a drag forward: the press");
  await dragInCell(m, 1, 2, 1, place(by.end), place(by.start), by);
  over(place(by.start), "a drag back on the cell's second row: the release");
  const rowStart = { start: drawnRows[1], end: by.end }, o = cellOrigin(m, 1, 2, 1);
  fire(must(m.tree(), `md-field-${table}-2-1`), "on_mouse_down:left", cellPress(m, 1, 2, 1, place(by.end)), m.cx);
  state.select(rowStart.start, rowStart.end);
  up(m, { x: o.x - 20, y: o.y + place(by.end).y });
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.equal(selectedText(m), "tree by the");
  over({ x: 0, row: 1 }, "a drag back let go left of the cell, which the page hears: its row's start");
  const inWall = place(wall.start + 2);
  await dragInCell(m, 1, 2, 1, inWall, inWall, wall, 2);
  over(inWall, "a double-click", inWall.x - (wall.end - wall.start) * advance);
  state.select(old.start, old.end);
  cellKeyUp(m, table, 2, 1, "right", { shift: true });
  await flush();
  over(estimate(old.start), "Shift+arrows: wrapped at the cell's width");
  state.select(autumn.start + 2);
  fire(must(m.tree(), `md-field-${table}-2-1`), "on_mouse_up:right", press({ x: 0, y: 0 }, { button: "right" }), m.cx);
  await flush();
  assert.equal(selectedText(m), "autumn", "a right-click selects the word under it");
  over(estimate(autumn.start), "a right-click: the estimate");
  assert.deepEqual(barButtons(m), ["comment", "|", "bold", "italic", "underline", "strike", "code", "|", "color", "|", "link"]);
  const entries = m.view.history.entries.length;
  barPress(m, "bold");
  assert.equal(m.view.text, MIDDLE_DOC.replace("the autumn", "the **autumn**"));
  assert.deepEqual([m.view.history.entries.length, m.view.cell, selectedText(m).includes("autumn"), isPressed(must(m.tree(), "md-format-bold"))], [entries + 1, { r: 2, c: 1 }, true, true]);
  act(m, "mdb-undo");
  assert.equal(m.view.text, MIDDLE_DOC, "one Cmd+Z");
  m.view.field.select(autumn.start, autumn.end);
  cellKeyUp(m, table, 2, 1, "right", { shift: true });
  await flush();
  barPress(m, "color");
  rowPress(m, "text-red");
  assert.equal(m.view.text, MIDDLE_DOC.replace("the autumn", 'the <span style="color: red">autumn</span>'));
  assert.deepEqual([m.view.cell, Boolean(barOf(m)), m.view.doc.blocks.map(b => b.kind)], [{ r: 2, c: 1 }, true, ["paragraph", "table", "paragraph"]]);
});

test("in a header cell Cmd+B writes ** round the word, which the header draws bold already, and the bar shows Bold pressed only once the marks are there", async () => {
  const m = await page(MIDDLE_DOC, MIDDLE_SIZES), table = keyAt(m, 1), advance = m.view.calOf("head").advance, row = m.view.data.get(table).row;
  await dragInCell(m, 1, 0, 1, { x: 0, y: row / 2 }, { x: 5 * advance, y: row / 2 }, { start: 0, end: 5 });
  assert.deepEqual([m.view.cell, selectedText(m), Boolean(barOf(m)), isPressed(must(m.tree(), "md-format-bold"))], [{ r: 0, c: 1 }, "Notes", true, false]);
  act(m, "mdb-bold");
  assert.equal(m.view.text, MIDDLE_DOC.replace("| Notes |", "| **Notes** |"));
  assert.deepEqual([m.view.cell, isPressed(must(m.tree(), "md-format-bold"))], [{ r: 0, c: 1 }, true]);
  assert.equal(barOf(m).style.top, cellOrigin(m, 1, 0, 1).y - BAR.gap - BAR_H, "over the header's row");
});

test("a press on a link in a cell selects it and shows its popover over it, its left at the link's start as drawn inside a centred column's box; Open, Copy, Edit (Enter applies, Escape goes back) and Remove (one entry); a second press places the caret; Escape or the caret leaving closes it", async () => {
  const m = await page(LINK_CELLS, LINK_CELL_SIZES), table = keyAt(m, 1), state = m.view.cellField(table, 2, 1);
  const advance = m.view.calOf("cell").advance, value = state.value(), link = { start: value.indexOf("["), end: value.indexOf(")") + 1 };
  const g = m.view.data.get(table).grid, docsAt = value.indexOf("docs"), docs = () => state.tokens().find(t => t.range.start <= docsAt && docsAt < t.range.end);
  assert.ok(g.boxes[2][1] < g.widths[1] - 2 * GRID.padX, "the cell's text box is narrower than its column");
  // From the pressed word: within a few px of where the link starts as drawn ("the " before "docs" estimated).
  const over = (why, x = BEFORE_LINK * DRAWN_CELL, slack = 3) => {
    const o = cellOrigin(m, 1, 2, 1), pop = popoverOf(m)?.style;
    assert.ok(pop, `${why}: the popover`);
    assert.equal(pop.top, o.y - BAR.gap - pop.h, `${why}: over the cell's row`);
    assert.ok(Math.abs(pop.left - (o.x + x)) <= slack, `${why}: ${pop.left} for ${o.x + x}`);
  };
  assert.ok(BEFORE_LINK * (advance - DRAWN_CELL) > 10, "the estimate of the link's start is far from where it is drawn");
  await clickCellToken(m, 1, 2, 1, docs());
  assert.deepEqual([m.view.activeKey, m.view.cell, state.selection, barOf(m)], [table, { r: 2, c: 1 }, link, null], "the whole link, no bar");
  over("pressed on its second word");
  assert.equal(addressOf(m), "https://e.com/d");
  assertNoSource(m, "https://e.com/d", "the link selected");
  linkPress(m, "open");
  linkPress(m, "copy");
  assert.deepEqual([m.cx.opened, m.cx.read_from_clipboard()], [["https://e.com/d"], "https://e.com/d"]);
  linkPress(m, "edit");
  const box = linkBoxOf(m).style, o = cellOrigin(m, 1, 2, 1);
  assert.deepEqual([popoverOf(m), box.top, m.view.linkField.value()], [null, o.y - BAR.gap - LINK_BOX.h, "https://e.com/d"], "Edit: the address box in the popover's place");
  assert.ok(Math.abs(box.left - (o.x + BEFORE_LINK * DRAWN_CELL)) <= 3, `${box.left} for ${o.x + BEFORE_LINK * DRAWN_CELL}`);
  act(m, "mdb-note-cancel");
  assert.deepEqual([Boolean(popoverOf(m)), linkBoxOf(m), m.view.text], [true, null, LINK_CELLS], "Escape: back to the popover");
  linkPress(m, "edit");
  typeAddress(m, "https://e.com/x|y");
  const piped = LINK_CELLS.replace("(https://e.com/d)", "(https://e.com/x\\|y)");
  assert.equal(m.view.text, piped);
  assert.deepEqual([m.view.cell, addressOf(m), m.view.doc.blocks.map(b => b.kind)], [{ r: 2, c: 1 }, "https://e.com/x|y", ["paragraph", "table", "paragraph"]], "Enter: the popover shows the new address");
  over("after Enter, the text rewritten: the estimate at the cell's advance", BEFORE_LINK * advance, 1e-6);
  const entries = m.view.history.entries.length;
  linkPress(m, "remove");
  assert.deepEqual([m.view.text, selectedText(m), m.view.history.entries.length, popoverOf(m)], [LINK_CELLS.replace("[the docs](https://e.com/d)", "the docs"), "the docs", entries + 1, null], "Remove: the text kept and selected");
  act(m, "mdb-undo");
  assert.equal(m.view.text, piped, "one Cmd+Z");
  await clickCellToken(m, 1, 2, 1, docs());
  over("pressed again after the undo");
  await clickCellToken(m, 1, 2, 1, docs(), { share: 0.1 });
  assert.equal(m.view.known.start, m.view.known.end, "a second press places the caret");
  over("the caret in the link");
  escape(m);
  assert.deepEqual([popoverOf(m), m.view.cell], [null, { r: 2, c: 1 }], "Escape closes it, the cell still edited");
  await clickCellToken(m, 1, 2, 1, docs());
  m.view.field.select(m.view.field.value().length);
  cellKeyUp(m, table, 2, 1, "right");
  await flush();
  assert.equal(popoverOf(m), null, "the caret left the link");
});

test("Cmd+K in a cell: over a selection the address box writes a link, its | written \\| so the table keeps its shape; in a link it edits that link; at a caret outside a word it writes the address as a link", async () => {
  const m = await page(LINK_CELLS, LINK_CELL_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 1, 1, 0, 5);
  act(m, "mdb-link");
  const box = linkBoxOf(m).style, o = cellOrigin(m, 1, 1, 1);
  assert.equal(box.top, o.y - BAR.gap - LINK_BOX.h, "over the cell's row");
  assert.ok(Math.abs(box.left - o.x) < 1, `${box.left} for ${o.x}`);
  typeAddress(m, "https://e.com/a|b");
  const crisp = LINK_CELLS.replace("| crisp and", "| [crisp](https://e.com/a\\|b) and");
  assert.equal(m.view.text, crisp);
  assert.deepEqual([m.view.cell, addressOf(m)], [{ r: 1, c: 1 }, "https://e.com/a|b"]);
  escape(m);
  escape(m);
  assert.deepEqual(m.view.data.get(table).grid.texts.map(cells => cells.length), [2, 2, 2, 2], "four rows of two cells");
  const state = await pressCell(m, table, 2, 1, 0);
  state.select(state.value().indexOf("docs"));
  cellKeyUp(m, table, 2, 1, "right");
  await flush();
  act(m, "mdb-link");
  assert.equal(m.view.linkField.value(), "https://e.com/d", "a caret in the link: its address");
  typeAddress(m, "other.md");
  assert.equal(m.view.text, crisp.replace("(https://e.com/d)", "(other.md)"));
  const dark = await pressCell(m, table, 3, 1, 4);
  dark.type(" ", m.cx);
  act(m, "mdb-link");
  typeAddress(m, "https://e.com/a|b");
  assert.equal(m.view.text, crisp.replace("(https://e.com/d)", "(other.md)").replace("| dark |", "| dark [https\\://e.com/a\\|b](https://e.com/a\\|b) |"));
  assert.equal(drawnText(m.view.field), "dark https://e.com/a|b", "the address shown as typed");
  escape(m);
  escape(m);
  assert.deepEqual([m.view.doc.blocks.map(b => b.kind), m.view.data.get(table).grid.texts.map(cells => cells.length)], [["paragraph", "table", "paragraph"], [2, 2, 2, 2]]);
});

test("a press on commented text in a cell places the caret at the pressed letter: nothing is picked and its highlight is drawn as before", async () => {
  const m = await page(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), state = m.view.cellField(table, 1, 1), i = m.view.at.get(table);
  const twelve = state.tokens().find(t => t.token.label === "12"), input = () => cellInputOf(m, table, 1, 1);
  const bgs = () => [...new Set(state.tokens().flatMap(x => all(input().token({ token: x.token, range: x.range, selected: false, line_height: 21, available_width: 300 }, m.cx), n => n.style.bg !== undefined).map(n => n.style.bg)))];
  assert.deepEqual(bgs(), [m.view.highlight], "highlighted");
  await clickCellToken(m, i, 1, 1, twelve, { share: 0.5 });
  assert.deepEqual([m.view.cell, m.view.known.start === m.view.known.end, m.view.element, m.view.elementFloat(theme())], [{ r: 1, c: 1 }, true, null, null]);
  assert.deepEqual(bgs(), [m.view.highlight], "its highlight as before, not the active comment's");
});

test("a link's popover over a cell follows its text as the page scrolls and as a row above the edited one grows", async () => {
  const m = await page(LINK_CELLS, LINK_CELL_SIZES, 300), table = keyAt(m, 1), state = m.view.cellField(table, 2, 1);
  await clickCellToken(m, 1, 2, 1, state.tokens().find(t => t.token.label === "docs"));
  const at = () => [popoverOf(m).style.top, popoverOf(m).style.left], [top, left] = at();
  const o = cellOrigin(m, 1, 2, 1);
  assert.deepEqual([top, Math.abs(left - (o.x + BEFORE_LINK * DRAWN_CELL)) <= 3], [o.y - BAR.gap - popoverOf(m).style.h, true], "where the press put it");
  wheel(m, -30);
  assert.deepEqual([m.view.offset, ...at()], [30, top - 30, left], "up with the page");
  const grown = m.view.gridHeights(m.view.data.get(table))[1] + 21;
  rowReport(m, table, 1, grown);
  await flush();
  assert.deepEqual([m.view.offset, ...at()], [30, top - 30 + 21, left], "down with its row");
});

test("typing at the end of a tall cell near the foot of the pane scrolls the page to keep the caret's row in view", async () => {
  const long = Array.from({ length: 30 }, (_, k) => `word${k}`).join(" "), viewH = 250;
  const doc = ["Intro", "", "Some words", "", "| A | B |", "|---|---|", `| ${long} | x |`, "", "End", ""].join("\n");
  const m = await page(doc, { 0: 24, 1: 38, 2: 14 + gridH(2) + 4 * 21, 3: 38 }, viewH), table = keyAt(m, 2);
  const advance = m.view.calOf("cell").advance, row = m.view.data.get(table).row;
  assert.equal(m.view.offset, 0);
  const state = await pressCell(m, table, 1, 0, long.length);
  state.type("s", m.cx);
  const rows = referenceRows(`${long}s`, (m.view.data.get(table).grid.widths[0] - 2 * GRID.padX) / advance), last = rows.length - 1;
  assert.ok(last >= 3, `${rows.length} rows`);
  const y = 28 + m.view.sums[2] + m.view.data.get(table).space + GRID.line + m.view.gridHeights(m.view.data.get(table))[0] + GRID.padY + last * row;
  assert.equal(m.view.offset, y + row - viewH + REVEAL.bottom, "the caret's row at the pane's foot");
});

test("a cell's field declares rows=one while its text fits one row of the cell, rows=many while it wraps there, and many once typing makes it wrap", async () => {
  const m = await page(MIDDLE_DOC, MIDDLE_SIZES), table = keyAt(m, 1);
  const context = (r, c) => must(m.tree(), `md-field-${table}-${r}-${c}`).style.key_context;
  const crisp = await pressCell(m, table, 1, 1, 5);
  assert.deepEqual([m.view.rows, context(1, 1)], ["one", `${TEXT} rows=one`], "a short cell");
  await pressCell(m, table, 2, 1, 3);
  assert.deepEqual([m.view.rows, context(2, 1)], ["many", `${TEXT} rows=many`], "a wrapped one");
  await pressCell(m, table, 1, 1, 5);
  assert.equal(m.view.rows, "one");
  crisp.type(` ${"x".repeat(46)}`, m.cx);
  assert.deepEqual([m.view.rows, context(1, 1)], ["many", `${TEXT} rows=many`], "typed until it wraps: 52 letters in 340 px");
});

// The blocks of FITTED_CELLS: the intro (0), a table whose second column is left-aligned and as wide as its widest
// text, cell (1, 1)'s (1), End (2).
const FITTED_CELLS = ["Intro", "", "| Name | Notes |", "|---|---|", "| apple | crisp and cold from the shelf |", "| pear | dark |", "", "End", ""].join("\n");
const FITTED_SIZES = { 0: 24, 1: 14 + gridH(3), 2: 38 };

test("a cell's field declares rows=one while its text just fits its text box: the widest of a left or a centred column, a centred cell in the box as wide as its text; many once one more letter wraps it", async () => {
  const fits = async (doc, sizes, r, c, text, at, why) => {
    const m = await page(doc, sizes), table = keyAt(m, 1), g = m.view.data.get(table).grid, advance = m.view.calOf("cell").advance;
    const box = g.boxes[r][c] || g.widths[c] - 2 * GRID.padX, px = text.length * advance;
    assert.ok(px <= box && px > 0.9 * box, `${why}: ${px} px of text in ${box}, past a paragraph's 90 %`);
    const state = await pressCell(m, table, r, c, at);
    assert.deepEqual([drawnText(state), m.view.rows, must(m.tree(), `md-field-${table}-${r}-${c}`).style.key_context], [text, "one", `${TEXT} rows=one`], why);
    return { m, state, context: () => must(m.tree(), `md-field-${table}-${r}-${c}`).style.key_context };
  };
  const shelf = "crisp and cold from the shelf", left = await fits(FITTED_CELLS, FITTED_SIZES, 1, 1, shelf, shelf.length, "the widest of a left-aligned column");
  left.state.type("s", left.m.cx);
  assert.deepEqual([left.m.view.rows, left.context()], ["many", `${TEXT} rows=many`], "one letter more wraps it");
  await fits(LINK_CELLS, LINK_CELL_SIZES, 1, 1, "crisp and cold from the shelf by the door", 0, "the widest of a centred column");
  await fits(LINK_CELLS, LINK_CELL_SIZES, 2, 1, "a few words before the docs now", 0, "a centred cell's box, its link drawn as its text");
});

test("a drag in a cell of one row let go in the cell's padding under its text, with no room for the bar above: the bar goes under that row, not under a row the cell doesn't have", async () => {
  const m = await page(MIDDLE_DOC, MIDDLE_SIZES, 300), table = keyAt(m, 1), state = m.view.cellField(table, 1, 1), row = m.view.data.get(table).row;
  wheel(m, -(cellOrigin(m, 1, 1, 1).y - 30));
  const o = cellOrigin(m, 1, 1, 1);
  assert.equal(o.y, 30, "the cell's text 30 px under the pane's top");
  fire(must(m.tree(), `md-field-${table}-1-1`), "on_mouse_down:left", cellPress(m, 1, 1, 1, { x: 0, y: row / 2 }), m.cx);
  state.select(0, 5);
  state.handlers.focus({}, m.cx);
  up(m, { x: o.x + 5 * DRAWN_CELL, y: o.y + row + GRID.padY / 2 });
  await flush();
  await fire_timers(m.cx, { ms: 30 });
  assert.deepEqual([m.view.cell, selectedText(m)], [{ r: 1, c: 1 }, "crisp"]);
  assert.equal(barOf(m).style.top, o.y + row + BAR.gap, "under the cell's one row");
});

// The blocks of MOVE_DOC: a paragraph (0), a table of four rows whose third row's second cell wraps to two rows in its
// 360 px column (1), a paragraph (2).
const LONG_CELL = "soft and sweet when ripe, best eaten within a day or two of buying it at the market";
const MOVE_DOC = ["Above the fruit table here", "", "| Fruit | Note |", "|---|---|", "| apple | crisp |", `| pear | ${LONG_CELL} |`, "| plum | ripe |", "", "Below the fruit table here", ""].join("\n");
const MOVE_SIZES = { 0: 24, 1: 14 + gridH(5), 2: 38 };
const caretAt = m => [m.view.activeKey, m.view.cell, m.view.field.selection];
const at = n => ({ start: n, end: n });
// The x of column `n` of the edited field's one row, from the page column's left edge, and the column at x in block i.
const xOf = (m, n) => {
  const box = m.view.editedBox(m.view.data.get(m.view.activeKey));
  return box.x + n * box.advance;
};
const columnAtX = (m, i, x) => {
  const d = m.view.data.get(keyAt(m, i));
  return Math.round((x - m.view.chromeOf(d, true).x) / m.view.calOf(d.style).advance);
};
// The column at x in cell (r, c) of table block i.
const cellColumnAt = (m, i, r, c, x) => {
  const box = m.view.cellBox(m.view.data.get(keyAt(m, i)), r, c);
  return Math.round((x - box.x) / box.advance);
};

test("Up and Down in a cell of one row go to the cell above or below at the same x, and out of the table from the header and the last row; a held Down glides from the paragraph above down a column and out below; no history", async () => {
  const m = await page(MOVE_DOC, MOVE_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 1, 0, 3);
  assert.equal(must(m.tree(), `md-field-${table}-1-0`).style.key_context, `${TEXT} rows=one`);
  act(m, "mdb-down");
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 0 }, at(3)], "pea|r");
  act(m, "mdb-down");
  assert.deepEqual(caretAt(m), [table, { r: 3, c: 0 }, at(3)], "plu|m");
  for (const r of [2, 1, 0]) {
    act(m, "mdb-up");
    assert.deepEqual(caretAt(m), [table, { r, c: 0 }, at(3)], `row ${r}`);
  }
  const x = xOf(m, 3);
  act(m, "mdb-up");
  const above = columnAtX(m, 0, x);
  assert.ok(above > 0);
  assert.deepEqual(caretAt(m), [keyAt(m, 0), null, at(above)], "from the header to the paragraph above, at that x");
  const glide = cellColumnAt(m, 1, 0, 0, xOf(m, above));
  for (const r of [0, 1, 2, 3]) {
    act(m, "mdb-down");
    assert.deepEqual(caretAt(m), [table, { r, c: 0 }, at(glide)], `held: row ${r}`);
  }
  const below = columnAtX(m, 2, xOf(m, glide));
  act(m, "mdb-down");
  assert.deepEqual(caretAt(m), [keyAt(m, 2), null, at(below)], "from the last row to the paragraph below, at that x");
  assert.deepEqual([m.view.text, m.view.history.canUndo], [MOVE_DOC, false], "moves write nothing and make no entry");
});

test("a cell is one row or several by the text its field draws: Down into a cell showing a long link's short text lands at the caret's x inside that text", async () => {
  const doc = "| Fruit | Size |\n|---|---|\n| apple | 12 |\n| [pear](https://example.com/a/rather/long/address/for/a/pear) | 7 |\n";
  const m = await page(doc, { 0: 14 + gridH(3) }), table = keyAt(m, 0);
  await pressCell(m, table, 1, 0, 2);
  act(m, "mdb-down");
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 0 }, at(3)], "[pe|ar: after the link's second letter");
});

test("Down into a cell of several rows lands at its start, Up at its end; there the field moves between its rows, and the key-up that finds the caret unmoved crosses to the next cell at the caret's x", async () => {
  const m = await page(MOVE_DOC, MOVE_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 1, 1, 2);
  act(m, "mdb-down");
  assert.deepEqual([...caretAt(m), m.view.rows], [table, { r: 2, c: 1 }, at(0), "many"], "the start of the cell's text");
  assert.equal(must(m.tree(), `md-field-${table}-2-1`).style.key_context, `${TEXT} rows=many`);
  act(m, "mdb-down");
  cellKeyUp(m, table, 2, 1, "down");
  await flush();
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 1 }, at(0)], "a held key's repeats are the field's own; the key-up of the press that crossed in crosses nothing");
  const box = m.view.editedBox(m.view.data.get(table)), second = m.view.wrapOf(LONG_CELL, box.w, box.advance).rows[1];
  m.view.field.select(second + 2);
  cellKeyUp(m, table, 2, 1, "down");
  await flush();
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 1 }, at(second + 2)], "the caret moved to the second row: no edge");
  const x = xOf(m, 2);
  cellKeyUp(m, table, 2, 1, "down");
  await flush();
  assert.deepEqual(caretAt(m), [table, { r: 3, c: 1 }, at(cellColumnAt(m, 1, 3, 1, x))], "unmoved on the last row: the cell below, at the caret's x");
  act(m, "mdb-up");
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 1 }, at(LONG_CELL.length)], "Up into it: the end of its text");
  m.view.field.select(1);
  cellKeyUp(m, table, 2, 1, "up");
  await flush();
  cellKeyUp(m, table, 2, 1, "up");
  await flush();
  assert.deepEqual(caretAt(m), [table, { r: 1, c: 1 }, at(1)], "unmoved on its first row: the cell above");
});

test("Left at a cell's start goes to the end of the cell before it in reading order, Right at its end to the start of the next; from the first cell to the end of the block above, from the last to the start of the block below; past a table that ends the file a new paragraph opens", async () => {
  const m = await page(MOVE_DOC, MOVE_SIZES), table = keyAt(m, 1);
  const texts = ["Fruit", "Note", "apple", "crisp", "pear", LONG_CELL, "plum", "ripe"];
  await pressCell(m, table, 0, 0, 0);
  act(m, "mdb-left-start");
  assert.deepEqual(caretAt(m), [keyAt(m, 0), null, at(26)], "the end of the paragraph above");
  act(m, "mdb-right-end");
  assert.deepEqual(caretAt(m), [table, { r: 0, c: 0 }, at(0)], "back: the first cell's start");
  for (let k = 1; k < texts.length; k++) {
    m.view.field.select(texts[k - 1].length);
    act(m, "mdb-right-end");
    assert.deepEqual(caretAt(m), [table, { r: k >> 1, c: k & 1 }, at(0)], `Right to ${texts[k]}`);
  }
  m.view.field.select(4);
  act(m, "mdb-right-end");
  assert.deepEqual(caretAt(m), [keyAt(m, 2), null, at(0)], "the start of the paragraph below");
  act(m, "mdb-left-start");
  assert.deepEqual(caretAt(m), [table, { r: 3, c: 1 }, at(4)], "back: the end of the last cell");
  for (let k = texts.length - 2; k >= 0; k--) {
    m.view.field.select(0);
    act(m, "mdb-left-start");
    assert.deepEqual(caretAt(m), [table, { r: k >> 1, c: k & 1 }, at(texts[k].length)], `Left to ${texts[k]}`);
  }
  assert.deepEqual([m.view.text, m.view.history.canUndo], [MOVE_DOC, false]);
  reset();
  const last = await page("Intro\n\n| a | b |\n|---|---|\n| c | d |\n", { 0: 24, 1: 14 + gridH(2) }), lt = keyAt(last, 1);
  await pressCell(last, lt, 1, 1, 1);
  act(last, "mdb-right-end");
  assert.ok(last.view.pending && last.view.activeKey === last.view.pending.key, "Right at the end of the file's last cell: a new paragraph");
  await pressCell(last, lt, 1, 0, 1);
  act(last, "mdb-down");
  assert.ok(last.view.pending && last.view.activeKey === last.view.pending.key, "Down on its last row: a new paragraph");
});

test("into a table from outside: Down from the paragraph above to the header's cell under the caret's x and Up from below to the last row's, at that x in one row, at the start or the end of several; Right at the end above and Left at the start below to the first and the last cell; Backspace at the start below to the end of the last cell", async () => {
  const m = await page(MOVE_DOC, MOVE_SIZES), table = keyAt(m, 1), d = () => m.view.data.get(table);
  await openBlock(m, 0, 12);
  const x = xOf(m, 12);
  assert.ok(x > m.view.cellBox(d(), 0, 1).x, "the caret's x is in the second column");
  act(m, "mdb-down");
  assert.deepEqual(caretAt(m), [table, { r: 0, c: 1 }, at(cellColumnAt(m, 1, 0, 1, x))], "the header's second cell, at that x");
  escape(m);
  await openBlock(m, 2, 12);
  const below = xOf(m, 12);
  act(m, "mdb-up");
  assert.deepEqual(caretAt(m), [table, { r: 3, c: 1 }, at(cellColumnAt(m, 1, 3, 1, below))], "the last row's second cell, at that x");
  escape(m);
  await openBlock(m, 2, 2);
  act(m, "mdb-up");
  assert.deepEqual(caretAt(m)[1], { r: 3, c: 0 }, "under a caret in the first column, the first cell");
  escape(m);
  await openBlock(m, 0, 26);
  act(m, "mdb-right-end");
  assert.deepEqual(caretAt(m), [table, { r: 0, c: 0 }, at(0)], "Right at the end above: the first cell's start");
  escape(m);
  await openBlock(m, 2, 0);
  act(m, "mdb-left-start");
  assert.deepEqual(caretAt(m), [table, { r: 3, c: 1 }, at(4)], "Left at the start below: the last cell's end");
  escape(m);
  await openBlock(m, 2, 0);
  act(m, "mdb-backspace-start");
  assert.deepEqual([...caretAt(m), m.view.text], [table, { r: 3, c: 1 }, at(4), MOVE_DOC], "Backspace at the start below: the last cell's end, nothing deleted");
  reset();
  const tall = MOVE_DOC.replace("| Fruit | Note |", `| Fruit | ${LONG_CELL} |`).replace("| plum | ripe |", `| plum | ripe, ${LONG_CELL} |`);
  const t = await page(tall, { 0: 24, 1: 14 + gridH(7), 2: 38 }), tt = keyAt(t, 1);
  await openBlock(t, 0, 12);
  act(t, "mdb-down");
  assert.deepEqual(caretAt(t), [tt, { r: 0, c: 1 }, at(0)], "Down into a cell of several rows: its start");
  escape(t);
  await openBlock(t, 2, 12);
  act(t, "mdb-up");
  assert.deepEqual(caretAt(t), [tt, { r: 3, c: 1 }, at(`ripe, ${LONG_CELL}`.length)], "Up into a cell of several rows: its end");
  reset();
  const listed = await page("- the item above\n\n  | Fruits | Size |\n  |---|---|\n  | apple | 12 |\n", { 0: 30, 1: 14 + gridH(2) }), lt = keyAt(listed, 1);
  await openBlock(listed, 0, 7);
  const ix = xOf(listed, 7), d1 = listed.view.data.get(lt);
  assert.ok(ix > GRID.line + d1.grid.widths[0] && ix - INDENT < GRID.line + d1.grid.widths[0], "the caret's x is right of the first column's edge less the indent");
  act(listed, "mdb-down");
  assert.deepEqual(caretAt(listed), [lt, { r: 0, c: 0 }, at(cellColumnAt(listed, 1, 0, 0, ix))], "a table in a list item: x counted from its indented grid");
});

// The blocks of GRID_3X2: Intro (0), a table of three rows and two columns, its pipes aligned (1), End (2).
const GRID_3X2 = "Intro\n\n| a | b |\n|---|---|\n| c | d |\n| e | f |\n\nEnd\n";
const GRID_3X2_SIZES = { 0: 24, 1: 14 + gridH(3), 2: 38 };

test("Tab selects each next cell's text from the first to the last; Tab in the last cell adds an empty row, the caret in its first cell, one entry whose undo puts the caret back; Shift+Tab goes back and in the first cell does nothing", async () => {
  const m = await page(GRID_3X2, GRID_3X2_SIZES), table = keyAt(m, 1);
  const where = () => [m.view.cell, m.view.field.value(), m.view.field.selection];
  await pressCell(m, table, 0, 0, 0);
  act(m, "mdb-shift-tab");
  assert.deepEqual(where(), [{ r: 0, c: 0 }, "a", at(0)], "Shift+Tab in the first cell: nothing");
  for (let k = 1; k < 6; k++) {
    act(m, "mdb-tab");
    assert.deepEqual(where(), [{ r: k >> 1, c: k & 1 }, "abcdef"[k], { start: 0, end: 1 }]);
  }
  act(m, "mdb-tab");
  const added = GRID_3X2.replace("| e | f |\n", "| e | f |\n|   |   |\n");
  assert.equal(m.view.text, added, "a row padded to the table's pipes");
  assert.deepEqual([...where(), m.view.field], [{ r: 3, c: 0 }, "", at(0), m.view.cellField(table, 3, 0)], "the caret in its first cell");
  assert.ok(m.view.cellField(table, 3, 1), "the new row's cells have their fields");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...where()], [GRID_3X2, { r: 2, c: 1 }, "f", at(1)], "one entry: the row goes, the caret back where it was");
  act(m, "mdb-redo");
  assert.deepEqual([m.view.text, ...where()], [added, { r: 3, c: 0 }, "", at(0)]);
  for (let k = 5; k >= 0; k--) {
    act(m, "mdb-shift-tab");
    assert.deepEqual(where(), [{ r: k >> 1, c: k & 1 }, "abcdef"[k], { start: 0, end: 1 }], "Shift+Tab back");
  }
  reset();
  const s = await page(SHORT_ROW_DOC, SHORT_ROW_SIZES), st = keyAt(s, 1);
  await lastCellOfShortRow(s, st);
  act(s, "mdb-tab");
  assert.equal(s.view.text, SHORT_ROW_DOC.replace("| pear |\n", "| pear |\n|  |  |  |\n"), "a table not aligned: a compact row, a cell for each of the header's");
  assert.deepEqual([s.view.cell, s.view.field.value()], [{ r: 2, c: 0 }, ""]);
  act(s, "mdb-undo");
  assert.deepEqual([s.view.text, s.view.cell, s.view.field.value(), s.view.field.selection], [SHORT_ROW_DOC, { r: 1, c: 2 }, "", at(0)], "back in the cell its row lacks");
});

test("Enter in a cell puts the caret at the end of the cell below's text; on the last row it adds an empty row with the caret in that column, one entry; Shift+Enter does nothing", async () => {
  const m = await page(GRID_3X2, GRID_3X2_SIZES), table = keyAt(m, 1);
  const where = () => [m.view.cell, m.view.field.value(), m.view.field.selection];
  await pressCell(m, table, 0, 1, 0);
  act(m, "mdb-enter");
  assert.deepEqual(where(), [{ r: 1, c: 1 }, "d", at(1)]);
  act(m, "mdb-enter");
  assert.deepEqual(where(), [{ r: 2, c: 1 }, "f", at(1)]);
  act(m, "mdb-shift-enter");
  assert.deepEqual([m.view.text, ...where()], [GRID_3X2, { r: 2, c: 1 }, "f", at(1)], "Shift+Enter: nothing");
  assert.equal(m.view.history.canUndo, false, "moving down made no entry");
  act(m, "mdb-enter");
  const added = GRID_3X2.replace("| e | f |\n", "| e | f |\n|   |   |\n");
  assert.deepEqual([m.view.text, ...where()], [added, { r: 3, c: 1 }, "", at(0)], "the last row: a new row, the caret in its cell of that column");
  m.view.field.type("g", m.cx);
  assert.equal(m.view.text, added.replace("|   |   |", "|   | g |"), "typed into the new cell");
  act(m, "mdb-undo");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...where()], [GRID_3X2, { r: 2, c: 1 }, "f", at(1)], "the row: one entry");
});

test("Cmd+Enter in a cell opens a new paragraph after the table, after its comments paragraph; Cmd+Z goes back to the cell and its caret, and takes back what was typed in the cell", async () => {
  const m = await page(CELL_DOC, CELL_SIZES), table = keyOfKind(m, "table"), field = await pressCell(m, table, 1, 0, 5);
  field.type("s", m.cx);
  act(m, "mdb-cmd-enter");
  const typed = CELL_DOC.replace("| apple |", "| apples |");
  assert.ok(m.view.pending && m.view.activeKey === m.view.pending.key, "a paragraph not written yet");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...caretAt(m)], [typed, table, { r: 1, c: 0 }, at(6)], "back in the cell, its caret where it was");
  act(m, "mdb-cmd-enter");
  m.view.field.type("x", m.cx);
  assert.equal(m.view.text, typed.replace("{>>on the table<<}\n", "{>>on the table<<}\n\nx\n"), "written after the table's comments");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, ...caretAt(m)], [typed, table, { r: 1, c: 0 }, at(6)]);
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.cell, m.view.field.value()], [CELL_DOC, { r: 1, c: 0 }, "apple"]);
});

test("in an empty cell Backspace and forward Delete change nothing: the table is never taken for an emptied block", async () => {
  const doc = "Intro\n\n| a | b |\n|---|---|\n| c |  |\n\nEnd\n";
  const m = await page(doc, { 0: 24, 1: 14 + gridH(2), 2: 38 }), table = keyAt(m, 1);
  await pressCell(m, table, 1, 1, 0);
  assert.equal(m.view.field.value(), "");
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, ...caretAt(m)], [doc, table, { r: 1, c: 1 }, at(0)], "Backspace");
  forwardDeleteAtEnd(m);
  assert.deepEqual([m.view.text, ...caretAt(m)], [doc, table, { r: 1, c: 1 }, at(0)], "Delete");
});

test("in a cell Backspace at its start and forward Delete at its end change nothing, so cells never join; Page Down from a paragraph above a long table lands in the cell at that place", async () => {
  const m = await page(GRID_3X2, GRID_3X2_SIZES), table = keyAt(m, 1);
  await pressCell(m, table, 1, 1, 0);
  act(m, "mdb-backspace-start");
  assert.deepEqual([m.view.text, ...caretAt(m)], [GRID_3X2, table, { r: 1, c: 1 }, at(0)], "Backspace at its start");
  m.view.field.select(1);
  forwardDeleteAtEnd(m);
  assert.deepEqual([m.view.text, ...caretAt(m)], [GRID_3X2, table, { r: 1, c: 1 }, at(1)], "Delete at its end");
  reset();
  const rows = Array.from({ length: 30 }, (_, i) => `| r${i} | s${i} |`).join("\n");
  const p = await page(`Above\n\n| a | b |\n|---|---|\n${rows}\n\nEnd\n`, { 0: 24, 1: 14 + gridH(31), 2: 38 }), pt = keyAt(p, 1);
  await openBlock(p, 0, 0);
  act(p, "mdb-pagedown");
  const r = p.view.cell?.r;
  assert.deepEqual([p.view.activeKey, p.view.cell?.c, p.view.field.selection], [pt, 0, at(0)], "a cell of the first column, its start");
  assert.ok(r > 5 && r < 30, `row ${r}`);
  assert.equal(p.view.field.value(), `r${r - 1}`);
  assert.ok(p.view.offset > 0, "the page moved");
});

// A sized table wider than its room (716 px of text column and 60 px either side of it in a 900 px pane): 60, 40 and
// 50 dashes.
const WIDE_DOC = `Intro\n\n| a | b | c |\n|${"-".repeat(60)}|${"-".repeat(40)}|${"-".repeat(50)}|\n| one | two | three |\n\nEnd\n`;
const WIDE_SIZES = { 0: 24, 1: 14 + gridH(2), 2: 38 };
const panNow = (m, key) => m.view.panOf(m.view.data.get(key));
// The screen point on the line right of column c of grid table block i, `dx` px right of it, level with row 1.
const lineOn = (m, i, c, dx = 0) => {
  const d = m.view.data.get(keyAt(m, i));
  return { x: leftOf(m) + d.gridLeft + lineX(d.grid.widths, c) - m.view.panOf(d) + dx, y: gridY(m, i, 1) + 8 };
};

test("a table whose dashes add up to more than its room is drawn that wide, clipped to its room; Shift+wheel and a sideways gesture over it pan it, a shade at each edge with more that way; up and down scroll the page", async () => {
  const m = await page(WIDE_DOC, WIDE_SIZES, 100), table = keyAt(m, 1), d = m.view.data.get(table), adv = m.view.calOf("cell").advance;
  const room = m.view.gridRoom(d);
  assert.deepEqual(d.grid.widths, [60, 40, 50].map(n => dashWidth(n, adv)));
  assert.ok(d.grid.w > room, `${d.grid.w} px in ${room}`);
  const box = must(m.tree(), `md-table-box-${table}`), clip = must(m.tree(), `md-table-clip-${table}`);
  assert.deepEqual([box.style.w, clip.style.overflow_hidden, gridOfKey(m, table).style.ml], [room, true, undefined], "its first column showing");
  const shades = () => ["left", "right"].map(side => Boolean(find(m.tree(), `md-table-shade-${side}-${table}`)));
  assert.deepEqual(shades(), [false, true], "more to the right");
  const on = { x: leftOf(m) + 100, y: topOf(m, 1) + d.space + 10 };
  scroll(m, on, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.equal(panNow(m, table), 40, "Shift+wheel");
  assert.equal(gridOfKey(m, table).style.ml, -40);
  assert.deepEqual(shades(), [true, true]);
  scroll(m, on, -60, -2, { touch_phase: "started" });
  assert.equal(panNow(m, table), 100, "a sideways gesture");
  scroll(m, on, 0, -30, { touch_phase: "started" });
  assert.deepEqual([panNow(m, table), m.view.offset], [100, 30], "up and down scroll the page");
  scroll(m, { ...on, y: on.y - 30 }, -5000, 0, { touch_phase: "started" });
  assert.equal(panNow(m, table), d.grid.w - room, "as far as its right edge");
  assert.deepEqual(shades(), [true, false]);
  scroll(m, { x: leftOf(m) + 100, y: 2 }, -40, 0, { touch_phase: "started" });
  assert.equal(panNow(m, table), d.grid.w - room, "a gesture off the table leaves it");
  reset();
  const r = await mountReadOnly({ disk: WIDE_DOC });
  viewportOf(r);
  await heights(r, WIDE_SIZES);
  const rd = r.view.data.get(keyAt(r, 1));
  assert.deepEqual(rd.grid.widths, d.grid.widths, "a file that can't be edited: its dashes too");
  scroll(r, { x: leftOf(r) + 100, y: topOf(r, 1) + rd.space + 10 }, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.equal(panNow(r, keyAt(r, 1)), 40, "and pans");
});

test("the caret in a cell off to the side of a wide table pans it into view, the whole cell when it fits; the cell's box, which the bar and every float over it go by, follows the pan", async () => {
  const m = await page(WIDE_DOC, WIDE_SIZES), table = keyAt(m, 1), d = m.view.data.get(table), room = m.view.gridRoom(d);
  await pressCell(m, table, 1, 0, 3);
  assert.equal(panNow(m, table), 0);
  act(m, "mdb-tab");
  act(m, "mdb-tab");
  assert.deepEqual(m.view.cell, { r: 1, c: 2 });
  assert.equal(panNow(m, table), d.grid.w - room, "the third column's right edge at its room's");
  const x = () => m.view.fieldInPane(1).x;
  assert.equal(x(), leftOf(m) + d.gridLeft + lineX(d.grid.widths, 1) + GRID.line + GRID.padX - panNow(m, table), "the cell's box where it is drawn");
  const was = x();
  scroll(m, { x: leftOf(m) + 100, y: topOf(m, 1) + d.space + 10 }, 50, 0, { touch_phase: "started" });
  assert.equal(x(), was + 50, "a pan moves it");
  escape(m);
  await clickAt(m, { x: leftOf(m) + d.gridLeft + lineX(d.grid.widths, 1) + GRID.line + 7 - panNow(m, table), y: gridY(m, 1, 1) + 8 });
  assert.deepEqual([m.view.cell, m.view.field.selection], [{ r: 1, c: 2 }, at(0)], "a press on a panned cell's padding opens that cell");
  act(m, "mdb-shift-tab");
  act(m, "mdb-shift-tab");
  assert.deepEqual([m.view.cell, panNow(m, table)], [{ r: 1, c: 0 }, 0], "back to the first column");
});

test("in a file that can be edited, the pointer within 4 px of a line between two columns, or of the grid's right edge, draws that line top to bottom in the theme's yellow, under a resize cursor; nowhere else, and never in a file that can't be edited", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), yellow = textColor(theme(), "yellow");
  const lineEl = () => find(m.tree(), `md-resize-${table}`);
  assert.equal(lineEl(), null);
  hover(m, lineOn(m, 1, 0));
  const el = lineEl(), g = m.view.data.get(table).grid;
  assert.ok(el, "on the line");
  assert.deepEqual([el.style.cursor_col_resize, el.style.absolute, el.style.top, el.style.bottom, el.style.left, el.style.w], [true, true, 0, 0, lineX(g.widths, 0) - 4, 9], "the strip the pointer can grab");
  const drawn = el.kids[0];
  assert.deepEqual([drawn.style.bg, drawn.style.top, drawn.style.bottom], [yellow, 0, 0], "the theme's yellow, top to bottom");
  hover(m, lineOn(m, 1, 0, -4));
  assert.ok(lineEl(), "4 px left of it");
  hover(m, lineOn(m, 1, 0, -5));
  assert.equal(lineEl(), null, "5 px left of it");
  hover(m, lineOn(m, 1, 1, 3));
  assert.equal(lineEl()?.style.left, lineX(g.widths, 1) - 4, "the grid's right edge, from outside the grid");
  hover(m, lineOn(m, 1, 0, -30));
  assert.equal(lineEl(), null, "inside a cell");
  reset();
  const r = await mountReadOnly({ disk: CELLS_DOC });
  viewportOf(r);
  await heights(r, CELLS_SIZES);
  hover(r, lineOn(r, 1, 0));
  assert.equal(find(r.tree(), `md-resize-${keyAt(r, 1)}`), null, "a file that can't be edited");
});

test("dragging a column's line moves it: the column left of it wider or narrower, never under its minimum, the columns right of it as wide as they were; while dragging only the grid is drawn again, nothing parsed or written; letting go writes the delimiter row alone, every column of a table that had none set, one entry of the history", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), adv = m.view.calOf("cell").advance;
  const g0 = m.view.data.get(table).grid, doc = m.view.doc, kept = m.view.grids.get(table).grid, from = lineOn(m, 1, 0);
  const widths = () => m.view.data.get(table).grid.widths;
  down(m, from);
  hover(m, { x: from.x + 30, y: from.y });
  hover(m, { x: from.x + 60, y: from.y + 5 });
  const wider = [dashWidth(dashesFor(g0.widths[0] + 60, adv), adv), dashWidth(dashesAtLeast(g0.widths[1], adv), adv)];
  assert.deepEqual(widths(), wider, "60 px wider, at whole dashes; the next column as it was, at its dashes");
  assert.equal(must(m.tree(), `md-cell-${table}-1-0`).style.w, wider[0] + GRID.line, "drawn so");
  assert.deepEqual([m.view.text, m.view.doc, m.view.grids.get(table).grid], [CELLS_DOC, doc, kept], "nothing written, parsed or worked out again");
  assert.ok(find(m.tree(), `md-resize-${table}`), "the line stays yellow while dragged");
  assert.equal(must(m.tree(), "md-resizing").style.cursor_col_resize, true, "the resize cursor wherever the pointer goes");
  hover(m, { x: from.x - 300, y: from.y });
  assert.ok(widths()[0] >= GRID.minW && widths()[0] < GRID.minW + adv, `${widths()[0]} px: not under its minimum`);
  hover(m, { x: from.x + 60, y: from.y });
  up(m, { x: from.x + 60, y: from.y }, { click_count: 0 });
  await flush();
  const dashes = [dashesFor(g0.widths[0] + 60, adv), dashesAtLeast(g0.widths[1], adv)];
  assert.equal(m.view.text, CELLS_DOC.replace("|---|---|", `|${"-".repeat(dashes[0])}|${"-".repeat(dashes[1])}|`), "the delimiter row, every column");
  assert.deepEqual([widths(), find(m.tree(), "md-resizing")], [wider, null], "the widths it was let go at");
  assert.equal(m.view.history.entries.length, 1);
  await m.key("cmd-z");
  assert.deepEqual([m.view.text, widths(), m.view.activeKey], [CELLS_DOC, g0.widths, null], "one undo: the widths as they were, nothing opened");
});

test("Escape while dragging a column's line puts the widths back and writes nothing; a cell being edited stays edited", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), g0 = m.view.data.get(table).grid, from = lineOn(m, 1, 0);
  const widths = () => m.view.data.get(table).grid.widths;
  down(m, from);
  hover(m, { x: from.x + 60, y: from.y });
  assert.notDeepEqual(widths(), g0.widths);
  await m.key("escape");
  assert.deepEqual([widths(), find(m.tree(), "md-resizing")], [g0.widths, null], "put back");
  hover(m, { x: from.x + 90, y: from.y });
  up(m, { x: from.x + 90, y: from.y }, { click_count: 0 });
  await flush();
  assert.deepEqual([m.view.text, widths()], [CELLS_DOC, g0.widths], "the drag ended there");
  await pressCell(m, table, 1, 1, 1);
  down(m, from);
  hover(m, { x: from.x + 60, y: from.y });
  act(m, "mdb-escape");
  up(m, { x: from.x + 60, y: from.y }, { click_count: 0 });
  await flush();
  assert.deepEqual([m.view.text, widths(), m.view.cell, m.view.field.selection], [CELLS_DOC, g0.widths, { r: 1, c: 1 }, at(1)], "the cell still edited");
});

test("a double-click on a column's line sets the column left of it to the width its text needs, written as dashes; the columns right of it keep theirs", async () => {
  const doc = `Intro\n\n| Name | Size | Note |\n|${"-".repeat(40)}|-----|:${"-".repeat(20)}:|\n| apple **pie** | 12 | x |\n\nEnd\n`;
  const m = await page(doc, { 0: 24, 1: 14 + gridH(2), 2: 38 }), table = keyAt(m, 1), adv = m.view.calOf("cell").advance;
  const g0 = m.view.data.get(table).grid;
  await doubleClickAt(m, lineOn(m, 1, 0));
  const fit = dashesAtLeast(Math.ceil(9 * adv) + 2 * GRID.padX, adv);
  assert.equal(m.view.text, doc.replace(`|${"-".repeat(40)}|`, `|${"-".repeat(fit)}|`), "apple pie: nine characters");
  assert.deepEqual(m.view.data.get(table).grid.widths.slice(1), g0.widths.slice(1), "the others as they were");
  assert.equal(m.view.history.entries.length, 1, "one entry");
});

test("a double-click fits a column to text wider than the automatic cap; a sideways pan lets the hovered line go; the Markdown view ends a drag", async () => {
  const long = "word ".repeat(16).trim(), doc = `Intro\n\n| Name | Size |\n|${"-".repeat(10)}|${"-".repeat(100)}|\n| ${long} | 12 |\n\nEnd\n`;
  const m = await page(doc, { 0: 24, 1: 14 + gridH(2), 2: 38 }), table = keyAt(m, 1), adv = m.view.calOf("cell").advance;
  assert.ok(m.view.data.get(table).grid.widths[0] < GRID.maxW);
  await doubleClickAt(m, lineOn(m, 1, 0));
  const fit = m.view.data.get(table).grid.widths[0];
  assert.ok(fit >= Math.ceil(long.length * adv) + 2 * GRID.padX && fit > GRID.maxW, `${fit} px: the text's width, past ${GRID.maxW}`);
  hover(m, lineOn(m, 1, 0));
  assert.ok(find(m.tree(), `md-resize-${table}`), "on the line");
  m.view.setPan(table, 80, m.cx);
  assert.equal(find(m.tree(), `md-resize-${table}`), null, "a pan moves the line away from the pointer");
  m.view.setPan(table, 0, m.cx);
  const from = lineOn(m, 1, 0);
  down(m, from);
  hover(m, { x: from.x - 40, y: from.y });
  await m.click("md-markdown");
  await m.click("md-markdown");
  assert.deepEqual([m.view.resize, find(m.tree(), "md-resizing")], [null, null], "the drag ended with the Markdown view");
});

test("a cell being edited takes the new widths when a resize ends, its field still the edited one and as wide as its column; undo puts them back with the caret in that cell", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), adv = m.view.calOf("cell").advance, g0 = m.view.data.get(table).grid;
  const field = await pressCell(m, table, 1, 0, 3), from = lineOn(m, 1, 0);
  drag(m, from, { x: from.x + 60, y: from.y });
  await flush();
  const w = dashWidth(dashesFor(g0.widths[0] + 60, adv), adv), d = m.view.data.get(table);
  assert.deepEqual([m.view.activeKey, m.view.cell, m.view.field, d.grid.widths[0]], [table, { r: 1, c: 0 }, field, w], "still the edited cell");
  assert.equal(m.view.editedBox(d).w, w - 2 * GRID.padX, "its field as wide as its new column");
  act(m, "mdb-undo");
  assert.deepEqual([m.view.text, m.view.data.get(table).grid.widths, ...caretAt(m)], [CELLS_DOC, g0.widths, table, { r: 1, c: 0 }, at(3)]);
});

test("dragging the grid's right edge past its room makes the table wider than the room, panned so that the line stays in view", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), from = lineOn(m, 1, 1);
  drag(m, from, { x: from.x + 900, y: from.y });
  await flush();
  const d = m.view.data.get(table), pan = m.view.panOf(d), room = m.view.gridRoom(d);
  assert.ok(d.grid.w > room, `${d.grid.w} px in ${room}`);
  assert.ok(pan > 0 && lineX(d.grid.widths, 1) - pan < room, `the right edge at ${lineX(d.grid.widths, 1) - pan}`);
});

// Herdr hands a mouse event to the elements under the pointer, `ids` front to back, until one stops it: the id of the
// one that stopped it, else null.
function bubble(m, ids, name, p, more = {}) {
  const t = m.tree();
  for (const id of ids) {
    const el = find(t, id), stopped = m.cx.stopped;
    if (!el?.handlers[name]) continue;
    fire(el, name, name === "on_mouse_move" ? { position: p, local_position: p, modifiers: NO_MODS } : press(p, more), m.cx);
    if (m.cx.stopped > stopped) return id;
  }
  return null;
}

test("a column's line let go over a comment's card, past the page column, ends the drag there and writes the widths: while a line is held, the resize cursor's cover over every card and float hears the pointer's moves and its release first", async () => {
  const doc = "A {==b==}{>>first<<} c.\n\n| Name | Size |\n|---|---|\n| apple | 12 |\n\nEnd\n";
  const m = await widePage(doc, { 0: 24, 1: 14 + gridH(2), 2: 38 }), table = keyAt(m, 1), card = cardId(m, 0), adv = m.view.calOf("cell").advance;
  const g0 = m.view.data.get(table).grid, from = lineOn(m, 1, 1), over = { x: WIDE.cardLeft + 20, y: from.y }, under = ["md-resizing", card, "md-viewport"];
  assert.ok(must(m.tree(), card).handlers["on_mouse_up:left"], "the card keeps a release to itself");
  down(m, from);
  assert.equal(must(m.tree(), "md-viewport").kids.at(-1).id, "md-resizing", "the cover is drawn over every card and float");
  const firstMove = bubble(m, under, "on_mouse_move", { x: from.x + 40, y: from.y });
  bubble(m, under, "on_mouse_move", over);
  const dragged = m.view.data.get(table).grid.widths, kept = dashesAtLeast(g0.widths[0], adv);
  const pulled = dashesFor(draggedWidth(g0.widths[1], over.x - from.x, m.view.tableSpan(), m.view.textWidth(), dashWidth(kept, adv) + 3 * GRID.line), adv);
  assert.equal(dragged[1], dashWidth(pulled, adv), "as wide as the pointer pulled it");
  assert.equal(bubble(m, under, "on_mouse_up:left", over, { click_count: 0 }), "md-resizing", "the cover hears the release first");
  await flush();
  assert.deepEqual([m.view.resize, find(m.tree(), "md-resizing")], [null, null], "the drag is over");
  const written = [kept, pulled];
  assert.equal(m.view.text, doc.replace("|---|---|", `|${"-".repeat(written[0])}|${"-".repeat(written[1])}|`), "its widths written");
  hover(m, { x: over.x + 60, y: over.y });
  assert.deepEqual(m.view.data.get(table).grid.widths, dragged, "the line no longer follows the pointer");
  assert.equal(firstMove, "md-resizing", "and the moves, which a float would keep to itself");
});

test("the widths a resize writes keep every other column at least as wide as it was, and a double-click gives a column at least the width its text needs, the header measured at its own wider advance", async () => {
  const doc = `Intro\n\n| Ingredient | Size | Note |\n|---|---|---|\n| x | 12 | y |\n\nEnd\n`, sizes = { 0: 24, 1: 14 + gridH(2), 2: 38 };
  const m = await page(doc, sizes), table = keyAt(m, 1);
  calibrate(m, { head: 272 / 40 });
  await flush();
  const cell = m.view.calOf("cell").advance, need = Math.ceil(10 * m.view.calOf("head").advance) + 2 * GRID.padX, g0 = m.view.data.get(table).grid;
  assert.equal(g0.widths[0], need, "Ingredient: ten letters of the header, at its advance");
  assert.ok(dashWidth(dashesFor(need, cell), cell) < need, "the nearest dashes would draw it narrower");
  const from = lineOn(m, 1, 1);
  drag(m, from, { x: from.x + 40, y: from.y });
  await flush();
  const widths = m.view.data.get(table).grid.widths;
  assert.ok(widths[0] >= g0.widths[0] && widths[2] >= g0.widths[2], `${widths} from ${g0.widths}: the others no narrower`);
  assert.ok(m.view.text.includes(`| Ingredient | Size | Note |\n|${"-".repeat(dashesAtLeast(need, cell))}|`), "the first column's dashes hold its header");
  reset();
  const narrow = doc.replace("|---|---|---|", "|-------|-------|-------|"), n = await page(narrow, sizes), key = keyAt(n, 1);
  calibrate(n, { head: 272 / 40 });
  await flush();
  assert.ok(n.view.data.get(key).grid.widths[0] < need, "set narrower than its header");
  await doubleClickAt(n, lineOn(n, 1, 0));
  assert.equal(n.view.text, narrow.replace("|-------|", `|${"-".repeat(dashesAtLeast(need, cell))}|`), "fitted");
  assert.ok(n.view.data.get(key).grid.widths[0] >= need, `${n.view.data.get(key).grid.widths[0]} px for ${need} px of header`);
});

test("while a line is dragged, a move that changes no column's dashes builds and draws nothing, the editor not drawn again even with a cell of the table edited; a pan of a wide table draws the editor again only while one of its cells is edited", async () => {
  const m = await page(CELLS_DOC, CELLS_SIZES), table = keyAt(m, 1), adv = m.view.calOf("cell").advance, w0 = m.view.data.get(table).grid.widths[0];
  assert.deepEqual([31, 32].map(dx => dashesFor(w0 + dx, adv)), [dashesFor(w0 + 30, adv), dashesFor(w0 + 30, adv)], "30 to 32 px: the same dashes");
  await pressCell(m, table, 1, 1, 1);
  const from = lineOn(m, 1, 0);
  down(m, from);
  hover(m, { x: from.x + 30, y: from.y });
  const grid = m.view.data.get(table).grid, notified = m.cx.notified, drawn = m.cx.notifiedEntities.length;
  hover(m, { x: from.x + 31, y: from.y });
  hover(m, { x: from.x + 32, y: from.y + 3 });
  assert.deepEqual([m.view.data.get(table).grid === grid, m.cx.notified - notified, m.cx.notifiedEntities.length - drawn], [true, 0, 0], "nothing new");
  hover(m, { x: from.x + 30 + 2 * adv, y: from.y });
  assert.ok(m.view.data.get(table).grid !== grid && m.cx.notified > notified, "two dashes more: the grid and the edited cell's floats");
  up(m, { x: from.x + 30 + 2 * adv, y: from.y }, { click_count: 0 });
  await flush();
  reset();
  const w = await page(WIDE_DOC, WIDE_SIZES), wide = keyAt(w, 1), on = { x: leftOf(w) + 100, y: topOf(w, 1) + w.view.data.get(wide).space + 10 };
  const before = w.cx.notified, blocks = w.cx.notifiedEntities.length;
  scroll(w, on, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.deepEqual([panNow(w, wide), w.cx.notified - before, w.cx.notifiedEntities.at(-1) === w.view.entities.get(wide), w.cx.notifiedEntities.length - blocks], [40, 0, true, 1], "nothing edited: the table alone");
  await pressCell(w, wide, 1, 1, 1);
  const editing = w.cx.notified, pan = panNow(w, wide);
  scroll(w, on, -30, 0, { touch_phase: "started" });
  assert.ok(panNow(w, wide) === pan + 30 && w.cx.notified > editing, "a cell of it edited: the floats over it follow");
});

// A sized table of 1007 px, wider than the text column (716 px) and within the room a 1400 px pane gives it (1336 px):
// 106, 30 and 7 dashes. Centred, its last column lies past the text column's right edge.
const OUT_TABLE = `| Name | Link | N |\n|${"-".repeat(106)}|${"-".repeat(30)}|${"-".repeat(7)}|\n| apple | [docs](https://e.com/d) and more | 1 |\n| pear | plain words | 2 |`;
const OUT_DOC = `Intro\n\n${OUT_TABLE}\n\nEnd\n`;
const OUT_SIZES = { 0: 24, 1: 14 + gridH(3), 2: 38 };
const OUT_PANE = 1400;
const outPage = (disk = OUT_DOC, sizes = OUT_SIZES) => page(disk, sizes, 600, OUT_PANE);
const shadesOf = (m, key) => ["left", "right"].map(side => Boolean(find(m.tree(), `md-table-shade-${side}-${key}`)));

test("a press on a cell past the text column opens that cell: in its field with the caret where pressed, nothing panned; on its padding at the start or the end of its text; Tab into a cell out there doesn't pan; a press past the grid's right edge is beside the page", async () => {
  const m = await outPage(), table = keyAt(m, 1), d = m.view.data.get(table);
  assert.ok(cellOrigin(m, 1, 1, 2).x - leftOf(m) > m.view.textWidth(), "the last column's text starts past the column");
  await pressCell(m, table, 2, 2, 1);
  assert.deepEqual([...caretAt(m), panNow(m, table)], [table, { r: 2, c: 2 }, at(1), 0]);
  assert.equal(m.view.fieldInPane(1).x, cellOrigin(m, 1, 2, 2).x, "the cell's box where it is drawn");
  const padding = GRID.padX - 4;
  await clickAt(m, { x: gridX(m, 1, 2) + padding, y: gridY(m, 1, 1) + 8 });
  assert.deepEqual([...caretAt(m), panNow(m, table)], [table, { r: 1, c: 2 }, at(0), 0], "its padding left of its text");
  await clickAt(m, { x: gridX(m, 1, 2) + d.grid.widths[2] - padding, y: gridY(m, 1, 2) + 8 });
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 2 }, at("2".length)], "right of it");
  await pressCell(m, table, 1, 0, 0);
  act(m, "mdb-tab");
  act(m, "mdb-tab");
  assert.deepEqual([m.view.cell, panNow(m, table)], [{ r: 1, c: 2 }, 0], "Tab to the last column: it shows");
  await clickAt(m, { x: leftOf(m) + d.gridLeft + d.grid.w + 8, y: gridY(m, 1, 1) + 8 });
  assert.equal(m.view.activeKey, null, "past the grid's right edge");
});

test("the line of a column out there shows under the pointer and drags: the table grows both ways as wide as its room before it pans", async () => {
  const m = await outPage(), table = keyAt(m, 1), d = m.view.data.get(table), room = m.view.gridRoom(d);
  hover(m, lineOn(m, 1, 2));
  assert.equal(find(m.tree(), `md-resize-${table}`)?.style.left, lineX(d.grid.widths, 2) - RESIZE.grab, "the grid's right edge, past the column");
  const from = lineOn(m, 1, 2);
  drag(m, from, { x: from.x + (room - d.grid.w) / 2 - RESIZE.grab, y: from.y });
  await flush();
  const wider = m.view.data.get(table);
  assert.ok(wider.grid.w > d.grid.w && wider.grid.w <= room, `${wider.grid.w} px from ${d.grid.w}, within ${room}`);
  assert.deepEqual([panNow(m, table), m.view.text !== OUT_DOC], [0, true], "written, not panned");
  const edge = lineOn(m, 1, 2);
  drag(m, edge, { x: edge.x + 200, y: edge.y });
  await flush();
  const widest = m.view.data.get(table), pan = panNow(m, table);
  assert.ok(widest.grid.w > room && pan > 0 && lineX(widest.grid.widths, 2) - pan < room, `${widest.grid.w} px panned ${pan}: past its room, the line in view`);
});

test("over a cell reaching past the text column, come to by Tab, a link's popover and the format bar show where the cell is drawn", async () => {
  const m = await outPage(), table = keyAt(m, 1), state = m.view.cellField(table, 1, 1), advance = m.view.calOf("cell").advance;
  const docsAt = state.value().indexOf("docs"), docs = state.tokens().find(t => t.range.start <= docsAt && docsAt < t.range.end);
  await pressCell(m, table, 1, 0, 0);
  act(m, "mdb-tab");
  await clickCellToken(m, 1, 1, 1, docs);
  const o = cellOrigin(m, 1, 1, 1), pop = popoverOf(m)?.style;
  assert.deepEqual([m.view.cell, panNow(m, table), Boolean(pop)], [{ r: 1, c: 1 }, 0, true]);
  assert.ok(Math.abs(pop.left - o.x) <= 1, `the popover at ${pop.left}, the link at ${o.x}`);
  escape(m);
  await pressCell(m, table, 2, 0, 0);
  act(m, "mdb-tab");
  m.view.field.select(6, 11);
  cellKeyUp(m, table, 2, 1, "right", { shift: true });
  await flush();
  const o2 = cellOrigin(m, 1, 2, 1), bar = barOf(m)?.style;
  assert.deepEqual([selectedText(m), panNow(m, table), bar?.top], ["words", 0, o2.y - BAR.gap - BAR_H]);
  assert.ok(Math.abs(bar.left - (o2.x + 6 * advance)) < 1e-6, `the bar at ${bar.left}, "words" at ${o2.x + 6 * advance}`);
});

test("the table's Comment button sits right of its grid's top right corner out there and opens a comment, the frame over the whole grid; in the margin layout the table stops MARGIN.gap short of the cards and the button goes inside its corner", async () => {
  const m = await outPage(), table = keyAt(m, 1), d = m.view.data.get(table);
  hover(m, overBlock(m, table));
  const button = must(m.tree(), `md-block-comment-${table}`);
  assert.deepEqual([button.style.left, button.style.top], [d.grid.w + BLOCK_BUTTON.gap, d.space + BLOCK_BUTTON.inset], "right of the grid's corner, past the column");
  await pressButton(m, table);
  assert.equal(m.view.blockAdd?.key, table, "it opens the new comment");
  assert.equal(must(m.tree(), `md-comment-frame-${table}`).style.w, d.grid.w, "the frame over the whole grid");
  reset();
  const c = await widePage(OUT_DOC.replace("Intro", "Intro {==here==}{>>a note<<}"), OUT_SIZES), key = keyAt(c, 1), dc = c.view.data.get(key), room = c.view.gridRoom(dc);
  assert.equal(leftOf(c) + dc.gridLeft + room, WIDE.cardLeft - MARGIN.gap, "MARGIN.gap short of the cards");
  assert.deepEqual([must(c.tree(), `md-table-box-${key}`).style.w, shadesOf(c, key)], [room, [false, true]], "the rest of it pans");
  hover(c, overBlock(c, key));
  const inside = must(c.tree(), `md-block-comment-${key}`).style;
  assert.deepEqual([inside.left, inside.top], [room - BLOCK_BUTTON.inset - BLOCK_BUTTON.size, dc.space + BLOCK_BUTTON.inset], "inside the corner: right of it would cover a card");
  await pressButton(c, key);
  assert.equal(c.view.blockAdd?.key, key);
});

test("a drag that starts on a cell out there and goes down beside the page selects blocks; Down from a cell out there comes into the column under the caret of a wide table below", async () => {
  const m = await outPage(), table = keyAt(m, 1), from = { x: gridX(m, 1, 2) + GRID.padX - 4, y: gridY(m, 1, 2) + 8 };
  assert.ok(from.x - leftOf(m) > m.view.textWidth(), "a cell past the text column");
  down(m, from);
  hover(m, { x: from.x, y: from.y + 6 });
  hover(m, { x: from.x, y: topOf(m, 2) + 20 });
  assert.deepEqual(m.view.sel, { from: table, to: keyAt(m, 2) }, "the table and the paragraph beside which the pointer is");
  up(m, { x: from.x, y: topOf(m, 2) + 20 }, { click_count: 0 });
  await flush();
  reset();
  const two = await outPage(`Intro\n\n${OUT_TABLE}\n\n${OUT_TABLE}\n\nEnd\n`, { 0: 24, 1: 14 + gridH(3), 2: 14 + gridH(3), 3: 38 }), [a, b] = [keyAt(two, 1), keyAt(two, 2)];
  await pressCell(two, a, 2, 0, 0);
  act(two, "mdb-tab");
  act(two, "mdb-tab");
  assert.deepEqual([two.view.cell, panNow(two, a)], [{ r: 2, c: 2 }, 0]);
  act(two, "mdb-down");
  assert.deepEqual([two.view.activeKey, two.view.cell, panNow(two, b)], [b, { r: 0, c: 2 }, 0], "the column under the caret");
});

test("in a pane with no room right of the text column a wide table keeps to the column and pans there", async () => {
  const m = await mount({ disk: OUT_DOC });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 700, height: 660 }, m.cx);
  viewportOf(m, 700, 600);
  await heights(m, OUT_SIZES);
  const table = keyAt(m, 1), d = m.view.data.get(table), room = m.view.textWidth();
  assert.deepEqual([room, m.view.gridRoom(d), must(m.tree(), `md-table-box-${table}`).style.w, shadesOf(m, table)], [636, 636, 636, [false, true]]);
  await pressCell(m, table, 1, 0, 0);
  act(m, "mdb-tab");
  assert.deepEqual([m.view.cell, panNow(m, table)], [{ r: 1, c: 1 }, lineX(d.grid.widths, 1) + GRID.line - room], "Tab pans to the cell");
  await clickAt(m, { x: leftOf(m) + room + 8, y: gridY(m, 1, 1) + 8 });
  assert.equal(m.view.activeKey, null, "a press right of the column is beside the page");
});

// A sized table of 1074 px in a 1400 px pane (text column 716 px, from 342): centred, it starts 179 px left of the text
// and its first column (20 dashes) lies wholly left of it. Without its last column it is 855 px.
const CENTRED_TABLE = `| Name | Notes | Size | N |\n|${"-".repeat(20)}|${"-".repeat(60)}|${"-".repeat(40)}|${"-".repeat(30)}|\n| [docs](https://e.com/d) and more | plain | 1 | x |\n| pear words | plain words and more | 2 | y |`;
const NARROWER_TABLE = `| Name | Notes | Size |\n|${"-".repeat(20)}|${"-".repeat(60)}|${"-".repeat(40)}|\n| pear | plain words | 2 |`;
const CENTRED_DOC = `Intro\n\n${CENTRED_TABLE}\n\nEnd\n`;
const centredPage = (disk = CENTRED_DOC, sizes = OUT_SIZES) => page(disk, sizes, 600, OUT_PANE);
const listed = table => `- item\n\n  ${table.split("\n").join("\n  ")}\n\nEnd\n`;
// A pane with no room beside the text column.
async function columnOnlyPage(disk, sizes) {
  const m = await mount({ disk });
  fire(must(m.tree(), "md-root"), "on_size_change", { width: 700, height: 660 }, m.cx);
  viewportOf(m, 700, 600);
  await heights(m, sizes);
  return m;
}

test("a table wider than the text column is centred on it, as far left of the text as right of it, its block with it; it pans only when wider than the pane less its padding, from padding to padding; one no wider than the text stays at the column's left edge", async () => {
  const m = await centredPage(), table = keyAt(m, 1), d = m.view.data.get(table), textW = m.view.textWidth();
  const left = -d.gridLeft, right = d.gridLeft + d.grid.w - textW, box = () => must(m.tree(), `md-table-box-${table}`);
  assert.ok(left > 0 && Math.abs(left - right) <= 1, `${left} px left of the text, ${right} px right of it`);
  assert.deepEqual([blockAt(m, 1).style.ml, blockAt(m, 1).style.min_w, box().style.w, shadesOf(m, table)], [d.gridLeft, d.grid.w, d.grid.w, [false, false]], "drawn whole, its block from its left edge");
  assert.equal(m.view.gridRoom(d), OUT_PANE - 2 * COLUMN.padX, "its room: the pane less its padding");
  const over = () => ({ x: leftOf(m) + 100, y: topOf(m, 1) + m.view.data.get(table).space + 10 });
  scroll(m, over(), 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  assert.equal(panNow(m, table), 0, "Shift+wheel: nothing to pan");
  viewportOf(m, 1000);
  const dn = m.view.data.get(table), room = 1000 - 2 * COLUMN.padX;
  assert.deepEqual([leftOf(m) + dn.gridLeft, m.view.gridRoom(dn), box().style.w, shadesOf(m, table)], [COLUMN.padX, room, room, [false, true]], "a narrower pane: padding to padding, the rest panned to");
  scroll(m, over(), -5000, 0, { touch_phase: "started" });
  assert.equal(panNow(m, table), dn.grid.w - room, "it pans as far as its right edge");
  viewportOf(m, OUT_PANE);
  assert.deepEqual([m.view.data.get(table).gridLeft, box().style.w, shadesOf(m, table)], [d.gridLeft, d.grid.w, [false, false]], "wide again");
  reset();
  const n = await centredPage(CELLS_DOC, CELLS_SIZES), small = keyAt(n, 1);
  assert.deepEqual([n.view.data.get(small).gridLeft, blockAt(n, 1).style.ml], [0, undefined], "no wider than the text: at the column's left edge");
});

test("with comments in the margin a wide table stops MARGIN.gap short of the cards and spreads left, as far as the pane's padding", async () => {
  const note = "Intro {==here==}{>>a note<<}", sizes = { 0: 24, 1: 14 + gridH(2), 2: 38 };
  const m = await widePage(`${note}\n\n${NARROWER_TABLE}\n\nEnd\n`, sizes), key = keyAt(m, 1), d = m.view.data.get(key);
  const from = leftOf(m) + d.gridLeft, to = from + m.view.gridShownW(d);
  assert.deepEqual([d.grid.w, to], [855, WIDE.cardLeft - MARGIN.gap], "short of the cards");
  assert.ok(leftOf(m) - from > to - (leftOf(m) + m.view.textWidth()), `${leftOf(m) - from} px left of the text, ${to - leftOf(m) - m.view.textWidth()} right of it`);
  reset();
  const w = await widePage(CENTRED_DOC.replace("Intro", note), OUT_SIZES), wide = keyAt(w, 1), dw = w.view.data.get(wide);
  assert.deepEqual([leftOf(w) + dw.gridLeft, leftOf(w) + dw.gridLeft + w.view.gridShownW(dw), shadesOf(w, wide)], [COLUMN.padX, WIDE.cardLeft - MARGIN.gap, [false, true]], "wider than that: padding to the cards, the rest panned to");
});

test("a press on a cell left of the text column opens it: in its field with the caret where pressed, on its padding at its text's start or end; a press left of the grid is beside the page", async () => {
  const m = await centredPage(), table = keyAt(m, 1), d = m.view.data.get(table);
  assert.ok(gridX(m, 1, 1) < leftOf(m), "the first column lies left of the text");
  await pressCell(m, table, 2, 0, 3);
  assert.deepEqual([...caretAt(m), panNow(m, table)], [table, { r: 2, c: 0 }, at(3), 0]);
  assert.equal(m.view.fieldInPane(1).x, cellOrigin(m, 1, 2, 0).x, "the cell's box where it is drawn");
  const padding = GRID.padX - 4;
  await clickAt(m, { x: gridX(m, 1, 0) + padding, y: gridY(m, 1, 1) + 8 });
  assert.deepEqual(caretAt(m), [table, { r: 1, c: 0 }, at(0)], "its padding left of its text");
  await clickAt(m, { x: gridX(m, 1, 0) + d.grid.widths[0] - padding, y: gridY(m, 1, 2) + 8 });
  assert.deepEqual(caretAt(m), [table, { r: 2, c: 0 }, at("pear words".length)], "right of it");
  await clickAt(m, { x: gridX(m, 1, 0) - 12, y: gridY(m, 1, 1) + 8 });
  assert.equal(m.view.activeKey, null, "left of the grid");
});

test("the line of a column left of the text shows under the pointer and drags it, the table centred still and the line under the pointer; the right edge of a table no wider than the text dragged past it spreads the table both ways", async () => {
  const m = await centredPage(), table = keyAt(m, 1), d = m.view.data.get(table), textW = m.view.textWidth(), advance = m.view.calOf("cell").advance;
  const from = lineOn(m, 1, 0), to = { x: from.x - 40, y: from.y };
  assert.ok(from.x < leftOf(m), "the first column's line, left of the text");
  hover(m, from);
  assert.equal(find(m.tree(), `md-resize-${table}`)?.style.left, lineX(d.grid.widths, 0) - RESIZE.grab);
  drag(m, from, to);
  await flush();
  const after = m.view.data.get(table);
  assert.ok(after.grid.widths[0] < d.grid.widths[0] && m.view.text !== CENTRED_DOC, `narrower: ${after.grid.widths[0]} px from ${d.grid.widths[0]}`);
  assert.equal(after.gridLeft, Math.floor((textW - after.grid.w) / 2), "centred");
  assert.ok(Math.abs(lineOn(m, 1, 0).x - to.x) <= advance, `the line at ${lineOn(m, 1, 0).x}, the pointer at ${to.x}`);
  reset();
  const n = await centredPage(CELLS_DOC, CELLS_SIZES), small = keyAt(n, 1), edge = lineOn(n, 1, 1), far = { x: edge.x + 800, y: edge.y };
  drag(n, edge, far, 1);
  await flush();
  const ds = n.view.data.get(small);
  assert.ok(ds.gridLeft < 0 && ds.gridLeft + ds.grid.w > textW, `spread both ways: ${ds.gridLeft} to ${ds.gridLeft + ds.grid.w}`);
  assert.ok(Math.abs(lineOn(n, 1, 1).x - far.x) <= advance, `the right edge at ${lineOn(n, 1, 1).x}, the pointer at ${far.x}`);
  viewportOf(n, 1000);
  assert.deepEqual([panNow(n, small), shadesOf(n, small)], [0, [false, true]], "nothing panned while it showed whole: a narrower pane shows its first column");
});

test("over a cell left of the text a link's popover and the format bar show where the cell is drawn", async () => {
  const m = await centredPage(), table = keyAt(m, 1), state = m.view.cellField(table, 1, 0), advance = m.view.calOf("cell").advance;
  const docsAt = state.value().indexOf("docs"), docs = state.tokens().find(t => t.range.start <= docsAt && docsAt < t.range.end);
  await clickCellToken(m, 1, 1, 0, docs);
  const o = cellOrigin(m, 1, 1, 0), pop = popoverOf(m)?.style;
  assert.deepEqual([m.view.cell, Boolean(pop)], [{ r: 1, c: 0 }, true]);
  assert.ok(o.x < leftOf(m) && Math.abs(pop.left - o.x) <= 1, `the popover at ${pop.left}, the link at ${o.x}`);
  escape(m);
  await pressCell(m, table, 2, 0, 0);
  m.view.field.select(5, 10);
  cellKeyUp(m, table, 2, 0, "right", { shift: true });
  await flush();
  const o2 = cellOrigin(m, 1, 2, 0), bar = barOf(m)?.style;
  assert.deepEqual([selectedText(m), bar?.top], ["words", o2.y - BAR.gap - BAR_H]);
  assert.ok(Math.abs(bar.left - (o2.x + 5 * advance)) < 1e-6, `the bar at ${bar.left}, "words" at ${o2.x + 5 * advance}`);
});

test("a centred table's Comment button shows with the pointer over a cell left of the text, sits right of its grid's top right corner and opens a comment, its box at the grid's left edge and the frame over the whole grid; a drag from a cell left of the text going down beside the page selects blocks", async () => {
  const m = await centredPage(), table = keyAt(m, 1), d = m.view.data.get(table);
  hover(m, { x: gridX(m, 1, 0) + 20, y: gridY(m, 1, 1) + 8 });
  const button = must(m.tree(), `md-block-comment-${table}`).style;
  assert.deepEqual([button.left, button.top], [d.grid.w + BLOCK_BUTTON.gap, d.space + BLOCK_BUTTON.inset], "from the block's left edge, the grid's");
  await pressButton(m, table);
  assert.deepEqual([m.view.blockAdd?.key, must(m.tree(), "md-note").style.left], [table, leftOf(m) + d.gridLeft], "it opens the new comment at the grid's left edge");
  const frame = must(m.tree(), `md-comment-frame-${table}`).style;
  assert.deepEqual([frame.left, frame.w], [0, d.grid.w], "the frame over the whole grid");
  reset();
  const s = await centredPage(), key = keyAt(s, 1), from = { x: gridX(s, 1, 0) + GRID.padX - 4, y: gridY(s, 1, 2) + 8 };
  down(s, from);
  hover(s, { x: from.x, y: from.y + 6 });
  hover(s, { x: from.x, y: topOf(s, 2) + 20 });
  assert.deepEqual(s.view.sel, { from: key, to: keyAt(s, 2) }, "the table and the paragraph beside which the pointer is");
  up(s, { x: from.x, y: topOf(s, 2) + 20 }, { click_count: 0 });
  await flush();
});

test("Down from a cell left of the text comes into the column under the caret of a table below, centred on its own width", async () => {
  const m = await centredPage(`Intro\n\n${CENTRED_TABLE}\n\n${NARROWER_TABLE}\n\nEnd\n`, { 0: 24, 1: 14 + gridH(3), 2: 14 + gridH(2), 3: 38 });
  const [a, b] = [keyAt(m, 1), keyAt(m, 2)], db = m.view.data.get(b), firstLine = leftOf(m) + db.gridLeft + lineX(db.grid.widths, 0);
  await pressCell(m, a, 2, 1, 0);
  const x = m.view.caretX(0);
  assert.ok(x < 0 && db.gridLeft < x, `the caret ${-x} px left of the text, the table below from ${db.gridLeft}`);
  act(m, "mdb-down");
  assert.deepEqual([m.view.activeKey, m.view.cell], [b, { r: 0, c: 0 }], "the first column, under the caret");
  await pressCell(m, a, 2, 1, 16);
  assert.ok(leftOf(m) + m.view.caretX(16) > firstLine, "right of the first column's line below");
  act(m, "mdb-down");
  assert.deepEqual([m.view.activeKey, m.view.cell], [b, { r: 0, c: 1 }], "the second column, under the caret");
});

test("a table in a list item no wider than the text sits at its indent; a wider one is centred on the text column, its indent left aside, and takes presses there; in a pane with no room beside the text it keeps to its indent in the column", async () => {
  const sizes = { 0: 30, 1: 14 + gridH(3), 2: 38 }, m = await centredPage(listed(CENTRED_TABLE), sizes), key = keyAt(m, 1), d = m.view.data.get(key);
  assert.deepEqual([d.depth, d.gridLeft], [1, Math.floor((m.view.textWidth() - d.grid.w) / 2)], "centred on the text column");
  await clickAt(m, { x: gridX(m, 1, 0) + GRID.padX - 4, y: gridY(m, 1, 1) + 8 });
  assert.deepEqual(caretAt(m), [key, { r: 1, c: 0 }, at(0)], "a press on a cell left of the text");
  reset();
  const s = await centredPage(listed("| Fruits | Size |\n|---|---|\n| apple | 12 |"), { 0: 30, 1: 14 + gridH(2), 2: 38 });
  assert.equal(s.view.data.get(keyAt(s, 1)).gridLeft, INDENT, "at its indent");
  reset();
  const n = await columnOnlyPage(listed(CENTRED_TABLE), sizes), nd = n.view.data.get(keyAt(n, 1));
  assert.deepEqual([nd.gridLeft, n.view.gridRoom(nd)], [INDENT, n.view.textWidth() - INDENT], "a narrow pane: at its indent, panning in the column");
});

// The blocks of NOTED_CELLS: an intro holding a comment (0), so the margin shows; a table of five rows whose last holds a
// comment (1); End (2).
const NOTED_CELLS = [
  "Intro {==x==}{>>2026-11-15 09:00 | first<<}.", "",
  "| Name | Notes |", "|---|---|", "| apple | crisp |", "| pear | ripe and sweet |", "| plum | dark |",
  "| fig | {==soft==}{>>2026-11-15 09:00 \\| on fig<<} |",
  "", "End", "",
].join("\n");
const NOTED_CELL_SIZES = { 0: 24, 1: 14 + gridH(5), 2: 38 };
// The text of every cell of the first table in `text`, row by row, as a parse of `text` parts it.
const cellsOf = text => {
  const doc = parse(text), b = doc.blocks.find(x => x.kind === "table");
  return tableOf(doc, b).rows.map(row => row.cells.map(cell => (cell ? text.slice(cell.start, cell.end) : null)));
};
// The backgrounds the field of cell (r, c) of table `key` draws its tokens on.
const cellBgs = (m, key, r, c) => m.view.cellField(key, r, c).tokens().flatMap(x =>
  all(cellInputOf(m, key, r, c).token({ token: x.token, range: x.range, selected: false, line_height: 21, available_width: 300 }, m.cx), n => n.style.bg !== undefined).map(n => n.style.bg));

test("the bar's Comment over words in a cell, as in a paragraph: the words keep a provisional highlight and a new card opens level with the cell's row, before the cards of rows below; Enter writes {==words==}{>>time \\| …<<} in the cell, every | of the note escaped, the table keeping its cells; one undo step, undo and redo putting the caret back in the cell", async () => {
  await atTime(NOW, async () => {
    const m = await widePage(NOTED_CELLS, NOTED_CELL_SIZES), table = keyAt(m, 1);
    await pressCell(m, table, 2, 1, 9, 14);
    assert.deepEqual([selectedText(m), barButtons(m)[0]], ["sweet", "comment"]);
    barPress(m, "comment");
    const card = newCardOf(m), level = rowLevel(m, table, 2);
    assert.deepEqual([card?.style.top, card?.style.left, m.view.noteField.focused, noteBoxOf(m), m.view.cell], [level, WIDE.cardLeft, true, null, { r: 2, c: 1 }], "level with the cell's row, the keyboard in it");
    assert.deepEqual(cardsOf(m).map(n => n.id), [cardId(m, 0), NEW_CARD_ID, `md-card-${table}-cell-0`], "between the intro's card and the card of a row below");
    assert.ok(cellCard(m, table, 0).style.top > card.style.top);
    assert.deepEqual([...new Set(cellBgs(m, table, 2, 1))], [highlightColor(theme())], "the words highlighted");
    const entries = m.view.history.entries.length;
    writeNote(m, "a | b");
    saveNote(m);
    const written = "ripe and {==sweet==}{>>2026-11-16 22:00 \\| a \\| b<<}", doc = NOTED_CELLS.replace("ripe and sweet", written);
    assert.equal(m.view.text, doc);
    assert.deepEqual(cellsOf(m.view.text), [["Name", "Notes"], ["apple", "crisp"], ["pear", written], ["plum", "dark"], ["fig", "{==soft==}{>>2026-11-15 09:00 \\| on fig<<}"]], "the table keeps its cells");
    assert.deepEqual([m.view.history.entries.length, m.view.cell, m.view.field.value(), m.view.field.selection, m.view.field.focused], [entries + 1, { r: 2, c: 1 }, written, at(written.length), true]);
    const saved = cellCard(m, table, 0);
    assert.deepEqual([newCardOf(m), saved?.style.top, textOf(must(saved, `md-card-${table}-cell-0-text`)).trim()], [null, level, "a | b"], "its card where the new one was, the | as typed");
    assert.deepEqual([drawnField(m), [...new Set(cellBgs(m, table, 2, 1))]], ["ripe and sweet", [highlightColor(theme())]], "the words highlighted in the cell, the marks and the note hidden");
    act(m, "mdb-undo");
    assert.deepEqual([m.view.text, m.view.cell, m.view.field.value(), m.view.field.selection], [NOTED_CELLS, { r: 2, c: 1 }, "ripe and sweet", { start: 9, end: 14 }], "one Cmd+Z, the caret back in the cell");
    act(m, "mdb-redo");
    assert.deepEqual([m.view.text, m.view.cell], [doc, { r: 2, c: 1 }], "redo");
  });
});

// The blocks of COMMENT_CELLS: the intro (0), a table whose second row holds a code span and a comment, and whose third
// row's second cell is empty (1), End (2).
const COMMENT_CELLS = ["Intro", "", "| Name | Notes |", "|---|---|", "| apple | crisp and cold |", "| pear | a `x\\|y` b {==z==}{>>n<<} c |", "| plum | |", "", "End", ""].join("\n");
const COMMENT_CELL_SIZES = { 0: 24, 1: 14 + gridH(4), 2: 38 };

test("Cmd+Alt+M in a cell comments the selection, or puts a point comment at the caret, as in a paragraph, an empty cell too; a selection reaching into code or cutting through a comment gets a notice; Escape writes nothing and gives the cell its selection back", async () => {
  await atTime(NOW, async () => {
    const m = await narrowPage(COMMENT_CELLS, COMMENT_CELL_SIZES), table = keyAt(m, 1);
    await pressCell(m, table, 1, 1, 10, 14);
    act(m, "mdb-comment");
    assert.deepEqual([Boolean(noteBoxOf(m)), m.view.noteField.focused, m.view.note?.kind, m.view.blockAdd, m.view.cell], [true, true, "add", null, { r: 1, c: 1 }], "the box, not the whole table's comment");
    m.view.field.focused = false;
    act(m, "mdb-note-cancel");
    assert.deepEqual([noteBoxOf(m), m.view.text, m.view.cell, m.view.field.selection, m.view.field.focused, m.view.history.canUndo], [null, COMMENT_CELLS, { r: 1, c: 1 }, { start: 10, end: 14 }, true, false], "Escape: nothing written, the selection back");
    await pressCell(m, table, 1, 1, 5);
    act(m, "mdb-comment");
    writeNote(m, "here");
    saveNote(m);
    const point = "crisp{>>2026-11-16 22:00 \\| here<<} and cold";
    assert.deepEqual([m.view.text, m.view.field.value(), m.view.field.selection], [COMMENT_CELLS.replace("crisp and cold", point), point, at(point.indexOf(" and"))], "a point comment at the caret, the caret after it");
    await pressCell(m, table, 3, 1, 0);
    act(m, "mdb-comment");
    writeNote(m, "fill in");
    saveNote(m);
    assert.ok(m.view.text.includes("| plum | {>>2026-11-16 22:00 \\| fill in<<} |"), m.view.text);
    const written = m.view.text;
    await pressCell(m, table, 2, 1, 8);
    await pressCell(m, table, 2, 1, 1, 6);
    assert.equal(selectedText(m), " `x\\|", "the caret beside the code span first, so its letters split, then a selection into it");
    act(m, "mdb-comment");
    assert.deepEqual([noteBoxOf(m), calls.notify.at(-1)], [null, { title: "Comments can't go in code", level: "info" }]);
    await pressCell(m, table, 2, 1, 9, 15);
    act(m, "mdb-comment");
    assert.deepEqual([noteBoxOf(m), calls.notify.at(-1), m.view.text], [null, { title: "A comment can't cut through another one", level: "info" }, written]);
  });
});

test("without a margin the comment box floats over the words selected in a cell, where the cell is drawn: left of the text in a centred table, and moved with a table panned sideways", async () => {
  const m = await centredPage(), table = keyAt(m, 1), advance = m.view.calOf("cell").advance;
  await pressCell(m, table, 2, 0, 0);
  m.view.field.select(5, 10);
  cellKeyUp(m, table, 2, 0, "right", { shift: true });
  await flush();
  act(m, "mdb-comment");
  const o = cellOrigin(m, 1, 2, 0), box = noteBoxOf(m)?.style;
  assert.ok(o.x < leftOf(m), "the cell lies left of the text");
  assert.deepEqual([selectedText(m), box?.top, box?.left], ["words", o.y - BAR.gap - NOTE_BOX.h, o.x + 5 * advance]);
  reset();
  const w = await page(WIDE_DOC, WIDE_SIZES), wide = keyAt(w, 1), d = w.view.data.get(wide);
  await pressCell(w, wide, 1, 1, 0);
  scroll(w, { x: leftOf(w) + 100, y: topOf(w, 1) + d.space + 10 }, 0, -40, { touch_phase: "started", modifiers: { shift: true } });
  w.view.field.select(0, 3);
  cellKeyUp(w, wide, 1, 1, "right", { shift: true });
  await flush();
  act(w, "mdb-comment");
  const x = leftOf(w) + d.gridLeft + lineX(d.grid.widths, 0) + GRID.line + GRID.padX - panNow(w, wide);
  assert.deepEqual([panNow(w, wide), noteBoxOf(w)?.style.left, noteBoxOf(w)?.style.top], [40, x, gridY(w, 1, 1) + GRID.padY - BAR.gap - NOTE_BOX.h]);
});

test("in a table being edited the table's Comment button, and Cmd+Alt+M with the table selected as a block, still comment the whole table, while Cmd+Alt+M in its cell comments the cell's text", async () => {
  const m = await widePage(BLOCK_NOTES, NOTED_SIZES), table = keyOfKind(m, "table");
  await openKey(m, table);
  act(m, "mdb-comment");
  assert.deepEqual([m.view.note?.kind, m.view.blockAdd, m.view.cell, Boolean(newCardOf(m))], ["add", null, { r: 0, c: 0 }, true], "in a cell: a comment on its text");
  act(m, "mdb-note-cancel");
  await pressButton(m, table);
  assert.deepEqual([m.view.blockAdd?.key, m.view.note, m.view.activeKey], [table, null, table], "the Comment button");
  act(m, "mdb-note-cancel");
  escape(m);
  m.view.setSel({ from: table, to: table }, m.cx);
  rootKey(m, "alt-cmd-m", CMD_ALT_M);
  assert.deepEqual([m.view.blockAdd?.key, Boolean(newCardOf(m))], [table, true], "selected as a block");
});
