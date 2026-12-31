# Potion: reference

Potion is a Markdown reader and editor for the Herdr app, with mermaid diagrams and pictures. It is a Herdr mod.

A **Markdown pane** (Potion's pane) shows one markdown file, as a rendered page you edit in place or as its source, and saves what
you type. It opens beside your terminals in the current tab, or in a tab of its own. It is meant for reading the
plans an agent writes into a file as they appear, and for writing notes next to your terminals.

This is the long version of the [README](../README.md), which has the short one: what Potion is, what it can do, how to
install it and which keys it binds.

## Contents

- [The repo](#the-repo)
- [Requirements](#requirements)
- [Install](#install)
- [Keys](#keys)
- [Features](#features): [Panes and tabs](#panes-and-tabs), [Reading and Markdown views](#reading-and-markdown-views),
  [Block editing](#block-editing), [Column widths](#column-widths), [Code languages](#code-languages),
  [The format bar](#the-format-bar), [Links](#links), [Comments](#comments), [Slash menu](#slash-menu),
  [Diagrams](#diagrams), [Pictures](#pictures), [Shared state](#shared-state)

## The repo

The package holds:

| Path | What it is |
|---|---|
| `mods/potion/` | The mod: the Markdown pane, the file picker, the right-click popup and Cmd+click in terminals. Plain JavaScript, no build step |
| `mods/potion-beside/` | A small second mod, behind `cmd-shift-m`: it opens the picker for a pane beside the focused one (see [Keys](#keys)) |
| `keys.json` | The two keys the mods expect; `install.sh` merges them into yours |
| `tools/mermaid/` | The diagram renderer: mermaid-cli driving a headless Chrome. Not a Herdr mod; `install.sh` puts it where the mod looks |
| `tools/merge-keys.mjs` | What `install.sh` merges `keys.json` with |
| `integrations/` | Optional patches that give you more ways to open a file and mark Markdown tabs: the `+` menu, file panels, the pane header, the tab bar |

## Requirements

- **Herdr 0.1.16.** The mod reads the selection of its text fields, which Herdr 0.1.16 added. Cmd+click in a terminal
  needs Herdr 0.1.17, which hands those clicks to mods. The patches are made against the mods Herdr 0.1.20 ships:
  `files`, `sheet-tabs`, `sheet-pane` and `new-menu`.
- **Node.js**, for two things `install.sh` does. It merges the keys into your `keys.json` with `node`; without it
  the script leaves that file alone, and the two keys of `keys.json` have to be added by hand. The diagram renderer
  needs Node.js 22.12 or newer; without it the mod works and a diagram shows as a code block. Running the tests
  needs Node.js 22 or newer.
- **Disk for diagrams:** about 440 MB of `node_modules` and about 200 MB for the `chrome-headless-shell` build that
  puppeteer downloads (figures vary by platform), and a few minutes the first time.
- `git` on the machine of the folder you open files from: the picker lists markdown files with `git ls-files`,
  or with `find` outside a repository.
- `curl`, for pictures from the web (macOS ships it). Without it those pictures show an error box and the rest works.
- `osascript`, for the picture dialog (macOS ships it). Without it Image writes an empty picture and opens its address
  box for you to type the address in, Change picture opens that box too, and dropping pictures still works.

## Install

```sh
./install.sh                 # the two mods, their keys, then the diagram renderer
./install.sh --no-mermaid    # no diagram renderer
./install.sh --no-keys       # leave your keys.json alone
./install.sh --replace-keys  # also take over cmd-m / cmd-shift-m when you bound them to something else
```

The script copies `mods/potion` and `mods/potion-beside` into
`${HERDR_APP_HOME:-~/.config/herdr-app}/mods/`, merges `keys.json` into the `keys.json` there (see [Keys](#keys)),
and installs the renderer in `~/.local/share/potion/mermaid` (`npm ci` there, then the headless
browser; the mod reads that exact path). It can be run again at any time: files of an older copy of a mod that are
gone are removed, a copy that differed is saved under `~/.local/state/potion/backups/` first, and
`npm ci` only runs again when `tools/mermaid/package-lock.json` changed. A first install puts each mod folder in
place whole, so Herdr never sees one without its `mod.json`. Herdr reloads mods and `keys.json` as their files
change, so there is nothing to restart.

`HERDR_APP_HOME` and `HERDR_MERMAID_HOME` override the two folders. The mod itself only looks for the renderer in
the default place, so the second one is for trying an install somewhere else.

The mods place themselves nowhere: a file opens from the keys, or from Herdr's `tab.new` or `pane.split` command
with `mod: "potion"` and `props: { file: "/absolute/path/note.md" }` (`herdr-app commands` lists
the arguments), or from the [integrations](../integrations/README.md).

## Keys

| Keys | Action in `keys.json` | What it does |
|---|---|---|
| `cmd-m` | `mod.open:potion` | Opens the file picker; the chosen file opens in a new tab |
| `cmd-shift-m` | `mod.open:potion-beside` | Opens the same picker; the chosen file opens beside the focused pane |

Herdr's `mod.open` shows a mod as the overlay its `mod.json` describes, and a mod opened that way gets no props but
the overlay's id, so it can't tell which key opened it. That is why there are two mods. `cmd-m` opens the Markdown
mod itself, which takes an overlay with nothing else in its props as the picker for a new tab. `cmd-shift-m` opens
`potion-beside`, an empty 2 px popup that, once it has started, closes itself and opens the Markdown
mod's picker with `place: "pane"`. Both pickers look in the folder of the focused pane, in the active space.

There is one picker at a time. A picker that opens closes any other still open (from the other key or the `+`
menu), and with a picker open `cmd-shift-m` closes it, as a second `cmd-m` closes the one `cmd-m` opened. The open
picker is named in the shared key `potion.picker`.

`install.sh` merges the keys the way Herdr asks a shared mod's `keys.json` to be merged: a key your `keys.json`
lacks is added at the end of its section; a key that already has the action stays; a key you bound to something
else stays yours, and the script names it and how to take it over (`--replace-keys`). Everything else in the file
stays as it was, byte for byte, and a `keys.json` that changes is saved under the backups folder first. The merge
needs `node` (without it the script says so and leaves the file alone), and a `keys.json` that is there: Herdr's own
holds its whole default keymap, so the script never makes one that would hold only these two keys, and says so.
Its last lines say whether both keys open the picker now, and if not, how to get there.

`cmd-m` is also the macOS shortcut for minimizing a window: Herdr's key wins while it is bound. Bind other keys to
the two actions in `keys.json` if you want it back, and run `install.sh --no-keys` from then on (otherwise a run
adds `cmd-m` again when it is unbound).

Coming from the bindings of an earlier version (`cmd-m` and `cmd-shift-m` sent to a `my-tabs` clone), a plain
`./install.sh` keeps them and says so; `./install.sh --replace-keys` moves them to the two actions above.

## Features

### Panes and tabs

- `cmd-m` opens the chosen file in a tab of its own, as do a shift+click and a right-click and "Open as new tab"
  (added by the integrations). A file that already has a Markdown tab goes to that tab, in whichever space it is.
- `cmd-shift-m`, a link to another markdown file in a note, and a click on a `.md` file in the file panel (an
  integration) open it as a new pane to the right of the focused pane, next to the terminal in the same tab. The file
  already shown in a pane of that tab gets the focus instead of a second pane.
  A tab whose panes are all Markdown is a **Markdown tab**: it renames, moves and closes like any other.
- **Cmd+click in a terminal** (Ctrl+click off macOS) on a markdown path opens it beside the clicked terminal, in its
  tab's newest corner as `cmd-shift-m` does, on this computer or another machine. There a relative path is read from
  the terminal's folder and `~` from that machine's home. A `:line`, `:line:column`, `:5-12`, `#L5`, `#L5-L12` or
  `#L5-12` suffix opens the file at that line (a range at its first): the page puts it a third of the way down, and
  Markdown puts the caret at its start; a line past the end goes to the last one. When a pane of that tab already
  shows the file, it gets the focus and goes to the line. An editor's file link to a markdown file
  (`vscode://file/…`, `cursor://file/…`, as Codex writes its citations) opens the same way. Other paths and links go
  on to the next link handler, or to Herdr's usual opener.
  Herdr hands clicks to mods only on a personal layout, and adds the mod to its `link_handlers` the first time it sees
  one; on a shipped layout, clone it first (`herdr-app do layout.clone '{"name":"main","as":"my-main"}'`).
- **The file picker** lists the markdown files of the folder of the focused pane (from a Markdown pane, its file's
  folder), else of the space's. Type to filter, Up and Down to move, Enter to open; recent files come first.
  **New note** makes `untitled.md` (`untitled-2.md` when taken). A name no file has offers **Create <name>** (`.md` is
  added when the name has no markdown extension, and folders in the name are made). On another machine the note is
  made there. A name that a file has by the time it is written (one git ignores, say) opens that file instead. A new
  file opens with an empty line to type in.

### Reading and Markdown views

A file opens as a page, called **Reading**, and the page is the editor: click any paragraph, heading, list item,
table or code block and type. The **Markdown** button at the right of the toolbar, or `cmd-e` from anywhere in the
pane (also while typing in a block), shows the whole file as source in the terminal font, and back. Both ways your
place and your caret are kept: the source opens on the line you were editing, and back in Reading the block holding
the source caret is being edited. Each file opens in the state it was last in, Reading the first time; an empty
note opens in Reading with an empty line to type in. `cmd-s` saves now. With a pane-header integration the toolbar
gives way to the pane's header, which shows the same file name and toggle.

- **Links in Reading:** Cmd+click on a link opens it; a plain click selects it and shows its [popover](#links), and a
  second click puts the caret in it. In a file you can't edit, a click opens it. `http(s)` opens in the browser and
  `mailto` in the mail app; a link to another
  markdown file opens in a pane beside this one, on the same machine; `#anchor` does nothing; any other file gives a
  notice "Can't open <name> here".
  A paragraph made only of images is drawn as pictures (see [Pictures](#pictures)); an image inside a line of text
  shows as a picture icon and its alt text, and a click picks it with the same menu.
- **Saving:** 700 ms after you stop typing, on a tick, on a switch between Reading and Markdown, on `cmd-s` and when
  its pane or tab closes. The footer says Saving…, Unsaved or Saved. Every write names the text it last read, so a
  file that changed on disk is never overwritten silently.
- **Files on another machine** are edited as files on this computer are, and saved there. Herdr writes files on this
  computer only, so a save there is a small `sh` script run on that machine through Herdr, with the text as its
  arguments: nothing is installed there. It waits for a second without typing (each save is a round trip to that
  machine), one save runs at a time, and what you type during one is saved once after it, with the newest text. A
  note of up to 30,000 characters, saved over a text of up to 30,000, is one round trip: the machine compares the
  checksum (`cksum`) of the text the page last read with the file's, and writes only when they match. A longer one
  first reads the file's checksum and text and goes on only when the text is still what the page last read; then
  the text goes in pieces of 30,000 characters, one round trip each, since one argument holds about 128 KB on Linux,
  and with the last piece the checksum is checked again. The text is written into the file (`cat >`), not moved over
  it, so the file keeps its mode, its owner and its links. Nothing holds the file between that last check and the
  write: a change landing in that instant is lost, where a save on this computer has no such instant. A save cut off
  (the machine went away, or the pane closed between two pieces) can leave a hidden `.<name>.herdr-<random>` file
  beside the note there; nothing clears it. Closing the pane starts the last save at once. Herdr gives a closing pane
  250 ms, and a call already sent there finishes, so a note of up to 30,000 characters is saved on close; a longer
  one may not be, nor one closed while a save of it is out and has not landed (two round trips one after the other).
- **When the file changes under you:** with nothing unsaved, the view updates, so an agent writing a plan renders as
  it goes (the folder is watched; if it can't be, the file is checked every 4 s, and a file on another machine every
  5 s). While Herdr's window is hidden the file is not read; it is looked at once when the window shows again. With
  unsaved edits, a change elsewhere in the file is merged into yours and saved; only when it touches the lines you
  changed does a banner say "Changed on disk" and offer **Keep mine** or **Load theirs**. A save the other machine
  refuses because the file changed there asks the same. If the file is deleted or moved, the banner says so and
  **Save again** writes the buffer back, there too.
- **Footer:** save state, words and lines, the number of [comments](#comments), the diagram status, and the path with
  `~` for the home folder, or as `machine:path` for a file on another machine. A save that fails says Not saved
  (Not saved on `machine`), with the reason in its tooltip and in a banner; the text stays in the page, unsaved,
  until a later save works.
- **Limits:** a file over 1 MiB (Herdr's `readTextFile` limit) or an unreadable one shows a message instead of its
  text; one over 200 KiB says Loading… for a moment while its page is made. A file holding a character the text field
  cannot hold (a lone UTF-16 surrogate) opens read-only, on any machine. A machine without `sh` (Windows) can't be
  saved to: the save fails as any other.
- **What it runs:** `git ls-files` in the folder to list markdown files (tracked and untracked, not ignored; at most
  2,000), or outside a repository `find` up to 5 folders deep without `node_modules`, `.git`, hidden folders,
  `Library` and `.cache` (at most 1,000), on the machine of the space. Creating a file runs `mkdir -p` for the folders
  in its name (on another machine, for its folder always). On another machine a save runs `sh` with a script that
  uses only `cksum`, `cat`, `printf`, `rm` and the shell's own tests, and a picture is read with one that uses `wc`,
  `cksum`, `dd` and `base64`: nothing is installed there. `curl` downloads the https pictures a file names, and once each time Herdr starts `find` deletes the
  files of the picture cache older than 45 days. `sh` starts `osascript` in the background to show the file dialog for
  pictures (macOS), because Herdr stops a command after 30 s and a dialog can stay open longer; the mod waits for it
  by checking, every 0.3 s, for the files `osascript` writes into the picture cache folder (`pick-*`, deleted once
  read), looks with `kill -0` every 2 s that it is still running, and ends it with `kill` when its pane closes.
  `mkdir -p` and `cp` put a picture from outside the note's folder into `images/` beside it, and Open picture runs
  `open` (macOS) or `xdg-open` with a picture's file. Files are written on the machine of the note (the one you
  edit, a new note, the hidden file of a save cut off there) and on this computer (the diagram and picture caches,
  the dialog's answer too, and the pictures copied beside a note on this computer). Herdr's own folder (`~/.config/herdr-app`) is watched for changes to `keys.json`:
  Herdr drops the keys a mod bound each time it reads that file again, so the editor binds its keys again half a
  second after each change.

### Block editing

Reading draws every paragraph, heading, list item and quote as editable text, the same whether you are editing it or
not, so nothing moves when you click one: the caret lands where you click, and a drag selects what it crosses. Bold
stays bold, a link shows its text in the link colour with no address, code keeps its font and background, a
comment's text stays highlighted, and escapes and entities show as their characters. No markdown mark
ever shows in Reading, its `#`, `-`, `1.`, `[ ]` or `>` included; the marks stay in the file, and the Markdown view
shows them. A word with formatting moves as one piece until the caret is in it: click into it or arrow up to it, and
the caret stops between its letters. A code block, or a diagram's source, shows only its code, in the terminal font,
where Reading draws it: its fences stay in the file, out of sight, its [language](#code-languages) stays on its chip at
the top right, and a diagram is drawn again when you leave it. An indented code block (four spaces, no fence) shows
without its indent and stays indented. A table is drawn as a grid of cells, with no pipe and no delimiter row: the
header row first, in bold on a tinted background; lines round the table and between its rows and columns; each
column as wide as its widest text (from 64 to 360 px, shared out when the page is narrower than the columns, and 64
px each, the table wider than the page, when even that doesn't fit), or as wide as you [set it](#column-widths), and
a column's text centred or at the right when its delimiter row's colons say so (`:-:`, `--:`). Each cell shows its text
as a paragraph does: formatting, links (Cmd+click opens them; a click in a file you can't edit), comments highlighted.
A click in a cell puts the caret where you click, and you type in the cell as in a paragraph: the format keys, typed
`**bold**` and the like, copy and paste, the [format bar](#the-format-bar) over a selection (without Text style and
List), a link's [popover](#links) and the address box, Cmd+K, a [comment](#comments) on the selection with
Cmd+Alt+M. A cell holds one line: a line break you paste becomes a space, and a `|` you type, or one in an address you
give a link there, shows as `|` and is written `\|`, so the table keeps its columns. Tab and Shift+Tab select the
whole text of the next and the previous cell, the header row first; Tab in the last cell adds an empty row and puts
the caret in its first cell. Enter goes to the end of the cell below, and on the last row adds an empty row with the caret in the same column; Cmd+Enter opens a new paragraph after the
table. The arrows cross cell edges as they cross blocks: Left and Right at a cell's start and end go on to the cell
before and after, Up and Down to the cell above and below at the same place along the row, and out of the table at
its first and last cells and rows; into a table they come at the cell under the caret. Backspace at a cell's start and
Delete at its end do nothing, so cells never join. A new row is padded to the pipes of a table whose rows start and
end with pipes that line up, else compact (`|  |  |`). One Cmd+Z takes an added row away. While the caret is in the
table its columns keep their widths, however long a word you type; they are worked out again when you leave it or a
row is added (a table whose widths you set keeps them). A table whose rows hold more cells than its header, or of more
than 1,000 cells, shows its source, as do an HTML block and front matter. A paragraph of pictures never shows its
source: a click [picks a picture](#pictures). A hard-wrapped paragraph shows its line breaks as spaces, so it wraps as
it did on the page, and keeps them in the file.

In code, typing stays as typed: no formatting, shortcut or slash menu. Enter starts the new line with the indent of
the line the caret is on, and Tab and Shift+Tab indent (see the table). To leave a code block, press Enter three times
after its last line (the two blank lines go and a new paragraph opens below) or Cmd+Enter (a new paragraph below), or
Down on its last row or Right at its very end (on to the next block, or a new paragraph after the last block of the
file). A line that would end the code block early, such as ```` ``` ```` in a block fenced with three backticks, makes
both fences longer as you type it, so the block keeps that line; the same Cmd+Z takes back the line and the longer
fences.

| Key or click | What it does |
|---|---|
| Click | Edits the block under the pointer. In a paragraph, heading, item or quote the caret lands where you click, between the letters of a formatted word too, and nothing on the page moves; in code on the clicked line and column, the page staying put too; in a table's cell where you click as in a paragraph, and on a cell's padding or the line after it at the end of its text (at its start left of its text) |
| Click a link | Selects the whole link and shows its [popover](#links) over it; a second click puts the caret in its text |
| Cmd+click a link | Opens it, as described under [Links in Reading](#reading-and-markdown-views) |
| Click beside the page / below the last block | Stops editing / starts a new paragraph at the end |
| Double-click a diagram | Shows its source to edit, without its fences (a single click does nothing, so a drag or a stray click never opens it) |
| Drag a table's column line | Resizes the column on its left; the line turns yellow under the pointer. A double-click on it fits the column to its text; Escape during the drag cancels it ([Column widths](#column-widths)) |
| Shift+wheel or a sideways swipe over a wide table | Scrolls the table sideways |
| Click a code block's language chip | Opens its [language menu](#code-languages), without opening the block; a second click closes it |
| Click a picture | [Picks it](#pictures): a ring around it and its menu over it. A double-click or a right-click does the same, a linked picture included. A picture inside a line of text is selected whole with the same menu, and a second click puts the caret in its alt text |
| Cmd+click a linked picture | Opens its link, as Cmd+click on a link in text does, also in a file you can't edit |
| Click a checkbox | Ticks or unticks it |
| Enter | At the end of a block: a new one below (a list continues). At the start: a new one above. In the middle: splits the block, and the formatting goes on on both sides: Enter inside a bold, coloured, highlighted, underlined or code run leaves both halves with it, inside a link both halves link to its address, and in commented text the first half keeps the comment. In a web address, an autolink or a picture the split goes after it, so it is never cut. On an empty item: out a level, then out of the list. In code: a new line that starts with the spaces and tabs the caret's line has before the caret; at the end of the code, the third Enter after its last line leaves for a new paragraph below, taking the two blank lines away. In a table's cell: to the end of the cell below's text; on the last row, a new empty row with the caret in its cell of that column. In the source of a table that shows its source, an HTML block or front matter: a line break |
| Shift+Enter | A line break inside the block, written as `\` at the end of the line; in inline code the code closes before the break and opens again after it, as code can't hold one. In a heading it is Enter |
| Cmd+Enter | Ticks the task being edited; in a code block or a table's cell, leaves it for a new paragraph below (after the block's comments) |
| Backspace / Delete | In a paragraph, heading, item or quote what is left keeps its formatting: a bold run keeps its marks while a letter of it is left and they go with its last letter; a link keeps its address and commented text its comment the same way, and a link or comment whose text all went goes whole. A letter typed where you deleted takes the formatting of the first letter deleted, so a typo at the end of a bold word is retyped bold. Option+Backspace and a selection deleted or cut work the same |
| Typing over a selection | The typed text takes the formatting of the selection's first letter. Typing over a clicked link renames it and keeps its address; the same in commented text |
| Typing | Text typed inside a formatted word has its formatting, typed right after or before it is plain, and typed markdown works as a shortcut (`**bold**` turns bold as you close it). A character that would make hidden marks show is written so that it shows as typed |
| Backspace at the start | A heading or quote becomes a paragraph; an item moves out a level, then becomes a paragraph; a paragraph joins the one above, or picks the last picture of a paragraph of pictures above it, or under a table goes to the end of its last cell. An empty block goes, an empty code block with its fences; in a code block holding code or a table's cell it does nothing |
| Delete at the end | Joins the next paragraph, heading or item to this one, removes the rule after it, or picks the first picture of a paragraph of pictures after it; in a table's cell it does nothing |
| Joining blocks | Every letter of both keeps its formatting and shows as before: a bold word at the end of one and another at the start of the next become one bold word, and a `*` that showed as a character still does. The caret lands at the join |
| Tab / Shift+Tab | Nests / un-nests a list item with its sub-items; in a table's cell, selects the whole text of the next / previous cell, row by row with the header first (an empty cell takes the caret); Tab in the last cell adds an empty row and puts the caret in its first cell, Shift+Tab in the first does nothing. In code, Tab types the block's indent at the caret: a tab when its lines are indented with tabs, else its smallest indent of two spaces or more, else four spaces. With a selection Tab indents every line it touches except empty ones, and Shift+Tab takes one indent off them, or off the caret's line; the same text stays selected. A code block is never nested into an item this way |
| Option+Up / Down | Moves the block (an item with its sub-items) above or below its neighbour |
| Arrow keys | Move inside the block, and on to the block above or below at its edge; into a paragraph of pictures they pick its first picture from above, its last from below. In a table's cell Left at its start and Right at its end go to the end of the cell before and the start of the cell after (row by row), Up and Down to the cell above and below at the same place along the row (the start of a cell of several rows from above, its end from below), and out of the table past its first or last cell or row. Into a table, Down and Up come at the header's or the last row's cell under the caret, Right and Left at its first or last cell |
| Page Up / Page Down | Scrolls a page and takes the caret along |
| Escape | Closes a link's popover, else the format bar's open menu, else the format bar when it shows, else stops editing; Enter picks up where you were. In the address box it goes back to the popover |
| Cmd+Z / Cmd+Shift+Z | Undo and redo everything, in Reading and Markdown and across switching between them. Undo puts the caret back where it was before the key, and a deleted or typed-over selection comes back selected; a picture changed or deleted comes back picked |
| Cmd+C / Cmd+X | In a paragraph, heading, item or quote: copies the selection as markdown that keeps its formatting and stands on its own (part of a bold word is copied bold, part of a link as a link to its address, a picture whole, line breaks kept); comments are left out, their text kept. Cmd+X then deletes the selection as Backspace does. In a table's cell the same; in a code block they copy the code, in a table that shows its source the source |
| Cmd+V | Pasted markdown (a chat answer, say) arrives as blocks: its headings, lists and code. Pasted into a paragraph, heading, item or quote, text keeps its own formatting and takes the formatting of where it lands, as typing does: inside a bold word it is bold too, and over a selection it takes its first letter's. A mark that pairs with nothing on the clipboard (`**wo`) is pasted as the characters it shows. Paragraphs or blocks pasted in the middle of a block split it there as Enter does: the first pasted paragraph joins the text before, the last joins the text after, and lists, rules and code in between arrive as the blocks they write |
| Cmd+B / Cmd+I / Cmd+U / Cmd+Shift+X | In a paragraph, heading, item, quote or table cell: bold, italic, underline or strikethrough on the selection, all or nothing. If every letter of the selection has it already, the key takes it off all of them; otherwise it puts it on all of them, so a selection that is partly bold becomes all bold first. Text outside the selection keeps its formatting: a bold run the selection cuts is split, and runs that end up touching join into one. Every other formatting stays (bold-italic text that loses bold stays italic; a link keeps its address, a comment its note). The same letters stay selected, so the key again undoes it. Spaces at the ends of the selection stay outside. On a caret in a word they act on the word; elsewhere they write nothing and set the formatting of what you type next there, which stays one run as you type on (Cmd+B, `word`, Cmd+B, `s` gives **word**s) |
| Cmd+Shift+C | The same for inline code: other formatting goes around the code (`` **`x`** ``), and making formatted text code keeps its formatting, splitting the code where it changes |
| Cmd+Shift+H | The same for a highlight |
| Cmd+K | Opens the [address box](#links) under the selection, offering the web or mail address the clipboard holds; Enter makes the selection a link to what you typed. On a caret in a word it links the word; elsewhere Enter writes the address as a link. In a link the box holds its address, to change it |
| Cmd+Alt+M | In a paragraph, heading, item, quote or table cell: a [comment](#comments) on the selection, or at the caret. In a code block, diagram source or table source you are editing, or with one of them (any table) selected as a block, a comment on the whole block. With a picture picked, a comment on that picture (its own, when it has one) |
| Select text in a paragraph, heading, item, quote or table cell | A [format bar](#the-format-bar) over the selection (under it at the top of the pane): Comment, Text style, Bold, Italic, Underline, Strikethrough, Code, Colour, List and Link; in a table's cell without Text style and List. It stays for the next mark, until the selection goes, you type, press Escape or click elsewhere; Link and Comment close it, opening their box. A drag or a double-click in one that is not being edited selects there as in the one being edited, and the bar shows when you let go. A right-click on selected text shows the bar over it; on a word with nothing selected it selects the word first. In a code block not being edited a drag selects the drawn text, for Cmd+C |
| Drag across blocks, or Shift+click | Selects whole blocks: Cmd+C copies their markdown, Cmd+X cuts it, Backspace or Delete removes them, Escape or a click clears the selection |

The file stays plain markdown. Bold, italic, strikethrough and code are written `**…**`, `*…*`, `~~…~~` and
`` `…` ``; where markdown can't open or close a mark at that spot (the closing `**` in `**"quote"**word`, say) the
key writes the tag Reading draws instead: `<strong>`, `<em>` or `<s>`. Underline is written `<u>…</u>`, a highlight
`<mark>…</mark>`, and a text colour `<span style="color: red">…</span>` (red, yellow, green, teal or purple, from the
theme's terminal colours, so they suit light and dark themes). A `<mark color="…">` written by hand keeps its own
colour. Text colours have no keys: the format bar's Colour menu sets them. Read-only files, and blocks far from the
part of the page you are looking at, are drawn by Herdr's markdown view, which hides a span's tags but draws its text
uncoloured.

At the start of a paragraph, `# ` … `###### ` makes a heading, `- `, `* ` or `+ ` a bullet, `1. ` or `1) ` a numbered
item, `[] ` or `[ ] ` a task, and `> ` a quote; Cmd+Z right after gives back what you typed. ```` ```js ```` then Enter
starts an empty code block with the caret in it, and `---`, `***` or `___` then Enter makes a rule. A block you open
and leave empty disappears and writes nothing to the file; a code block you empty keeps its fences.

**Known limits:** in code blocks the first click puts the caret near the click, and the second is exact;
code has no syntax colours; blank lines typed at the end of an indented code block show while you edit it but not in
Reading, which leaves them out as markdown does;
selecting across blocks selects whole blocks (the middle of one block to the middle of another needs the Markdown
view); a drag inside a formatted word that the caret is not in selects the whole word; typing never re-wraps the
source; input methods that compose characters (Japanese, Chinese) may misbehave with Enter, and inside or next to
formatted words, while direct typing in any script is fine. **Left out on purpose:** drag handles, drawing images
inside text, HTML `<img>` and reference-style images as the picture (they show as an icon and their alt text; only a
paragraph made of pictures is drawn), footnotes (a reference stays text, a definition shows as a dim source line),
jumping to `#anchor` links, and any button besides the one toggle, a diagram's zoom, the format bar, a link's popover,
a picture's menu, a code block's language chip, the Comment button of code blocks, diagrams and tables, and the
comments' cards.

### Column widths

Hold the pointer over the line between two columns of a table, or over its right edge, and the line turns yellow
under a resize cursor: drag it to make the column on its left wider or narrower (never under 64 px); the columns on its
right keep their widths and move with it, and the table grows or shrinks, wider than the page if it must. Nothing is
written while you drag; letting go saves the widths, one Cmd+Z puts them back, and Escape during the drag cancels it.
A double-click on the line sets the column on its left to the width its text needs. A cell you are typing in takes the
new width at once. Files you can't edit show the widths but have no lines to drag.

The widths are saved in the file as the dashes of the delimiter row, so it stays a plain table that other viewers draw
as they always did: a column is as wide as its dashes at the table's text size, plus its padding (`|----------|---|`
gives the first column about ten letters). Only the delimiter row changes; its colons, pipes and spaces stay, and the
other rows are left as they are even when their pipes no longer line up. A table whose columns all have three dashes or
fewer, as hand-written ones do, gets its widths from its text; the first resize of such a table saves every column's
width as it looked. A table whose source is padded to line up has longer dashes, so it shows at about the widths of
its text.

A table no wider than the text keeps to the text's left edge (in a list item, to its indent). A wider one is centred on
the text and spreads out as far to the left of it as to the right, up to the pane's edge on either side; when comments
show as cards beside the page it stops short of the cards, so it spreads mostly to the left. You click, type in and
resize its cells on either side of the text as anywhere else; while you drag a column's line the table stays centred,
the line under the pointer and the table growing or shrinking on both sides. Only a table wider than all that room
scrolls sideways: a sideways swipe on the trackpad, or Shift with the mouse wheel, over the table moves it, while up and down
still scroll the page. A soft shadow at an edge shows there is more of the table that way. In a pane with no room
beside the page, a wide table scrolls inside the page.
Moving the caret into a cell off to the side scrolls the table to show that cell, and the format bar and link popovers
stay over the cell.

### Code languages

Every code block's box starts with a strip, its language on a small chip at the right (JavaScript, Python, Plain text
when it has none, or the word the file gives when the list doesn't know it); the code starts under it, so the chip
never covers code. A diagram's source has one while you edit it. Click the chip for the language menu: type to narrow
it by name or a usual alias (`py`, `sh`, `ts`), Up and Down move the highlight, Enter or a click picks a language, and
Escape, a click elsewhere or a second click on the chip closes it writing nothing. With nothing typed it lists Plain
text and the common languages, with a check on the block's own; a word that is no language of the list gets a last
row, "Use “zig”", that writes it as typed (letters, digits and `+ # - . _`). The chip of the block you are editing
keeps it edited, its caret back where it was after the menu; any other block's chip opens the menu without opening the
block.

The language is written where markdown keeps it, as the first word of the info string after the opening fence
(```` ```js ````). Picking a language puts its id in place of that word and keeps what follows it
(```` ```js title="a.js" ```` becomes ```` ```ts title="a.js" ````); Plain text removes the whole info string. The
ids are the short forms READMEs use most: `bash`, `c`, `cpp`, `csharp`, `css`, `diff`, `go`, `html`, `java`, `js`,
`json`, `kotlin`, `markdown`, `mermaid`, `php`, `python`, `ruby`, `rust`, `sql`, `swift`, `toml`, `ts`, `xml` and
`yaml`; the chip reads their aliases too (`javascript`, `py`, `sh`, `yml` …). An indented code block has no fence to
hold a language, so picking one rewrites it as a fenced block: its lines without their four-space indent between
fences of three backticks (more when the code holds a line of backticks), and the code shows as before. Mermaid is in
the list: picked on a code block it makes it a diagram, drawn once you leave it, and another language or Plain text
picked on a diagram's source makes it a code block again. Each pick is one step of the history: Cmd+Z puts the old
info string back, and on a block you were not editing it opens that block at the start of its code. In a file you
can't edit the chip only names the language, and a block with none has no chip.

### The format bar

Selecting text in a paragraph, heading, item, quote or table cell shows a bar over it, its groups parted by thin
lines. In a cell it leaves out Text style and List, since a cell can't be a heading, a quote or a list item; Comment
comments the words selected in the cell. A header cell takes Bold too, which writes `**` though the header is drawn
bold already, and the button shows pressed only once the marks are there.

| Button | What it does |
|---|---|
| Comment | A [comment](#comments) on the selection, as Cmd+Alt+M |
| Text style ▾ | A menu: Text, Heading 1, Heading 2, Heading 3 and Quote, the block's style checked. A pick turns the block into it. The button shows the block's style |
| Bold, Italic, Underline, Strikethrough, Code | What their keys do. A button shows pressed, in the accent colour, when every letter of the selection has its mark |
| Colour ▾ | A menu: Text (Default, Red, Yellow, Green, Teal, Purple) and Highlight (No highlight, Yellow), each with a swatch in the colour it draws in. The selection's colour and highlight are checked when all of it has the same one. A pick gives the whole selection that colour, takes it off (Default), or puts the highlight on or off. The button's icon takes the selection's colour, and its background the highlight |
| List ▾ | A menu: Bulleted list, Numbered list and To-do list. A pick turns the block into an item of that list, written with one space after its marker (`- [ ] `), the item's other lines and sub-items moving with its text; the checked one, the list the block is in, turns it back into text. The button shows the block's list, pressed in one |
| Link | What Cmd+K does: the [address box](#links) |

A menu opens under its button and closes on a second press of it, a pick, Escape or a press elsewhere; one menu
shows at a time. Each pick is one Cmd+Z, the same text stays selected and the bar stays over it. The field keeps the
keyboard throughout. In a pane too narrow for the bar it wraps onto more rows.

### Links

A link shows only its text, in the link colour; its brackets and address stay in the file. A click on a link selects
all of it and shows a popover over the row you clicked, its left edge at the link's start (under the row at the top of
the pane), in place of the format bar: the address, shortened in the middle when long (the whole one in its tooltip),
then four buttons. It stays with its row as the page scrolls.

| Button | What it does |
|---|---|
| Open | Opens the link, as Cmd+click does |
| Copy | Puts the address on the clipboard; the button shows a check |
| Edit | Turns the popover into the address box, holding the address |
| Remove | Takes the link off: its text stays, selected, without the link |

A second click on the link puts the caret in its text to edit it; the popover stays while the caret is in the link and
goes when it leaves, on Escape or on a click elsewhere. A drag over the link's text, or a selection with the keyboard,
shows the format bar instead.

The **address box** is a one-line field in the popover's place, its address selected so typing replaces it. Enter
applies it and the popover comes back showing it; Escape goes back to the popover, changing nothing; Enter on an empty
box takes the link off. Cmd+K and the bar's Link button open the same box for a new link (Escape then closes it, and
Enter on an empty box does nothing). A web host typed without its scheme (`google.com`, `www.x.org/a`) gets `https://`;
`mailto:` and other schemes, `#anchors` and paths to files (`other.md`, `notes/plan.md`) are written as typed. An
address with spaces or a parenthesis out of its pair is written in `<…>`. Each change is one Cmd+Z, which brings the
link and its selection back.

Links in a table's cell work the same way, the popover over the cell's text. A `|` in an address, a title or a link's
text written there is written `\|` (a bare one would end the cell), which the table reads as `|`; a link whose text is
an address holding one is written as an inline link with a backslash before the `:` of its text
(`[https\://a.org/x\|y](https://a.org/x\|y)`), since an address written bare or as an autolink would show the
backslash. Commented text in a cell takes the caret when clicked, as plain text does.

A reference link (`[text][label]`, `[label]`) shows its definition's address; Edit gives that one link an inline
address of its own and leaves the definition. An autolink (`<https://…>`) or an address written bare shows its address
as its text, so Edit changes both and keeps its form (as an inline link when the new address can't be one, a path for
instance). Remove leaves such an address as plain text, with a backslash before its `:` (or the `.` after `www`, or
its `@`) so it is not linked again: `https\://example.com`.

### Comments

Comments are written into the file as [CriticMarkup](https://criticmarkup.com), so an agent reading the file sees each
one next to the text it is about, with the time it was written:

```
The release {==ships on Friday==}{>>2026-11-16 20:51 | too early? QA needs a day<<} and the docs follow on Monday.
A comment at a point{>>check the date<<} marks no text.
```

The time is the local date and time, 24-hour (`YYYY-MM-DD HH:MM`), then ` | ` and the comment. The editor writes it on
every new comment and keeps it when the comment is edited. A person or an agent writing a comment by hand can use the
same form, or leave the time out: such a comment's card says "Comment" where the time would be (comments written
before the editor stored times are like that). Only the comment's text is ever shown, never the time as written.

- **In the margin.** When the file has comments and the pane is wide enough (836 px: a page column of at least 520 px
  and a column of cards 260 px wide), the page and the cards are centered together, the page narrower than its usual
  780 px when it must be. Each comment shows as a card beside its text, level with the row where its marked text
  starts (a comment at a point, level with the point): when it was written (the hour today, the day this year, the day
  and year before that) and the comment, cut to three lines. Cards that would overlap go down in order, a little
  apart, and they scroll with the page. The page makes room when the file gets its first comment and gives it back
  when it loses its last.
- **The active comment.** A click on a card, or on commented text, makes its comment active: all of its text is
  selected (the keyboard stays in the text), its highlight turns a deeper ochre, and its card stands out with an ochre
  border, showing the whole comment and two buttons: Edit (pencil) and Resolve (✓). Escape, a click elsewhere or moving
  the caret out of the comment ends it. A
  link inside commented text takes a click on it; the comment's card or the rest of its text picks the comment.
- **Editing in place.** Edit, or a click on a card's text, turns it into a field holding the comment, the caret at its end,
  growing with it. Enter saves it, keeping its time, as one undo step; Escape leaves it as it was; Enter on an emptied
  comment resolves it.
- **A new comment.** Select text in a paragraph, heading, list item, quote or table cell you are editing and press
  Cmd+Alt+M, or Comment on the format bar: the selection keeps a highlight and a new card opens beside it, "Add a
  comment…". Enter writes the comment with the time; Escape, or Enter with nothing typed, drops it and the selection is
  back. With nothing selected the comment goes at the caret. Spaces at the ends of the selection stay outside it.
  Saving is one undo step, and the caret lands after the comment.
- **Resolve** takes the comment and its marks off; the marked text stays, selected. It is one undo step, whose undo
  brings the comment back with its time.
- **Narrower panes**, and a file with no comment yet, have no margin. A new comment is written in a small box over the
  selection (over a code block, diagram or table, its top edge; over a picture, in its menu's place), with the time
  too. A count at the right of a block's first row says how many comments it holds, also while the block is being edited; a click on it opens a card listing
  them: the marked text, the time, the comment, and **Edit** (the block opens with the marked text selected and the
  box holds the comment) and **Resolve**. A click on
  commented text shows that comment's card over it, with Edit and Resolve; Edit, or a click on the card's text, opens
  the box to edit it. A file that can't be edited shows its cards without Resolve or Edit. The footer counts the file's comments.
- **On code blocks, diagrams and tables.** With the pointer over a code block or a table, a Comment button shows:
  left of a code block's language chip, and just right of a table's grid at its top (also while you edit the block, and on a
  diagram's source). A diagram drawn as a frame has its own, left of its zoom buttons. Press it, or press Cmd+Alt+M
  while you edit the block or with it selected as a block: a new card opens beside the block, after its comments, and
  the block gets a 2 px frame in the highlight colour while you write. Enter writes the comment with the time; Escape,
  a click elsewhere or Enter with nothing typed writes nothing; either way the keyboard goes back where it was (the
  block you were editing keeps its caret). Undo takes the comment out again and opens nothing. Without a margin the
  comment is written in the small box over the block's top edge, and a file's first comment makes room for the margin
  afterwards. When the block's top is off the pane, the page scrolls to show the card or box, and back to the caret of
  the block you were editing after. The comments are kept in a paragraph of their own right after the block: point
  comments and nothing else, one per line, a blank line between the block and them (a table needs it: a line right
  under a table is another row). A person or an agent adds one by writing it in that form:

  ````
  ```js
  for (const x of xs) work(x);
  ```

  {>>2026-11-17 09:00 | why this loop?<<}
  {>>2026-11-17 09:05 | could be a map<<}
  ````

  Reading never draws that paragraph (the Markdown view shows it as written): its comments are cards level with the
  block's top, in the order they are written, stacked with the cards around them, and the arrows, a click or Backspace
  go from the block straight to the block after them. A click on such a card makes its comment active: the card stands
  out as above and the block gets a 2 px frame in the deeper ochre. Nothing opens; a block being edited elsewhere stops
  being edited, the block itself stays edited. Escape or a click elsewhere ends it. Edit, or a click on a card's text,
  edits the comment in place (Enter saves it with its time, Escape leaves it); Resolve takes its line out,
  and the last one takes the paragraph with it. Each is one undo step, and undo opens no block. The block and its
  comments go together: a block written after it goes after them, Option+Up and Down move them with it, and a block
  selection, a cut or Backspace in an empty code block that removes the block removes them too. A paragraph holding
  anything besides point comments (a word, a highlight) is ordinary text, with its 💬. A block turned into another kind leaves
  the paragraph where it is, as ordinary text; a code block given the Mermaid language keeps its comments. In a narrow
  pane the block shows their count at its top (left of a code block's language chip, its Comment button left of the
  count), and its card's Edit opens the comment box over the block; the frame goes when the box closes.
- **In table cells.** Text in a cell takes a comment as text in a paragraph does: select words in the cell you are
  editing, or leave the caret where the comment goes, and press Cmd+Alt+M or Comment on the format bar. The new card
  opens level with the cell's row (in a narrow pane the small box floats over the words), and Enter writes the comment
  in the cell, around the words, with the time: one undo step, whose undo and redo put the caret back in the cell. An
  empty cell takes a point comment. Every `|` in a cell's comment, the time's separator too, is written `\|`, since a
  bare `|` would end the cell (a `\` right before a `|` is doubled):

  ```
  | Name  | Size                                                   |
  |-------|--------------------------------------------------------|
  | apple | {==12==}{>>2026-11-17 09:00 \| too big for one row?<<} |
  | pear  | {>>2026-11-17 09:05 \| fill this in<<}                 |
  ```

  A point comment alone in a cell is that empty cell's comment. Reading highlights the commented text in the cell (a
  point comment as a highlighted 💬) and leaves the comment out, also while you type in the cell, as in a paragraph;
  the Markdown view shows it as written. Each comment's card sits beside the row holding it, after the table's own
  cards, also while you type in one of its cells; a comment you type into a cell gets its card, and is counted, as you
  type it, and one you delete loses them. A click on the card makes it active: the card stands out and the
  cell's commented text turns the deeper ochre (no frame on the table). Edit and Resolve work as on any card: Edit keeps
  the time and writes the `|` escaped again, Resolve takes the marks and the comment off and leaves the cell's text.
  Each is one undo step, and undo opens nothing. In a narrow pane the table's count counts its cells' comments with its
  own, and its card lists its own first, then each cell's under that cell's text as Reading shows it. Any CriticMarkup
  in a table reads this way, written from the page or by hand or by an agent in the form above: several comments in
  one cell, or one on part of a cell's text. The table's Comment button, and Cmd+Alt+M with the table selected as a
  block, comment the whole table.
- **On pictures.** A picture's menu (see [Pictures](#pictures)) has a Comment button first, and Cmd+Alt+M with a
  picture picked does the same: a new card opens beside the picture, level with its top, and the picture gets a 2 px
  frame in the highlight colour while you write, its menu staying. Enter writes the comment with the time; Escape or
  Enter with nothing typed writes nothing. Either way the picture stays picked; a click elsewhere writes nothing and
  lets the picture go. Without a margin the comment is written in a small box in the menu's place, and Escape there
  goes back to the menu. A picture holds one comment: on a picture that has one, Comment and Cmd+Alt+M open it for
  editing. The comment is written around the picture's markdown (a linked picture's whole), so a person or an agent
  adds one by writing:

  ```
  {==![a chart](images/chart.png)==}{>>2026-11-17 09:00 | the y axis needs a unit<<}
  ```

  A paragraph of pictures stays one with any of its pictures written so: one comment right after each, and nothing
  besides the pictures (a word, or a second comment after one, makes it text). `{==![a](a.png)==}` alone is a picture
  with a highlight: framed, with no card. Reading frames a commented picture in the highlight colour on its edge, so
  nothing moves, and shows its comment as a card level with the picture's top, in the order the pictures are written.
  A click on the card makes it active (the card stands out, the frame turns the deeper ochre) and lets a picked picture
  go; a click on a commented picture picks it, its ring outside the frame, and makes its comment active too. Escape, a
  click elsewhere or picking another picture ends it. Edit and Resolve work as on any card (Resolve takes the marks and
  the comment off and leaves the picture), each one undo step whose undo picks the picture. Change picture and Alt
  text rewrite only the picture inside the marks; Delete picture and Cmd+X take the comment with it. In a narrow pane a
  paragraph of pictures shows its comments' count at its top, its card names each picture by its alt text, else its
  file's name, and Edit opens the box over that picture; a click on a commented picture shows its menu only. A picture
  inside a line of text is commented as text is: its menu's Comment writes an ordinary comment around the picture, its
  card level with the picture's row, and a click on the picture still picks the picture; its comment is reached from
  its card.
- **Reading** highlights the marked text in a muted ochre as light as the page (dark brown on a dark theme, whatever
  its tint, soft beige on a light one), the colour `<mark>` highlights get too, its formatting still drawn, and leaves out the marks
  and the comment; a comment at a point shows as a highlighted 💬. A highlight with no comment (`{==text==}`) is
  highlighted too. The block being edited looks the same: the marks and the comment stay hidden.
- **Rules:** a comment is one line (line breaks typed into it become spaces, and `<<}` in it is written `<< }` so it
  can't end the comment early). It stays within one paragraph and never goes inside inline code, where CriticMarkup is
  plain text. A selection that would cut through or hold another comment, or
  reach into code, is refused with a notice; comments don't nest. CriticMarkup's suggestions (`{++ ++}`, `{-- --}`,
  `{~~ ~> ~~}`) are shown as written.

### Slash menu

Type `/` at the start of a block or after a space for a menu of block types: Text, Heading 1-3, Bulleted, Numbered
and To-do list, Quote, Code block, Mermaid diagram, Image, Table and Divider. Typing on narrows it (`/h2`, `/todo`,
`/img`, `/mer`); Up and Down move the highlight, Enter, Tab or a click picks it, and Escape closes it and keeps what
you typed. A text style changes the block you are in and keeps its words; the others add a block where the slash was
(a table with "Column 1" selected, a diagram with a starter flowchart), or take the block's place when it held nothing
else. Image opens the macOS file dialog: choose one picture or several, and they are written as one paragraph where the
slash was, with the caret in a new paragraph below (see [Pictures](#pictures)); Cancel writes nothing. Where the dialog
can't run (no `osascript`, so not on macOS), Image writes an empty picture, picks it and opens its address box: type an
address or a path and press Enter, and the picture is drawn; Escape leaves it empty. Cmd+Z right after a pick gives
back the `/h2` you typed, and a second Cmd+Z removes it; after the dialog one Cmd+Z removes the pictures and leaves the
copies. A pick writes the same markdown as typing it. There is no menu in code, tables or diagram source, where a slash
is text.

### Diagrams

Fenced blocks tagged `mermaid` are drawn as pictures in Reading, in Mermaid's dark `redux-dark-color` theme, whatever
the Herdr theme. Herdr can't
draw mermaid itself, so `tools/mermaid` holds a small renderer: mermaid-cli 12.2.0 driving a headless Chrome, set up
by `install.sh`. Without it the footer says "Diagrams need the mermaid renderer: run install.sh" and a diagram shows as
a code block; without Node.js it says "Diagrams need Node.js".

Each diagram is drawn once per text and renderer version, and the picture is kept in
`~/.config/herdr-app/data/potion/diagrams/` (`.mmd` source, `.png`, `.json` result; the renderer deletes
entries older than 45 days, and the folder can be emptied by hand at any time). The diagrams of a document are drawn
together, one Chrome start per batch. A diagram with a syntax error shows mermaid's message in its place, over the
last good picture if there was one.

A diagram sits in a frame, on a dark dotted canvas (`#020817`). A wide one leaves the text column and takes the pane's
width, less 32 px on each side; a tall one is at most 70 % of the pane's height (and at least 120 px). It opens at a size you can read: all of it when that is 75 % or more, else its full width, but
never under 75 % or over 100 % (mermaid's own size).

- **Move it:** drag it, or swipe sideways over it. Scrolling up or down over a diagram taller than its frame goes
  through it: the page brings the frame fully into view, the picture scrolls to its end, then the page goes on.
- **Zoom:** Cmd+scroll (or Ctrl+scroll) over it zooms around the pointer, from the whole diagram up to 200 %. With
  the pointer over the frame, `− % +` shows at its top right: − and + step the zoom, and the percentage takes the
  frame back to where it opened. Left of it a Comment button writes a [comment](#comments) on the diagram.
- **Edit it:** double-click it to open its source.
- Each frame keeps its view while you edit elsewhere, switch the theme or open its source.

### Pictures

A paragraph made only of images is drawn as pictures in Reading: `![alt](address)`, one or several, on one line or on
several. A linked image, `[![alt](address)](https://…)`, counts too, so the row of badges at the top of a README is
drawn, and so does a picture with a [comment](#comments) written around it. An image inside a line of text, an HTML
`<img>` and a reference-style image (`![alt][ref]`) show as a picture icon and the alt text, and a click picks them
too (see **Pictures in text** below).

- **Adding pictures:** pick them or drop them, in a note on this computer that you can edit. **Image** in the
  [slash menu](#slash-menu) opens the macOS file dialog, which offers PNG, JPEG, GIF, WebP, BMP and SVG files (not
  HEIC) and lets you choose several; it stays open as long as you need, and closing the pane closes it. The dialog
  opens in the folder the last picture came from, else on the Desktop, where macOS saves screenshots (your home
  folder when there is no Desktop). Image files dragged from Finder onto the page are added the same way, below the
  block the pointer was last over, else below the block you are editing, else at the end; any other file is ignored,
  and a drop with no picture says so. In a note on another machine a picture can't be copied there yet: Image writes
  an empty picture with its address box open, Change picture opens that box, and a drop says it can't be dropped
  there.
  A picture already in the note's folder or below it is linked where it is, as `a.png` or `img/a.png`. Any other is
  copied into an `images/` folder beside the note, made when needed, and linked as `images/<name>`. The copy's name is
  the original's with each run of whitespace turned into `-` (macOS puts a narrow no-break space in screenshot names);
  when `images/` already holds that name with other bytes the copy is numbered `-2`, `-3`…, and with the same bytes
  that file is linked and nothing is copied. The alt text is the file's name without its extension. An address with a
  space is written in `<…>`; `(`, `)`, `%`, `#` and `?` in a name are written as `%28`, `%29`, `%25`, `%23` and `%3F`.
  A copy that fails is left out, and a notice names it with the reason. Cmd+Z removes the pictures you added and
  leaves the copies.
- **Addresses:** a path relative to the markdown file, an absolute path or a `file://` address, an `https://`
  address, and `data:image/…` (base64 or percent-encoded). `http://` and every other scheme are never fetched: they
  show an error box. Web pictures are downloaded with `curl` when the file opens (https only, redirects too, 10 MB at
  most, 20 s). In a file on another machine a path is read on that machine, and the picture is shown as one here is.
- **Formats:** PNG, JPEG, GIF, WebP, BMP and SVG, told by the file's bytes, not its name. A file over 25 MB or a
  picture over 50 megapixels shows an error box.
- **Size:** a picture keeps its own size, shrunk to the width of the text when it is wider, never enlarged. Pictures
  that fit sit side by side and the rest wrap to the next row, so badges make a row and screenshots stack.
- **Picking:** a click on a picture picks it: a ring in the accent colour goes around it and its menu shows over it
  (under it at the top of the pane), and its markdown never shows. A double-click or a right-click does the same, and a
  picture still loading or one that can't be shown is picked too. A click elsewhere, Escape or the Markdown view lets
  it go. The arrow keys into a paragraph of pictures, Backspace at the start of the paragraph under it, Delete at the
  end of the one over it and an undo that lands in it pick a picture there instead of showing its source; the Markdown
  view still shows the source.
- **The menu** shows the picture's address as written in the file (cut in the middle when long, all of it in its
  tooltip) and these buttons:
  - **Comment:** a comment on the picture, or its own when it has one (see [Comments](#comments), on pictures).
  - **Change picture:** the macOS file dialog for one picture, opened in the picture's folder (where Image opens it
    for a web picture). The file you choose takes the picture's place, linked where it is or copied into `images/` as
    Image does; the alt text, title and link stay, except an alt text that was the old file's name, which becomes the
    new one's. While a dialog is open, Change picture and Image do nothing; if the picture changed meanwhile, nothing is
    replaced and a notice says so. Without `osascript` it opens the address box instead: Enter writes the address you
    typed, in `<…>` when it holds a space and with `(` and `)` as `%28` and `%29`. In a path, `#`, `?` and a `%` that
    starts no `%XX` escape are written as `%23`, `%3F` and `%25` too; a web address keeps them.
  - **Alt text:** the menu becomes a box holding the alt text. Enter writes what you typed, escaped so that it reads
    back exactly so (`*`, `_`, brackets and backticks too); Escape goes back to the menu, and a click outside closes
    both, writing nothing.
  - **Copy address:** a file's full path, so it pastes into Finder or a terminal; any other address as written. The
    button shows a check until the menu closes.
  - **Open picture:** the file in your default app, a web picture in the browser; a `data:` picture has no file to open,
    and a file on another machine can't be opened here.
  - **Open link**, on a linked picture: follows its link.
  - **Delete picture:** removes the picture (a linked one with its link, a commented one with its comment), its whole
    line when it stood alone on one, and the paragraph when it was the only one. The picture before it is picked, else
    the one after it.

  Each change is one Cmd+Z, which brings the picture back picked.
- **Keys** while a picture is picked: Backspace or Delete deletes it, Enter starts a new paragraph below the pictures,
  Left and Right pick the picture before or after it and leave the paragraph at its ends, Up and Down leave it at
  once, Escape lets it go, Cmd+Alt+M comments it. Cmd+C copies its markdown as the file writes it (`![alt](address)`,
  with its link around it when it has one, and its comment) and Cmd+X cuts it as Delete does; pasted into a line of
  text it is a picture there, and pasted alone into a new paragraph it makes a paragraph of pictures. Page Up, Page Down, space, Home and End scroll and keep it
  picked; other keys do nothing.
- **Pictures in text:** a click on the icon or the alt text of a picture inside a line of text picks it: the whole
  picture is selected (its markdown never shows) and the same menu shows over it, where you clicked. A second click
  puts the caret in its alt text, to type there; a right-click picks it too. Inside a link the picture is picked and
  its menu has Open link; Cmd+click opens the link. Change picture and Alt text work as above; a reference-style
  picture is written inline for that picture alone when its address changes, or its alt text when that is its label
  (`![cat]`), and its definition stays. Delete picture removes it (a link holding only it too) and one of the spaces
  around it, so `see ![a](a.png) here` becomes `see here`. An HTML `<img>` tag's menu has no Change or Alt text:
  Copy address, Open picture, Delete picture, and Open link when a link holds it. With a picture picked, Backspace or Delete removes it as Delete picture does, typing
  replaces it with what you type, Escape closes the menu, and Cmd+C and Cmd+X copy or cut its markdown (a
  reference-style picture is copied inline). Each change is one Cmd+Z, which selects the picture again.
- **Linked pictures:** a click picks one like any other picture; Cmd+click opens its link, also in a file you can't
  edit.
- **Files you can't edit** (read-only): a click picks a picture, and its menu has Copy address,
  Open picture and Open link only.
- **Updates:** when the folder watcher reports a picture's file, the page reads it again and swaps the new picture in
  when it is loaded, so a picture an agent writes after the markdown appears without reopening. Where the folder
  isn't watched (your home folder, `/`, a file on another machine) pictures are read when they are first drawn and
  not again.
- **Errors:** a picture that can't be shown is a box with its name and the reason: not found, not a picture, too big,
  the download failed. A box says Loading picture… while one loads.
- **Cache:** every picture is copied into `~/.config/herdr-app/data/potion/images/` under a name made
  from its bytes, because Herdr draws only pictures from its app folder. Once each time Herdr starts, files there
  older than 45 days are deleted, and the folder can be emptied by hand at any time.

### Shared state

Besides the file itself, the mod keeps in Herdr's shared state which pane shows which file, the 30 most recent files,
each file's last state (Reading or Markdown, under its machine and path, so a file on another machine has its own)
and the folder the last picture came from.

Another mod that opens a Markdown file at a line hands a new pane `{ file, machine, line }` as its props (`line` is
1-based and left out when there is none). A pane that already shows the file has no props to take, so the opener focuses
it and sets `potion.goto` to `{ pane, line, n }`, with `n` one more than the last request's: the pane whose id it names
goes to the line on its next draw, once per `n`. A request made before the pane's copy started is not taken.
