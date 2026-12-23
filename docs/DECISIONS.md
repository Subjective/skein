# Skein: decisions

The code map and the decisions behind it. Keyboard rules are in [VIM-MODEL.md](VIM-MODEL.md).

## The app (`src/`)

| Path | Holds |
|---|---|
| `src/shared/api.ts` | The only contract between renderer and main: `SkeinApi` (request / response) and `SkeinEvent` (pushes). The preload builds `window.skein` from it. Replacing Electron (Tauri fallback) means reimplementing this transport only. |
| `src/shared/types.ts` | Machine, ThreadMeta, ThreadEvent (normalized chat events), Settings |
| `src/main/` | Electron shell only: window, our own menu (G3), IPC wiring. `services.ts` implements `SkeinApi` over `src/core`. |
| `src/core/` | Node-only, no Electron: `store` (node:sqlite metadata), `machines` (local + SSH probe), `exec` (local spawn / system ssh with ControlMaster), `pty` (node-pty), `discover` (sessions the harnesses list), `threads`, `files`, `git`, `images` (inbox), `forward` (ssh port forwards for Browser tabs), `chat` (the seam for the chat drivers) |
| `src/renderer/src/input/` | The input layer: `keys` (one key name form), `platform` (per-OS keys, `kb()`), `keymap` (commands, default bindings, vimrc), `dispatcher` (the single keydown handler), `vimtext` (the Vim engine for fields), `surfaces` (who owns the keyboard), `readerkeys` (counts and search matching every reader shares, pure), `linereader` (the keys of a reader over plain lines: terminal scrollback, a background process's output), `register` (the one unnamed register, clipboard fallback) |
| `src/renderer/src/state/` | `store` (one mutable state + version), `layout` (pane tree, pure), `actions` (what commands do) |
| `src/renderer/src/ui/` | The component library: `primitives` (Icon, IconButton, Button, Chip, Seg, Dot, Spinner, Kbd, Switch), `Menu` (every list; its search field runs `vimtext` in NORMAL), `Dialog`, `VimField` (the small editable fields: menu search, dialogs), `editor/` (the code editor: `CodeEditor` is CodeMirror 6 + `@replit/codemirror-vim` + Lezer grammars from `@codemirror/language-data`, styled only from tokens in `theme`; `vim` ties CodeMirror's Vim to the app's register, clipboard and status-bar mode; `route` decides Skein's NORMAL keys vs Vim's, see VIM-MODEL rule 23; `markdown` is a Markdown file's live preview, the same editor with the Markdown drawn as it reads (`mdtable`: its tables, edited as tables); `CodeField` is the same editor as a field, for every composer and the edit box: it grows with its text, enter sends, esc / k / j leave it, quotes are chips), `search` (the `/` `?` prompt and `n` / `N` for every reader), `motion` (animation tokens), `icons` |
| `src/renderer/src/shell/` | App frame: Sidebar, Workspace (panes, tabs, popups), StatusBar, Launcher (new tab), overlays (palette, : line, settings, keyboard sheet), commands |
| `src/renderer/src/views/` | `terminal/` (xterm.js with WebGL and image addons, scrollback reader, image paste, Claude handoff), `chat/`, `tools/` |
| `build/`, `resources/icon.png` | The app icon (the drawn knot). electron-builder reads `build/icon.png` (macOS) and `build/icon.ico` (Windows); the window uses `resources/icon.png` on Windows and Linux. `build/icon-source/` holds the SVG sources: the full icon and the one-color knot, large and small (16 to 32px), as layers for Icon Composer. |
| `src/renderer/src/styles/` | `skein.css` is the source of the look. `app.css` adds only what the real app needs. |

Rules for new UI: use the `ui/` components (never hand-written buttons or menus), give the surface a kind
(field, reader, list, terminal) and register it with `input/surfaces`, add commands to `keymap.ts` COMMANDS
and run them through `shell/commands.ts`, so the keyboard sheet, the vimrc and the : line all see them.


### Decisions made during the build (2026-11-20)

- Metadata store is `node:sqlite` (built into Electron's Node), so there is no native database module to compile.
- node-pty 1.1 ships prebuilt binaries for Windows and macOS, so Windows needs no Visual Studio Build Tools.
- Threads open in the chat view by default (Settings > General switches to the terminal). Claude Code: chat drives
  through the Agent SDK; showing the terminal hands the session over. Codex: both views attach to one app-server.
- Claude Code threads get their session id up front (`--session-id`), and the terminal resumes it if the
  transcript exists, so a thread knows its session before the first turn.
- A new thread's first prompt is passed on the TUI's command line.
- Code and messages are edited in CodeMirror 6 with `@replit/codemirror-vim`: the open file (`CodeEditor`) and every
  composer, the edit box included (`CodeField`). The dispatcher keeps priority; the editor reads every other key from
  the DOM event (a surface may answer `'native'`), so IME, keyboard layouts and Vim's own insert-mode keys work as
  CodeMirror intends. A quote in a composer is a chip: an atomic range, and a change that touches it takes it whole.
  A composer draws inline Markdown (code, bold, italics, links) and quote lines rendered, Obsidian style (owner,
  2026-12-03): a span's marks show while the cursor touches it (a quote's `>` on its line), so Vim acts on the text
  as typed and the text sent is that Markdown. Since 2026-12-09 (owner) `#` headings and lists draw too: a bullet, a
  number or a task box (a click ticks it) in place of the marker, which shows as typed while the cursor touches it,
  and wrapped lines hang under the item's text. `shift-enter` on an item starts the next (the next number) and on an
  empty item ends the list; `enter` always sends (owner, 2026-12-10); NORMAL `o` on an item opens the next. Fences, tables and Setext headings stay
  raw (`markdown` inlinePreview).
  `vimtext` / `VimField` remain for the small fields (menu search, dialogs).
- Markdown images (`![alt](src)`) draw in a file's Preview and in replies (owner, 2026-12-03). `ui/images` reads a path
  from the file's or thread's machine (SSH too): relative to the file's folder (a leading `/` is the project, as for
  links) or the thread's folder; web addresses load as they are. In the Preview the image replaces its syntax; on the
  cursor's line the syntax shows and the image stays after it. In a reply it is a picture row (`.m-pic`). A click or
  enter opens the Lightbox; one that can't be read is its alt text (Preview) or a link (reply).
- Mermaid fences (```` ```mermaid ````) draw as diagrams in replies and the Preview (owner, 2026-12-04). `ui/mermaid`
  loads the library on the first diagram, draws in the theme's tokens (redrawn when the theme changes) and keeps each
  drawing for the session. In a reply the diagram sits in a code block's box with Show code and Copy code; to the
  reader it is a row (`enter` opens it large, `g p` shows its code and back, `y` copies it). A fence still streaming,
  or one that can't be drawn, is code (the latter with the parser's reason). In the Preview it replaces its fence;
  with the cursor in it the source shows and the diagram draws live under it.
- A table in the Preview stays a table while it is edited, Obsidian style (owner, 2026-12-07; `editor/mdtable`). Its
  cells are the file's own text with the pipes, padding and `|---|` row hidden, so Vim works on a cell's text and the
  file is never reformatted. The cursor never rests on hidden text (h l w b cross into the next cell), `j` / `k` keep
  the column, typing `tab` / `enter` go to the next cell / row (adding one past the end), `o` / `O` add a row, and the
  editor's menu inserts and deletes rows and columns. The raw table is the Source view's.
- Table columns don't get skinny (owner, 2026-12-21): titles and short cells keep one line, longer cells a minimum width,
  and a table that doesn't fit scrolls sideways: in its own box in a reply, with the page in the Preview.
- Existing sessions and their titles come from the harnesses: Claude Code's `listSessions()` (its /rename title, else
  its generated title, else a prompt) and Codex's `thread/list` (the thread's name, else its preview). On SSH machines
  Codex is asked the same way; Claude Code's transcripts are read there (head and tail), since the SDK can't reach them.
  A harness title replaces Skein's until you rename the thread in Skein.
- Terminal copy and paste on Windows follow Windows Terminal: `ctrl-c` copies when text is selected (otherwise
  it goes to the program), `ctrl-v` and `ctrl-shift-v` paste. Every paste checks the clipboard for an image first,
  so `ctrl-v` with a screenshot pastes its inbox path (G14) the same way locally and over SSH.
- Mouse and focus reports must never reach a program as typed text. Skein's remote tmux waits 50 ms for the rest
  of an escape sequence (escape-time; at 0 a report split over ssh was typed as text). When a program exits or its
  link drops, the view turns mouse, focus and paste reporting off, so nothing is typed into the next reader.
  Wheel and hover reports to a program that asked for the mouse are paced by its redraws (`terminal/mouse.ts`):
  a few in flight at a time, so a flick never piles up behind a slow redraw or an ssh round trip.
- A TUI's terminal title drives the thread: a spinner glyph means running, the rest becomes the title.
  The bell, OSC 9 and OSC 777 mark the thread as waiting and post a desktop notification when it isn't on screen.
- File search (`mod-p`) searches the focused tab's folder with `git ls-files` (a capped walk outside a repo).
- Dragging a tab: onto a tab bar moves it, onto a pane's edge splits, outside every pane pops it out.
- Moving a thread (`m` in the sidebar, or drag its row onto a project or a machine heading) is built in
  `src/core/move.ts` and `shell/move.tsx`. Idle threads only: a running one, or one waiting on you, is refused with
  the reason (it does not wait for the turn), and so are an offline machine and one without the harness CLI. The
  chat driver lets go and the thread's terminals close first, then reopen at the new place. Claude Code: the
  transcript (and its `<id>/` folder) is copied into `~/.claude/projects/<slug of the new folder>/`, on the same
  machine too, because the CLI only resumes transcripts of its cwd's project. Codex: nothing is copied on the same
  machine (each turn sends the thread's cwd); another machine gets the rollout at the same `sessions/YYYY/MM/DD/`
  path. Across machines, files go over SSH (text through `core/files`, folders as a tar stream). Originals are
  never deleted or archived, and code does not move (conversation only). The toast's Undo moves it back.
- **Browser tab: an Electron `<webview>`**, not a WebContentsView managed from main. A webview is a DOM element, so
  it follows splits, popups, zoom and hidden tabs with no bounds syncing, and menus and dialogs draw over it. It is
  locked down in main: `will-attach-webview` drops any preload, turns Node off, sandboxes the page, forces its own
  session (`persist:skein-browser`, which grants no permissions but clipboard write and fullscreen) and refuses
  anything but http(s); the page's navigations and redirects stay on http(s) and its new windows open in the
  system browser. The renderer's CSP is unchanged (a webview is not a frame to it); dev:web adds `frame-src`
  for its `<iframe>` stand-in. Moving the tab to another pane re-creates the page (a webview reloads when it is
  re-parented); switching tabs only hides it.
- **Hidden tabs stay mounted but hold still** (2026-12-07): a terminal keeps its host and a chat its scroll, but a
  tab that isn't showing is not drawn again on state or chat changes (`Keep` in `shell/Workspace.tsx`, `Shown` in
  `state/store.ts`). It catches up when it shows. Typing in one chat costs the same with 1 or 25 tabs open.
- **The last 4 workspaces stay mounted too** (2026-12-23): going back to one rebuilds nothing (a chat keeps its scroll, a
  browser page its load). They are hidden and hold still as hidden tabs do. Code that looks for "the" focused pane in the
  document starts from `.desk.on`, the workspace on screen.
- **`::selection` and `::highlight()` are set on `:root` or a container** (2026-12-23) and inherit. Written for every element
  (`::highlight(x)`, `.rd ::selection`) they were three quarters of the cost of every restyle.
- **Browser keys** follow a terminal (VIM-MODEL rule 11): `i` / `gi` / a click give the page the keys (TERMINAL),
  `esc` takes them back. Keys pressed in a page never reach the window, so the renderer sends main the list it
  keeps (esc, the leader, the terminal's global keys, mod-l) and main's `before-input-event` hands those back
  as `browser.key` events, which go through the one dispatcher. mod-l on a Browser tab edits the address
  instead of quoting a selection.
- **HTML preview: the Browser tab's webview, on `skein-page://`** (core/pages.ts, views/tools/HtmlView.tsx). Scripts
  run, so the page lives where Skein can't be reached: its own session (`skein-page`, no permissions), no preload,
  sandboxed; main attaches it only with that partition. Each project gets a token, and main serves
  `skein-page://<token>/<path>` from the file's machine (SSH too), the HTML itself being the file view's text
  (unsaved edits). The page loads the project the way a page from disk does but can't read it: XHR is refused (the
  scheme has no fetch), every file has its extension's type with nosniff, only pages and SVGs load into frames, and
  paths can't leave the project. Links to the web open the system browser. dev:web serves the same from
  scripts/dev-pages.mjs into a sandboxed iframe (`allow-scripts`, never `allow-same-origin`). Keys as a Browser tab.
- **Excalidraw: the official editor, lazy** (views/tools/drawing.tsx, loaded with its library on the first drawing).
  Not Vim-first (Josh, 2026-12-06): a click or `i` gives it the keys as a terminal; `esc` cancels in Excalidraw and,
  with nothing left to cancel, returns to NORMAL. Edits go to the file's unsaved text (settled after 200 ms), so
  save, the close prompt, SSH and Source are the file view's own; undoing back to the drawing as loaded is no edit.
  Trimmed: no open / save-as / theme switch / welcome / AI; Export image (PNG, SVG, clipboard) stays. It follows the
  theme, its UI uses Skein's tokens, and its dark-mode invert is set so the white page lands on `--bg`. Its fonts
  ship in the build (scripts/excalidraw-assets.mjs); its CDN fallback is dropped from each font face, since the CSP
  refuses it.
- **CSV and TSV: a grid over the file's text** (views/tools/csv.ts, SheetView.tsx; Josh, 2026-12-23). No library: a cell
  keeps where it is in the text, so an edit rewrites only that cell and the diff shows only that. Rows and columns off
  screen are not drawn. The first row is held in view when it reads as a header. The delimiter is found from the first lines.
- **Browser on an SSH machine**: localhost (and 127.0.0.1, ::1, 0.0.0.0) means that machine. Main forwards the
  port with `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<free port>:localhost:<port>` on a connection of its
  own (a ControlMaster would keep the forward after we let go), waits until the local port accepts, and the page
  loads from it while the address bar keeps the remote's address, with `<machine> → :<local port>` beside it.
  One forward per machine and port, kept until it dies or the app quits; a failure is a row with Retry.
- **Live follow and one writer** (2026-11-20, `core/tail.ts`, `core/follow.ts`): a thread's transcript is tailed and
  re-folded with the history parsers, and new or changed events go out as `chat` pushes with history's ids. This
  computer: watchers on `~/.claude/projects/*` and `~/.codex/sessions/Y/M/D` wake followers (a 3 s stat poll backs them
  up), for every known session written while Skein runs. SSH: one `tail -c +N -F` per file, only while a chat view
  shows it (`chat.follow`, 20 s grace). Writes during Skein's own driver turn are not pushed (the driver sends them);
  Skein's terminal writes are (the G4 mirror now updates live). Writes by anyone else set `ThreadMeta.external`: the
  thread shows running / idle from the transcript (end_turn, interrupt, task_complete; 10 min without writes is
  idle), so the blue dot follows, and the chat is read-only with Take over (`i` / `a` too); `chat.send` refuses
  meanwhile. It clears on Take over, when a Skein terminal opens it, or when no TUI for it runs any more (Linux:
  session id in the command line or same folder; macOS / Windows / SSH: id match or 30 quiet minutes).
- **Closing VIM-MODEL section 6** (2026-11-20; rules 18 and 19, section 4's Menu search field and Settings rows):
  - After `esc`, a menu's search field is a Field in NORMAL: it keeps the focus (read-only) and its block cursor, and runs
    `vimtext`. The list keeps `j` `k` `gg` `G` `enter` `q` (counts move the list: `3j`); everything else goes to the
    field. The menu owner's `keys` come first, so a folder field keeps `h` / `l` for out / in and the workspace list
    keeps `d`. Every popup with a search field opens in INSERT (VIM-MODEL rule 21); the model picker has a
    search field now, like the mockup's. `l` still picks in a menu without a search field.
  - Settings is two lists. The section list has the keys when it opens (`j` / `k` sections, `l` / `enter` / `tab`
    in); the rows take `h` / `l` as values (a switch counts: `h` off, `l` on), and `esc` / `shift-tab` / `h` on a
    row with no value go back. `J` / `K` (the old section keys) are gone; `H` / `L` do nothing in the dialog.
  - Readers share `input/readerkeys.ts` (Count, literal smart-case `findAll`, `nextHit` with wrap) and
    `ui/search.tsx` (`ReaderSearch`: the prompt is the shared Menu with prefix `/` or `?`, listing matches nearest
    first; `n` / `N`; esc clears). Each reader gives it its text as strings and its cursor as a position: the
    scrollback its buffer lines (matches drawn as xterm decorations, capped at 400), the chat reader its text nodes
    (CSS highlight `rsearch`), the file its lines (`.hit`), the diff its rows (`.hit` in code lines).
  - Changes: `/` now searches the diff like every reader; the tree's search moved to `f` (it was `/`).
  - The open file's `/` used to be a "find lines" menu with its own n / N; it is now the shared prompt, which still
    lists matching lines with their numbers.
  - One unnamed register for all fields (`input/register.ts`), filled by readers' yanks too; `p` with it empty puts
    the system clipboard. No `"+` or named registers. `vimtext` gained `NG` / `Ngg`, `3p`, and counts after an
    operator (`d2w`, `2d3w`); `r` followed by a digit replaces with that digit (it used to start a count).
- **Final polish pass** (2026-11-20, in the real app, both themes): a path under the machine's home reads `~/...`
  in the status bar and the folder chip, as the sidebar already did (stored paths stay absolute). Claude Code
  writes `gitBranch: "HEAD"` outside a repo, which is now no branch. File search outside a repo skips hidden
  folders (a home folder's `.cache` filled the list); hidden files still show. A failed Browser load names the
  cause in words and hides the engine's white page. The keyboard sheet flows in columns and lists reader keys
  (since replaced by the mockup's sheet, below).
- **Mockup parity pass, shell** (2026-11-20): the keyboard sheet, workspaces menu, `:` line, palette, pane search,
  Machines popover, Settings and toasts now follow the mockup (scenes `keys`, `workspaces`, `folders`, `cmdline`,
  `palette`, `tabs`, `machines`, `settings`). Decisions:
  - The sheet rebinds by writing `nnoremap` lines to the vimrc (VIM-MODEL rule 12); it uses the mockup's command
    names `q` and `workspace`, and `tabclose` / `workspaces` stay as aliases so older vimrc lines work.
  - Commands take arguments (`run('new linux ~/repo')`). File search is `:find` (was `:files`); `:files` opens the
    Files tool as in the mockup (`:filesview` still works). An exact name wins in the `:` line, so `:w` saves.
  - Leader `o` is the mockup's popup focus (it was `:only`, which now has no default key), `d` docks, `r`
    rotates, `+` / `-` resize stacked panes; `ctrl-w` in NORMAL arms the whole leader instead of 9 sequences.
  - `:chatall` / `:termall` also change Settings' "New threads open as". Settings > General > On launch: Start
    empty boots one blank workspace (`Settings.launch`). Folders picked in a folder field are kept (`dirs`).
  - The vimrc is a file, `~/.config/skein/vimrc`, and opens in the file view like any other file. Saving it (`:w`,
    ctrl-s) applies it and names any line that was ignored; typing alone does not. The settings keep a copy, written
    out to the file the first time Skein finds none there. The keyboard sheet's rebinding writes the file too.
  - Menus are modal; Tab picks like enter (a folder list's Tab goes in, else moves on); NORMAL space picks and
    stays open; only composer menus follow the pointer. A click in the sidebar gives it the keys, but opening a
    thread from it hands them to the thread (the mockup keeps them in the sidebar, which would swallow typing).
  - Toasts: one at a time, rich text, an inline action (Undo) that also dismisses it.
  - Folder rows have no "has sub-folders" chevron: it would need a listing per row, slow over SSH.
  - One folder field everywhere (`openFolderPicker`): a machine's +, a new thread's folder chip and Move's "Other
    folder…". A new thread's machine and folder menus open above their chips. Picking a machine keeps the folder
    when that machine knows it, else takes its most recent one; a machine without the harness switches the model
    and says which. A thread dropped on a machine heading with a same-named repo goes straight to the Move dialog.
  - App NORMAL `j` / `k` / `enter` / `o` drive the sidebar cursor without focusing the sidebar (`cursorKey`); a
    chat's own app-NORMAL keys come first. A held key moves the cursor only when its first press did, so holding `j`
    to the end of a chat's reader stops there instead of running on into the sidebar. The palette lists archived threads and side chats; popping a tab out
    activates the tab before it; switching or creating a workspace clears the sidebar cursor; a dragged project
    shows its folder and name under the pointer.


- **Thread groups and the Skein MCP** (owner, 2026-12-18). A group is Skein's own (`core/groups`, kv `groups`):
  a name, one of 8 colours (`--grp-*`, Chrome tab group style) and an optional default workspace; a thread names
  its group (`ThreadMeta.group`) and the thread that started it (`spawnedBy`). The sidebar's third view, Groups,
  draws groups as rows with their colour pill and nests each thread under the thread that started it; Ungrouped
  holds the rest. A thread tab takes its group's colour. There is no group page or notes folder: a page is a file a
  thread opens, and a parent's folder is where its children find shared notes (list_threads gives machine and cwd).
  Every session Skein starts gets one MCP server, `skein` (`core/skein`): an HTTP server on this computer's
  127.0.0.1 with a token per thread in its path, reached from an SSH machine through `ssh -R` (`core/forward`
  Reverses). Claude Code: the SDK's mcpServers (its TUI: `--mcp-config`), its tools allowed without asking; Codex:
  a `mcp_servers.skein.url` config override on the thread (an unattached TUI: `-c`); Antigravity: ACP mcpServers
  where it takes HTTP. Who the thread is, its group, parent and children reach the model as the server's
  instructions. Tools: list_groups, get_group, update_group, list_machines (each machine's harnesses and their models,
  the model picker's lists), list_threads, read_thread (`full`: the whole transcript as JSONL in
  ~/.skein/transcripts on the caller's machine), start_thread (harness, model and machine by id or display name; `mode` defaults to the caller's, the same level on another harness, and is never looser, `models.ts` PERM_RANK),
  message_thread (optional `model` / `effort` switch the receiving thread first, as its picker does; an impossible one fails and nothing is sent), rename_thread (sets `named`, so the harness's own title no longer replaces it), archive_thread, move_thread (with the threads under it, as the sidebar's Add to group does), get_layout, set_layout (`state/skeinLayout`: a workspace's tree, by name, default the one on screen, with the others' names only; a new name in set_layout makes a workspace, `switch` brings it to the front; the tree as
  typed JSON, a hash for its version, and a set never closes a shell or an unsaved file). Threads talk only through
  message_thread: no hooks and no automatic notes. A message arrives as an ordinary message whose first line names
  the sender as another thread, not the user (`shared/skein` fromText; the server's instructions say to weigh it below
  the user's words), drawn as "From <pill>" over the bubble (the reader's cursor takes the pill).
- **A steer shows where it is read** (owner, 2026-12-22): a message sent into a running turn waits over the composer
  (`ThreadMeta.steers`, "Steering", above the queue; nothing to do on it, so the keys pass it by) and joins the chat when
  the harness says it read it: Claude Code's `command_lifecycle` started (not in the SDK's types; an older CLI over SSH
  sends none, so there it shows at once), Codex's `item/started`. One that came too late for Claude's turn starts the
  next one, which runs with no idle moment between. Claude Code records a mid-turn message as a `queued_command`
  attachment, which history reads as yours.
- **Steer, queue and batches** (owner, 2026-12-20; `shared/deliver`): message_thread `deliver: "steer"` (default) goes
  into a working turn, starts a turn on an idle thread and waits in the queue of one waiting on the user; `"queue"`
  waits for the turn to end. A steer takes the sender's own queued messages along (other threads' stay). Thread
  messages that wait next to each other in a queue are one item (each part keeps its sender line), so the receiver
  takes them in one turn; the user's own queued messages are never merged and keep batches apart. The answer says
  steered / sent / queued with what is ahead; list_threads shows each queue's length. No option to opt out of
  batching. The tray draws a batch as one row ("N messages" + senders' pills) that o opens; x drops one message,
  m merges a thread-message row into the one above, M splits a batch (only while a turn runs). The instructions tell
  children to report once (done or blocked) with "queue", no progress pings, and parents to steer only when the news
  changes the child's current work. The skein-coordinator skill (core/skein/skill.ts, installed with skein-pages) is
  the owner's coordinator prompt, rewritten.
  In replies the only thread UI is the link: `skein://thread/<id>` draws as a live pill (harness, title, state);
  start_thread and message_thread answer with that link ready to paste, and stay ordinary tool steps in the turn's
  work. The reader's cursor goes through a reply's pill as through a link (enter opens the thread).
- **Annotating pages** (owner, 2026-12-21; mock `skein-pages-mock`): `v` in a Browser tab, Page tab or HTML
  Preview picks an element and quotes it like text, with the thread's existing Add to Chat bar (no popup of its own)
  plus a camera toggle (a picture of the element joins the message's images; on by default; the webview's
  capturePage, none in dev:web). The chip's text names the element's words, tag and selector and the page; its
  element stays lit while the chip waits (state.ts onPaintQuotes). The page's half is shared/pageAnnotate: in a
  preview's bridge script, injected into a Browser tab's page on demand; answers come back on the bridge's console
  or postMessage channel (a Browser tab's page is heard for annotating only).
- **Pages and the skein bridge** (owner, 2026-12-18): an HTML page Skein previews gets a read-only `skein` object
  (shared/pageBridge: threads, groups, onChange, open, <skein-thread> pill, theme as --skein-* vars). Its links go as a reply's: click = default browser, modifier or middle click = Browser tab beside, right-click = link menu, skein://thread opens the thread. No preload:
  core/pages.ts adds the bridge as the page's first script, the host (views/tools/pagebridge.ts) pushes state into
  the page, and the page's hello/open come back as marked console lines (webview) or postMessage (dev iframe). Skein
  has no built-in group page: the skein-pages skill (core/skein/skill.ts: SKILL.md + dashboard.html) gives a thread
  the bridge's doc and a group dashboard to save, change and open with set_layout. Skein copies it (and
  skein-coordinator) into
  ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex, Antigravity, Pi) on each machine whose harnesses need it, at
  start for this computer and when an SSH machine comes up, rewriting a file only when it differs (a skill only, no
  tool and no other path, per the owner).
- **Group dashboard: PRs, files, asks** (owner, 2026-12-21; mock `skein-pages-mock/v2`, v3): a thread's PRs are the PR
  links that show in it (replies, tool input or output) and the PRs of branches it pushed (`git push` output, looked
  up with `gh pr list --head`), never its current branch (threads switch branches and stack PRs in worktrees). Once
  found a PR stays the thread's (ThreadMeta.prs). core/prs.ts looks each up with gh on the thread's machine, at most
  once a minute, only while a page asks (skein.prs({ group })). A PR can belong to several threads: the dashboard
  shows the group's open PRs in their own card (state glyph, #n, title, checks as one mark, age; no thread) and each
  thread's PRs as pills on its row. Rows carry the title only, plus the pending approval's one line
  (ThreadMeta.ask) while it needs you; no summaries or notes. Files are what children link in their report
  (skein://file/<machine>/<path>, which opens a File tab from a page or a reply); the coordinator alone writes them
  into the page's dashboard-data.js. No add_artifact tool (too opinionated: the skill is a reference).

## Design decisions that are settled

- **Unsaved files ask before closing** (2026-12-02, Josh: "like VS Code"): closing the last tab on a file with unsaved
  text (its x, `:q`, a popup's x, `:only`, Close pane, closing a workspace) shows Save / Don't save / Cancel; files back
  in the tab's history count. Another tab still showing the file closes without asking. Closing the window or quitting
  is held back in main while the renderer reports unsaved files, and it asks about all of them. `shell/unsaved.tsx`,
  buffers in `views/tools/buffers.ts`. Keys: h / l, enter, `s` save, `d` don't save, esc cancel.
- **Files changed on disk** (2026-12-07, Josh: an agent's edit didn't show; "how does VS Code do this?"): open files are
  watched (`core/watch.ts`: fs.watch on the folder locally; over SSH one ssh running a POSIX sh + cksum loop, one
  connection even on Windows). VS Code's model: no unsaved text, the view takes the new text in place (cursor and scroll
  stay); unsaved text stays and a notice bar under the header says it changed on disk
  with Compare / Revert / Overwrite; saving then asks Overwrite / Revert / Compare /
  Cancel (`shell/conflict.tsx`; `o`, `r`, `c`, esc). Compare is the diff view against the file on disk; also `:compare` and
  the ⋯ menu. Every open re-reads the file. Saving re-reads it first, so a
  change the watcher missed still asks.
- **Images and PDFs in the file view** (2026-12-01): bytes over `fs.readBytes` (base64 over SSH, 50 MB cap). Images fit the
  pane and never upscale; no size or dimensions in the header (Josh). PDFs draw with pdf.js, not Chromium's viewer, so
  they take Skein's keys, look and search; pdf.js's data files ship via `scripts/pdfjs-assets.mjs`. A pinch zooms the DOM
  directly and redraws pages once it settles. Inside an image or PDF, `-` zooms out rather than opening the folder.

- **Look:** Codex and Cursor are the reference. Minimal, icons over text, hairline borders, colour only for status.
- **Words:** "Thread", never "session". A "workspace" is a whole layout per project (tmux's session).
- **Layout:** no top bar and no global mode. Arbitrary nested splits; every pane is a tab group; any tab can
  float as a popup. A thread tab toggles between chat and terminal view per tab.
- **Sidebar:** global across workspaces. One Organize menu (as Codex's filter menu): by machine > folder, by
  group, by harness, or a recent list; sort by last updated, created or name; show all, needs me or running. Remote
  machines show a green or red dot and nothing else.
- **Vim first, and the app's own Vim**, not the harness's. Leader is `ctrl-space`. `H` / `L` tabs, `|` and
  `\` split. Everything rebindable goes through the vimrc. Vim can be turned off in Settings.
- **The mouse does what the keys do.** A drag shows the final state, not hints about operations.
- **Terminals belong to their program** (audit G1). Every key goes to the TUI or shell, esc included; the leader
  opens the scrollback as a reader. The pill says TERMINAL. See VIM-MODEL rule 11.
- **Keys follow the OS** (G2): app commands are cmd on a Mac and ctrl on Windows, Vim's ctrl keys and the
  leader are ctrl on both, alt / option + hjkl are read by physical key. Table in VIM-MODEL section 5.
- **Claude Code: one view drives a thread at a time** (G4). Chat drives through the Agent SDK. Showing the
  terminal waits for the turn to end (or "Interrupt and open"), then runs `claude --resume <id>`. While the
  terminal drives, chat is a read-only mirror with Show terminal and Take back; taking back waits for the
  TUI's turn to end too. Switching a tab from its terminal to chat takes it back by itself (owner, 2026-12-02),
  so the mirror only shows while the terminal finishes a turn ("Chat takes over when this turn finishes", Cancel). The TUI stays open after Take back, so a look at chat and back costs nothing; chat's
  first send closes it (refused while it is mid-turn), and the terminal view runs `claude --resume` again when it
  next shows, so it has what chat wrote. Two processes must never write one session at once: each chains entries
  off its own last message, the file forks, and a resume shows one branch (`core/handoff.ts`). Claude Code has no
  way for the SDK to attach to a running TUI (Remote Control only relays through claude.ai). Quitting the TUI
  (`/exit`) gives the thread back to chat. A small orange dot on the
  chat | terminal toggle marks the view that drives. **Codex** needs none of this: both views attach to one
  app-server (`codex --remote`), so both are live.
- **Antigravity** (`agy`, Google's CLI for Gemini and other models): chat drives `agy acp`, the Agent Client
  Protocol, one process per machine (`core/harness/agy/`). The terminal opens the same conversation with
  `agy --conversation <id>`, in a process of its own. History is `session/load` in a second agy process, so a
  replay never reaches a live chat; discovery is `session/list`. Models, thinking levels and modes come from the
  answers to session calls (ACP can't list them otherwise), so pickers show the bundled list until a thread opens.
  agy resets a resumed session's model, so the driver sets the thread's own again before the next prompt. agy can't
  steer, fork or rewind: a message sent mid-turn waits in Skein's queue, and side chats, Fork and editing an earlier
  message aren't offered. A thread moves between folders on its machine only.
- **Pi** (`pi`, Earendil's open-source agent): chat drives `pi --mode rpc`, one process per thread (`core/harness/pi/`),
  and the terminal runs `pi --session-id <id>` on the same session, so the two hand over as Claude Code's do. RPC and
  not Pi's SDK: it also runs over SSH, in a process of its own, on the Pi you installed. Pi has no permission modes, so
  its tools run without asking and there is no permission chip (owner, 2026-12-23); only a thread that may do the same
  can start one. Steering is Pi's `steer`; the queue is Skein's, since Pi's can't be edited. RPC lists no sessions, so
  Skein reads `~/.pi/agent/sessions`. A small extension (`pi/rpc.ts` EXTENSION, written to `~/.skein/pi/`) does what RPC
  can't: go back to an earlier message, add the Skein MCP server, and mark a running turn in the terminal's title.
- **Images** (G14): chat, side chats and subagents send a structured attachment, nothing is copied. A terminal
  gets a file path: saved to `~/.skein/inbox/` locally, or uploaded to the remote's `~/.skein/inbox/` first over
  SSH (progress shows over the terminal, in the app's font), then the path is pasted and the TUI shows
  `[Image #n]`. A failed upload offers Retry or Discard and pastes nothing. A shell gets the path as text.
- **SSH** (G5): the harness runs under a persistent process on the remote, so a dropped link reattaches and the
  turn keeps running. The machine's dot pulses amber while connecting or reconnecting, is solid amber when it
  needs you (passphrase, verification code, new host key: one small dialog), red when down.
- **Requests** (G7): several can wait at once; y / n answer the oldest, the card shows "1 of 3".
- **Questions** (Claude Code's AskUserQuestion, Codex's requestUserInput; Antigravity's ACP has none) are not a
  request card: they wait on the composer's top edge as Cursor shows them (views/chat/QuestionTray), one at a
  time with ‹ 1 of 3 ›, options to pick (boxes where several can be), a last row to type your own answer, Skip,
  Skip all and Submit. Every question is sent, one with no options too. Answers go back as each harness wants
  them (Claude: by question text, a multi-select joined with ", "; Codex: by question id, a list). Skip all
  lets the agent carry on (it is not told to stop). What you answered stays in the transcript after the turn's
  work, not folded into it. A question that comes while you are not typing or reading takes the keys.
- **Edit and resend** (G8) rewinds the thread to that message. Side chats that branched from later replies are
  kept, unlinked, and stay in /sidechats.
- **Errors** (G9) are a row in the thread with the one action that helps: Restart (crash), Retry now (rate
  limit), Sign in (expired harness login), Copy install command (missing CLI). Context compaction is a quiet
  row. In a terminal the TUI prints its own error; a crashed process shows its exit line and Restart.
- **Shell exit**: a shell tab closes when its shell ends (exit, ctrl-d), and its pane goes with its last tab, as
  in tmux. It stays, with its exit line and Restart, when the shell failed within 3 seconds of starting or an SSH
  shell lost its connection (255). A thread's terminal keeps its exit line: the thread outlives the process.
  Closing a shell tab ends its shell.
- **Missing harness** (G6): the model picker dims models a machine can't run and offers the install command;
  choosing such a machine for a new thread switches to a model it has, and says so.
- **Fast mode**: a switch in the model picker under Ultracode, only for models the harness says have it (Claude
  Code: ModelInfo `supportsFastMode`, sent with `applyFlagSettings({ fastMode })`, which is also the SDK's opt-in;
  Codex: `model/list` `serviceTiers`, sent as `turn/start` `serviceTier`, `default` for standard speed). Kept per
  thread for the session, like Ultracode; the chip adds "· Fast". If Claude Code says fast mode didn't run, the
  thread gets one notice with the reason.
- **Focused pane** (G11): its active tab is solid with a short underline; other panes' tabs are outlined.
- **Narrow windows** (G10): below 900 px the sidebar hides itself and floats over the panes when opened;
  tabs that don't fit scroll inside the bar with a fade at the edge (B8).
- **Relaunch** (G12) restores everything: workspaces, layouts, popups, drafts, reading positions, folds. A
  terminal-driven Claude thread comes back driven by chat until its terminal is shown again.
- **Notifications** (G13): an OS notification when a thread waits on you (default) or replies, only while
  Skein is in the background or the thread is out of sight. A thread is read once its tab has been on screen
  and focused.
- **Tabs are one width** (owner, 2026-11-20): every tab in a bar is 172px, they shrink together to 100px as
  the bar fills (84px in a narrow pane), then the bar scrolls. Picking a tab never changes its size.
- **Changes** (owner's reference, 2026-11-20): the scope menu shows +/- per scope; Commit is a split button
  (on main it reads "Create branch & commit"); a file tree on the right (search, select-all, stage boxes,
  A/M marks, hidden below 620px of pane); each file header has revert (with Undo) and stage; unchanged
  runs fold to "N unmodified lines". File actions like Cursor (owner, 2026-12-02): a header's name underlines on
  hover and opens the file in a tab; a copy button on hover copies the relative path; a tree row is one click
  target, and hovering a file or folder trades its +/- for revert (a folder reverts its files, one Undo, no confirm).
- **Open file**: back / forward and a clickable path; the same right-hand tree as Changes, showing the whole
  project with the open file picked out, ignored folders dimmed and M/A marks; gutter bars for lines changed
  since the last commit; syntax colours, indent guides, the cursor's line highlighted; language badge in
  the tab. Inline completion is out of scope.
- **Sidebar hover actions** (owner, 2026-11-20): one right-hand column. A machine heading's + adds a project
  (a folder with no threads yet); a project's compose starts a thread in it; a thread's pin and archive replace
  its status (spinner, request, age, unread) on hover.
- **Sidebar right-click menus** (owner, 2026-12-03, Codex's): a thread has Rename, Pin, Mark as unread, Move…,
  Archive (an archived one: Restore); a project has Pin, Rename, Reveal, Archive chats, Remove project; a machine
  heading its ⋯ menu. Letters pick a row while it is open (Menu `letters`). A pinned project goes first among its
  machine's projects (UI state `pinnedDirs`; its pin shows where the compose button does). Archive chats keeps the
  project, empty; Remove project archives its threads too (Skein only) and drops it; one Undo each. A thread you
  mark unread while it is on screen stays unread until you leave it or open it again.
- **Removing a machine** (owner, 2026-12-22): Remove in Settings > Machines (`d` on the row) asks first. Its tabs close
  and its threads leave every list; their records stay in the store, so adding the machine again brings them back.
  Refused while a thread there is working. Nothing on the machine is touched.
- **Auto-archive** (owner, 2026-12-22; `shared/autoArchive`, `state/autoArchive`): Settings > General, off until turned
  on, then after 7 days without activity, or any number of days. Skein only, as archiving is. Pinned, unread, working and
  waiting threads stay, as do ones open in a tab of any workspace; a side chat in use keeps its thread. It looks every
  minute and when Settings closes, not under an open menu, dialog or toast. The machine's sessions are read first, so one
  you went on with outside Skein stays, and an offline machine's threads wait. One toast, with Undo. A restored thread
  gets the same days again.
- **More right-click menus** (owner, 2026-12-03): one shared menu (`ui/contextmenu`), letters pick rows, no ⌘ keys.
  Files tree: the ⋯ menu's path rows (a folder has no Copy contents). File editor: Cut, Copy, Paste only (a
  right-click keeps the selection). Tab: Close, Close others, Split right / down (the tab moves to a new split),
  Pop out, then the sidebar's thread rows or a file's Reveal and Copy path. Empty tab bar: New tab, splits, Zoom,
  Close pane. Your message: Edit and resend, Copy (replies: none). Changes: Open file, Copy path, Stage, Revert (a
  folder: all). Terminal: Copy, Paste, Select all. `shift-f10` / the menu key open the cursor row's; `:tabmenu` a tab's.
- **Reordering pins** (owner, 2026-12-04): Pinned threads keep their own order (UI state `pinOrder`; a new pin goes
  last). Drag a pinned row among the others (they slide apart and the dimmed row stands where it will go) or press `J` / `K`. Projects reorder within their
  group: pinned ones among pinned (`pinnedDirs`), the rest among the rest (`dirOrder`).
- **Pane menu** (the chevron at a tab bar's right): only the active tab's thread, within this workspace: its
  side chats and subagents, then its open tabs (plus Changes / Files / Browser / Shell when not open), then pane
  actions. Other threads' tabs are left to ctrl-k.
- **Side chat and subagent popups** (owner, 2026-11-27): no footer. The duration is in the turn's "Worked for" fold.
  A subagent popup's header has its task beside its type; its composer shows its model, and is locked where it takes
  no follow-ups (Claude Code; owner, 2026-12-03, like Cursor). In a side chat the selection bar lists Add to
  Side Chat first, on `mod-l`, quoting into this side chat, then Add to Chat, on `mod-shift-s`, quoting into the parent
  thread (owner, 2026-12-06); a subagent's Add to Chat goes to its thread.
- **Managing side chats** (owner, 2026-12-01): `/sidechats` rows carry Rename (`r`), Move to threads (`t`) and
  Delete (`d`). Moving makes it a thread like Fork's: it already is a fork, so it just stops being kept with its
  parent and shows the whole conversation. Deleting archives it, which hides a side chat everywhere (Undo in the
  toast); the harness keeps its session, as with archiving. `/fork` is the Fork button at the last reply.
- **Timeline preview**: a tick shows the message and the reply's first prose (or its first step, or Working…).
- **The sidebar is a pane** (owner, 2026-11-20): leader h / alt-h from the leftmost pane focuses it; keys in
  VIM-MODEL section 4. A subagent popup opens in INSERT, like a side chat.
- **Moving a thread** (proposed 2026-11-20, mocked; feasibility in the tech spike doc; built without the code choice,
  see "Decisions made during the build"): drag a thread onto a project or
  machine heading, or `m` in the sidebar. Idle only (a running one is refused with the reason). Same machine: resume
  from the new folder, nothing copied. Other machine: check the CLI there, copy the session (Claude: `<id>.jsonl` and
  its `<id>/` folder; Codex: the rollout file, resumed with path and cwd), first turn carries a "moved from" note.
  Code choice: conversation only, bring changes (same repo and commit; commits as a bundle, the rest as a patch), or
  push a branch (publishes, so only when picked). Credentials never move. The original is archived after the first
  resume succeeds; a toast offers Undo. Blocked, with the reason, when the target lacks the CLI or is offline.
- **Undo / redo** (VIM-MODEL rule 17): `u` / `ctrl-r` per field, an INSERT stretch is one step.
- **/ commands anywhere** (owner, 2026-11-20): a chat composer opens the / menu wherever a word starts with
  `/`, not only at the start. Picking one replaces just that word. `/model` and `/sidechats` mid-message take
  their word out, keep the rest of the draft, and open their picker. A word like `/usr/bin` that matches no
  command opens nothing. A terminal prompt keeps / at the start only, because the TUI owns its line.
- **Harness commands in chat** (owner, 2026-11-26): every command the / menu lists does something in the chat.
  The harness answers what it can (Claude Code: /compact, /context, /usage, /init, skills). Skein acts on the
  ones a harness only answers in its terminal UI: /model, /effort, /permissions, /approvals and /plan set the
  thread or open its picker; /clear (Claude) and /new (Codex) start a new thread with the same harness, folder
  and settings in the same tab; /diff opens Changes; /mention starts an @; /resume opens the thread search.
  The drivers call the harness's API for the rest: Codex /compact (`thread/compact/start`), /review
  (`review/start`, the uncommitted changes or the words after it), /init (a prompt to write AGENTS.md, shown as
  /init).
- **Command answers** (owner, 2026-11-30): a command's answer never looks like a model reply. Info commands
  (/status, /mcp; Claude's /context, /usage) open a popup over the composer, like the context popup, and leave
  nothing in the transcript (Claude's history drops them too). Each is drawn from the harness's numbers, not its
  text: /context is the context ring's popup, a bar split by what fills it with a legend (like Cursor's); /usage
  shows cost and time as rows and plan limits as bars (SDK usage call, else Claude Code's text); /mcp is a list of
  servers, see below; Codex's /status has its rate limits as bars. Commands that change the thread leave one muted
  notice line and no message of yours: /compact ("Context compacted"), and a model, effort or permission change made
  with a command or a chip ("Model: Sonnet 5.5 · Permissions: Plan mode", rewritten while nothing else happens in
  the thread). /recap's answer stays in the thread whole, as a titled block under its notice line (typed in the terminal too). Whatever else Claude Code answers itself is a notice when it is one line. Notices sit after a reply's
  actions, not inside it. The kinds are in shared/commands COMMAND_KIND.
- **/mcp** (owner, 2026-12-02): a list of the thread's MCP servers with a dot per state, asked again every second
  while one is still connecting (a fresh Claude Code connects them after it starts). A server opens into its source,
  command or URL, full error and tools. Only what the harness offers: Claude reconnects and turns servers on or off
  (SDK reconnectMcpServer / toggleMcpServer; sign-in stays in the terminal's /mcp, the SDK has no call for it).
  Codex lists them with mcpServerStatus/list, reloads with config/mcpServer/reload (a server then starts with the next
  message), turns one off in the config.toml that sets it up (config/value/write) and signs in with
  mcpServer/oauth/login on local threads. No per-tool switches: neither harness has an API for them.
- **Commands typed in Claude Code's terminal** (owner, 2026-12-02): they stay in the terminal. The chat shows only
  what they changed: /compact's notice, and a model or effort change as the same settings line the chat's pickers
  leave. Your command, its output and no-op answers ("Closed memory") are not shown. A ! shell line shows as your
  message. /clear moves the thread (chat included) to the new conversation; the old one becomes its own thread.
  Switching back to chat updates the context ring from the transcript.
- **Compaction while it runs** (owner, 2026-12-02): a compaction (/compact, or the harness's own when the context
  fills) shows its notice at once, shimmering "Compacting context" like the Working line, and the same row then
  reads "Context compacted" (or why it failed). One that never finishes is dropped. A /compact started in Claude's
  terminal reaches the chat only when done.
- **Context ring on open** (owner, 2026-11-30): a chat opened with no context count asks the harness at once
  (ChatDriver.open), not after its first turn. Claude Code counts only in a live session, so Skein resumes the
  session, asks getContextUsage and closes it again unless you sent meanwhile; Codex sends its last token usage when
  the thread resumes. Antigravity is unchanged (not checked whether resume reports usage).

- **Background processes** (owner, 2026-12-01): work that outlives the call that started it shows in a tray on
  the composer's top edge, like the queue (Codex's desktop app keeps it in its thread summary panel; Skein has none).
  Shut, one line ("2 background processes running" and their commands); open, a row each with the last line it
  printed (Codex's /ps), how long it has run or how it ended, and Output / Stop (Dismiss once ended). Output is a
  popup over the composer that follows the end. A row's kind icon stays on the left; on the right a spinner while it
  runs and a green tick once it ended well, swapped for its actions on hover or the cursor. The transcript row has no
  background mark (owner, 2026-12-03: the tray says it) and spins as long as the process runs. Claude Code: background shells, subagents and monitors from the SDK's task_* messages and
  background_tasks_changed, `stopTask`, `getTaskOutput`; Skein declares `perTaskStopAffordance` so Stop ends the
  turn without killing them, and shows the turn Claude Code starts by itself when one ends. Codex: a unified-exec
  command still running when its turn ends, stopped with `thread/backgroundTerminals/terminate`, its output from
  the item's deltas. Ended rows stay until dismissed or your next message; nothing survives the harness process or
  a restart. agy has no such thing.
- **Subagents and tool boxes** (owner, 2026-12-03): subagents started together are a group of their own where they
  were started, folding with the turn's other work: "Ran 2 subagents" ("Running 1 of 2 subagents" with a spinner while
  some run) over a box with a row each (type, task, time) that opens its popup. Claude Code's "general-purpose" reads
  "Subagent". No card at the end of the turn (it doubled up with Edited files and read as if they ran last). Every
  tool whose harness gives output opens to the command's box: its input on top (a line per argument), its output, and
  how long it took bottom right; a tool with none stays a plain row. No ticks or crosses on rows; a failure is red
  words ("Failed · 0.1s").
- **Shell commands in the chat** (owner, 2026-12-01): a command's row reads as its harness's summary of it (Claude
  Code's Bash `description`, Antigravity's `toolSummary`), or as Ran and the command when there is none (Codex).
  Opening it, also while it runs (it never opens by itself), shows a box: the whole command (highlighted, wrapped,
  past six lines faded, with Show more over the fade as on a long message), a hairline, what it printed (the end kept in view while it runs), and bottom right
  the time it has run with a small spinner in the place the grey tick takes when it ends (so the time stays put), or a red Exit N. Each part has its own copy button on hover or the row
  cursor. Codex gives a command's duration and exit code; Claude Code's are from the transcript times and the
  "Exit code N" its failed results begin with. Claude Code sends a running command's output only when it ends (the
  SDK reports elapsed seconds), so its box shows the timer until then. A background command's row is the same, tagged
  "background": open, its box reads what the process has printed so far. In Background processes a summary is plain
  words and a bare command is code; the Output popup has the summary on top and the command over the output.
  Colours: each program blue, variables orange, assignments purple, strings green, flags and operators quieter; a
  heredoc's body is another language, so it stays plain.
- **Status bar branch and place** (owner, 2026-11-25): the branch opens the branch picker (the same one as
  Changes' branch chip: filter, switch, create; an amber dot on the current branch when the tree is dirty),
  and a thread's machine and folder open the sidebar's move menu. Keys: leader `g` / `:branch [name]`, leader
  `m` / `:moveto`. The bar shows the folder's live branch (`git` on the folder's machine, read when the tab or
  the thread's state changes and when the window regains focus; no polling of its own), not the transcript's.
  The mode pill and the workspace name stay as they were.
- **New thread's branch chip** (owner, 2026-11-25): it showed a fixed "main" and toggled a worktree flag nothing
  used. It now shows the folder's branch (hidden outside a repo) and opens the branch picker; picking a branch
  switches the folder's checkout, as in Codex. The picker's first row, New worktree, makes the chip read "New
  worktree from <branch>"; sending runs `git worktree add -b skein/<6 hex>` from HEAD into
  `~/.skein/worktrees/<repo>/<name>` on the thread's machine (`core/git` addWorktree) and starts the thread there,
  in the same subfolder. Worktrees are never removed by Skein.
- **Pane search** (owner, 2026-12-01): Tabs is the pane's tab bar (overflow too), so a side chat or subagent docked
  here is listed there. The thread's other side chats and subagents keep their own groups: a popup marked with the
  popup icon, a closed one unmarked, the current one checked, a running one with its status; running first, past 4
  folded into "N more" (enter or l). Picking any row goes to it (a popup comes to the front with the keys). Open:
  Changes and Files (listed while not in this pane), Browser and Shell (each pick adds one). Typing also finds folded rows, other panes' tabs
  and pane actions; with no thread pane actions are listed.
- **Opening a thread** (owner, 2026-12-02): from the sidebar, ctrl-p or a link, a thread goes to its open tab in
  this workspace (any pane, or its popup), else opens as a new tab in the focused pane; a blank new-tab page
  becomes it. It used to replace the focused thread's tab, like a browser tab (the mockup's rule). Only /clear and
  /new still replace, and a modifier click or shift-enter / `O` still splits.
- **Duplicate tabs** (owner, 2026-12-01): Changes and Files are one per folder from every entry point (the new-tab
  page too: it goes to the open one). Browsers and shells can repeat: a browser is named by its page, a shell by the
  title its terminal reports (the running command), and like-named shells are numbered (zsh, zsh 2). Same-named
  files show their folder, dimmed. A shell opened from a thread keeps the thread, as tool tabs do.

## What the owner consistently asks for

- Remove anything redundant or explanatory: no key hints inside menus, labels or helper sentences that an icon or the layout already conveys.
- One behaviour everywhere. If a key or control works differently in two places, expect it to be questioned.
- Design questions ("should X...?") want a recommendation with the trade-off stated.
- Reports that say what was checked and how. Scripted tests are not the same as trying it by hand; say which.

