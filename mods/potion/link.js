import { exec, notify, panes } from "herdr";
import { besideAt, openMarkdown } from "./open.js";
import { basename, isMarkdown, joinPath, normalizePath } from "./lib.js";

const FILE_URI = /^file:(?:\/\/[^/]*)?(\/.*)$/i;
// Codex's file_opener (default "vscode") links its citations as <editor>://file/<path>:<line>.
const EDITOR_FILE_URI = /^(?:vscode|vscode-insiders|vscodium|cursor|windsurf):\/\/file(\/.*)$/i;
const COLON_LINE_COLUMN_OR_RANGE = String.raw`:(\d+)(?::(\d+)|-\d+)?`;
const LINE_ANCHOR_OR_RANGE = String.raw`#L(\d+)(?:-L?\d+)?`;
const LINE_SUFFIX = new RegExp(`(?:${COLON_LINE_COLUMN_OR_RANGE}|${LINE_ANCHOR_OR_RANGE})$`);
const DOT_FOLDER_AT_END = /(?:^|\/)\.\.?$/;
const FROM_HOME = /^~(?=\/|$)/;
const HOME_SCRIPT = 'printf "%s" "$HOME"';
const HOME_TIMEOUT = 10000;

const decoded = text => {
  try { return decodeURIComponent(text); } catch { return text; }
};

// Herdr resolves a path only in a terminal on this computer; another machine's comes as it was written.
function writtenFile({ link, source }) {
  if (link.kind === "url") return EDITOR_FILE_URI.test(link.url) ? linkedFile(link.url) : null;
  return source.machine ? linkedFile(link.raw) : { path: link.path, line: link.line };
}

export function linkedFile(raw) {
  const uri = FILE_URI.exec(raw) ?? EDITOR_FILE_URI.exec(raw);
  return splitLineSuffix(uri ? decoded(uri[1]) : withoutSentencePeriod(raw));
}

function withoutSentencePeriod(path) {
  return path.endsWith(".") && !DOT_FOLDER_AT_END.test(path) ? path.slice(0, -1) : path;
}

function splitLineSuffix(text) {
  const suffix = LINE_SUFFIX.exec(text);
  if (!suffix) return { path: text };
  const [, colonLine, colonColumn, anchorLine] = suffix;
  const path = text.slice(0, suffix.index), line = Number(colonLine ?? anchorLine), column = Number(colonColumn);
  if (!(line > 0)) return { path };
  return column > 0 ? { path, line, column } : { path, line };
}

async function homeOn(machine) {
  const r = await exec("sh", ["-c", HOME_SCRIPT], { on: machine, timeout: HOME_TIMEOUT });
  const home = r.code === 0 ? r.stdout.trim() : "";
  if (!home.startsWith("/")) throw new Error(`${machine}'s home folder isn't known`);
  return home;
}

async function fullPath(path, machine, cwd) {
  if (path.startsWith("/")) return normalizePath(path);
  if (FROM_HOME.test(path)) return normalizePath(`${await homeOn(machine)}${path.slice(1)}`);
  if (!cwd) throw new Error(`the terminal's folder on ${machine} isn't known`);
  return joinPath(cwd, path);
}

const clickedPane = source => {
  const all = panes();
  return (all.find(p => p.pane === source.pane) ?? all.find(p => p.terminal === source.terminal))?.pane ?? null;
};

export async function handleLink(click) {
  const written = writtenFile(click);
  if (!written?.path || !isMarkdown(written.path)) return "pass";
  const { source } = click, machine = source.machine || null;
  try {
    const file = machine ? await fullPath(written.path, machine, source.cwd) : written.path;
    const pane = clickedPane(source);
    openMarkdown({ file, machine, line: written.line, place: "pane", space: source.space, pane, at: await besideAt(pane) });
  } catch (e) {
    notify({ title: `Couldn't open ${basename(written.path)}`, body: String(e?.message ?? e), level: "error" });
  }
  return "handled";
}
