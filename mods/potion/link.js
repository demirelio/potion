import { exec, notify, panes } from "herdr";
import { besideAt, openMarkdown } from "./open.js";
import { basename, isMarkdown, joinPath, normalizePath } from "./lib.js";

const FILE_URI = /^file:(?:\/\/[^/]*)?(\/.*)$/i;
// Codex's file_opener (default "vscode") links its citations as <editor>://file/<path>:<line>.
const EDITOR_FILE_URI = /^(?:vscode|vscode-insiders|vscodium|cursor|windsurf):\/\/file(\/.*)$/i;
const LINE_SUFFIX = /(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$/;
const FROM_HOME = /^~(?=\/|$)/;
const HOME_SCRIPT = 'printf "%s" "$HOME"';
const HOME_TIMEOUT = 10000;

const decoded = text => {
  try { return decodeURIComponent(text); } catch { return text; }
};

// Herdr resolves a path only in a terminal on this computer; another machine's comes as it was written.
function writtenPath({ link, source }) {
  if (link.kind === "url") {
    const uri = EDITOR_FILE_URI.exec(link.url);
    return uri ? decoded(uri[1]).replace(LINE_SUFFIX, "") : null;
  }
  if (!source.machine) return link.path;
  const uri = FILE_URI.exec(link.raw);
  return (uri ? decoded(uri[1]) : link.raw).replace(LINE_SUFFIX, "");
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
  const written = writtenPath(click);
  if (!written || !isMarkdown(written)) return "pass";
  const { source } = click, machine = source.machine || null;
  try {
    const file = machine ? await fullPath(written, machine, source.cwd) : written;
    const pane = clickedPane(source);
    openMarkdown({ file, machine, place: "pane", space: source.space, pane, at: await besideAt(pane) });
  } catch (e) {
    notify({ title: `Couldn't open ${basename(written)}`, body: String(e?.message ?? e), level: "error" });
  }
  return "handled";
}
