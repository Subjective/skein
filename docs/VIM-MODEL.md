# Skein: how Vim mode works

One model for every part of the app, so a key means the same thing wherever you are.
This is the reference for the app.

## 1. Five kinds of surface

Every part of the interface is one of these. A new feature picks a kind and inherits its keys.

| Kind | What it is | Examples |
|---|---|---|
| **Field** | Text you can edit | Composer, edit-a-message box, a menu's search field, an SSH passphrase, an open file (the vimrc included) (the code editor, rule 23) |
| **Reader** | Text you can only read | A thread, a side chat, a subagent transcript, a diff, terminal scrollback, a Markdown preview |
| **Terminal** | A program that owns its own input | A thread's terminal view (the harness TUI), a shell |
| **List** | Discrete items | Sidebar, any menu, settings, keyboard popup, rows inside a thread |
| **Layout** | Where things are | Panes, tabs, popups |

## 2. Modes

| Mode | Fields | Readers | Lists | Layout |
|---|---|---|---|---|
| NORMAL | block cursor, motions, operators | block cursor, motions | item cursor | acts on the focused pane |
| INSERT | typing | none | only in a list's search field | none |
| VISUAL / V-LINE | selection, operators | selection, quote / yank | none | none |
| TERMINAL | none | none | none | none: every key goes to the program |

Exactly one surface owns the keyboard at a time. The status pill shows that surface's mode. TERMINAL is
Vim's own name for a `:terminal` window that has the keys; leaving it is the same idea as Vim's `ctrl-w N`.

## 3. Rules that hold everywhere

1. **Plain keys act only in NORMAL.** In INSERT, plain keys type. Anything that must work while typing
   uses a modifier (`ctrl-k`, `ctrl-p`, `alt-h/j/k/l`) or the leader (`ctrl-space`).
2. **`esc` steps back exactly one level.** INSERT to NORMAL. VISUAL to NORMAL. From NORMAL, out of the
   current thing: close the menu, cancel the edit, close the popup, leave the field. One press never does
   two of these. In a popup that is `esc` `esc` from typing: NORMAL, then closed, and focus returns to the
   pane the popup was opened from.
   While a turn runs, `esc` in the composer's NORMAL arms stop first: the send button shows "Esc" for 1.5 s and
   a second `esc` stops the turn (as the stop button does). When the time runs out nothing stops, and the next
   `esc` leaves the field as usual. With no turn running, and in INSERT, `esc` is unchanged.
3. **`j` / `k` move between lines or items. `h` / `l` move within a line.** Where there is nothing to
   move along (a row, a slider, a list item), `h` / `l` fold and unfold it or lower and raise its value.
4. **`enter` does the main thing to what is under the cursor.** Send, open, pick, toggle.
5. **`i` / `a` start typing in the nearest place that makes sense.** In a field, INSERT. On one of your
   own messages, edit it. In a file, edit the file at the cursor (`:w` saves, `esc` from NORMAL goes back to reading). In a reader, the composer below. In a list with a search field, that field.
6. **Motions are the same wherever there is text.** `h l w b e 0 $ j k`, `v`, `V`, in fields and readers alike.
   A motion never behaves differently by direction: `j` and `k` both move one line. Coarser steps have
   their own keys, again the same both ways: `{` `}` by block, `[[` `]]` by your own messages, `gg` to the top.
7. **Edges lead somewhere.** `k` on a field's first line moves into the reader above it, and so do `[[` and `{`
   from a composer (`{` only once there is no blank line above the cursor in the composer itself); `j` past a
   reader's last line goes back down the same way `k` came up: the background processes, then the queue, then the
   field. An open edit box is a stop for the reader's `j` / `k` like any line: `j` from above lands on its first line, `k` from below on its controls, and `j` from its controls reads the line below it. `esc` out of an edit box goes back to where it was opened from: reading that message when the reader opened it (or `j` / `k` brought you in), else the composer. `gg` / `G` in a field stay in its text, as in Vim. Lists stop at their ends; they do not wrap. `k` (or up) from a field
   never scrolls the reader above it: the cursor lands where the reader left it if that is still on screen, else on
   the bottom line on screen. Sending a new turn makes `k` read from the newest lines; leader `[` still goes back
   to where you were reading. The reader's cursor never stands in a shut fold (a closed command box, a folded run): those lines
   are passed over, and a fold that shuts over the cursor takes it to the fold's row. Leader `[` goes back to where the reader left its cursor, scrolling to it (the
   conversation's last line the first time). The same holds for every field under a reader: the composer, a side
   chat's and a subagent popup's. Each side keeps a hollow ghost of its cursor while the other has the keys: the
   composer where typing resumes, the reader where `k` comes back to (only while that is on screen; on a row, the
   row or button it ringed). A click in the transcript leaves no ghost, and with Vim keys off there is none.
8. **A visual selection stays inside the message it started in.** In a thread that is one whole reply (everything
   between two of your messages: prose, code blocks, tool rows and their output together) or one of your bubbles;
   paragraphs, list items and code blocks are not bounds of their own, so text and code select together. In a
   file it is the file. Inside VISUAL / V-LINE `gg` and `G` go to the start and end of that message and `j` / `k`
   stop at its edges; a mouse drag is held to the same bound. Back in NORMAL, `j` / `k`, `gg` and `G` cross
   messages again and span the whole conversation.
9. **Some things are one unit.** A row in a thread (tool call, subagent, side-chat chip) and a quoted
   selection in a composer take the cursor as a whole: no sideways movement inside, deleted whole.
   A table cell is a block of its own for `w` / `b` / `e`, and a box that scrolls sideways (a wide table, a long
   code line) scrolls just enough to keep the reader's cursor in sight.
10. **The mouse does what the keys do.** Click a field: INSERT at that spot. Click read-only text: the
    NORMAL cursor goes there. Double-click: the word, in VISUAL. Drag: VISUAL. Triple-click: V-LINE (in a chat
    reply, the paragraph in VISUAL; in a code block, the line clicked). In every editable field (composer, edit box,
    file editor, Markdown preview, vimrc) a click enters INSERT, so a mouse selection stays in INSERT, a plain
    selection that typing replaces; `v` / `V` still select in VISUAL. In the file editor and Markdown preview that
    VISUAL / V-LINE gets the same Add to Chat bar as a mouse selection, following the keys, and `mod-l` /
    `mod-shift-s` (or the bar) quote it and end VISUAL. A click outside a field in INSERT drops it to NORMAL.
11. **A terminal belongs to the program running in it.** The harness TUI (or the shell) owns its input line,
    so in TERMINAL every key goes to the program, `esc` included: `esc` interrupts a turn, `esc` `esc` clears
    the line or opens the harness's rewind list, `ctrl-c`, `shift-tab` and the TUI's own menus all work as they
    do in any terminal. Skein keeps back only the leader, `alt-h/j/k/l` and its own modifier shortcuts (on a Mac
    every cmd key; on Windows, not ctrl-k / ctrl-p / ctrl-o / ctrl-i, which belong to the program there).
    Leader `[` (or leader `esc`) opens the scrollback as a Reader, like tmux's copy-mode; `i`, `a`, `q`, `esc`
    or `j` past the last line go back to the program. The vimrc's insert maps (`jk`) do not apply in a terminal.
12. **Layout commands are bindable.** Each is a named command (`:vsplit`, `:tabnext`, ...) with a default
    key. Rebinding writes an `nnoremap` line to the vimrc; the vimrc and the keyboard popup always agree.
    A key can mean one thing: binding a key that is already taken replaces that line rather than adding a second.
    In the keyboard popup (`?`) `j` / `k` move over its one list; `enter` or a click on a rebindable row waits for
    a key (the leader first makes it a leader map) and writes `nnoremap <key> :<command><CR>`, dropping any other
    line for that command or that key; `x` (or the row's reset button) removes it so the default is back. The `:`
    line matches names by prefix (an exact name first, so `:w` saves) and passes what follows as arguments:
    `:new [machine] [dir]`, `:workspace [name]`. `:find` is file search (`mod-p`), `:files` the Files tool.
14. **A block can have keys of its own, and they work when the cursor is on it** (`l` / `h` on a tool row,
    `enter` on a file). The one exception is a block that is waiting on you: a request to run something or
    a plan to approve. Its `y` / `n` work from NORMAL anywhere in that thread's tab, because nothing else
    in the thread can proceed until it is answered. In VISUAL `y` is still yank. When several wait at once
    (parallel subagents), `y` / `n` answer the oldest and the card shows how many are left. A question the agent
    asks is one too: `y` goes to it (it needs a choice), `n` skips all of it.
17. **`u` undoes and `ctrl-r` redoes, in every field.** Each field (composer, edit box, file) keeps its own
    history for as long as its tab is open. A step is one NORMAL edit (`x`, `dw`, `dd`, `C`, a quote
    deleted whole) or one whole stretch of INSERT, from entering it to `esc`, as in Vim. In a terminal both
    keys belong to the program (rule 11).
15. **Leaving and coming back keeps your place.** Opening a popup remembers where the keyboard was in the
    pane (the reading cursor, or the composer's mode and position). Closing the popup, or `ctrl-o`, puts it
    back there; `ctrl-i` returns to where you were in the popup. The same holds coming back to a chat from the sidebar
    or another pane: a reading cursor comes back where it was (the composer keeps its own mode and caret). Stepping
    tabs with `H` / `L` still carries the mode you came from, and opening a thread again starts it ready to type.
    No tab keeps `H` / `L` from NORMAL: from NORMAL a terminal opens on its scrollback and a Browser tab stays out
    of its page and address bar, so the next `H` / `L` steps on (`i` types).
16. **A row of buttons can stand in for a field.** Where a pane has nothing to type into (the chat view of a
    Claude Code thread its terminal is driving, the terminal of one that is still waiting to open, a failed
    upload, an SSH dialog's buttons) the row takes the keys: `h` / `l` move, `enter` presses, `esc` presses its
    way out, `k` reads the thread above, and `i` presses the button that gets you typing (Take back).
13. **Vim keys off removes the NORMAL layer only.** No modes, `esc` just leaves, and everything stays
    reachable through modifiers, the leader, arrows and the mouse. The mouse then works as in any app: a click
    or a drag in a reader leaves no Vim cursor (no block, no VISUAL), a mouse selection (drag, double or triple
    click) still offers Add to Chat, and a reader's cursor shows only while the arrows move it.
18. **One register, with the clipboard behind it.** Every field shares one unnamed register, as Vim has one per
    instance, not per buffer: `y`, `d`, `c`, `x` fill it, `p` / `P` (with a count, `3p`) put it, in any field.
    A yank in a reader (the thread, a file, a diff, the scrollback) fills it too, and every yank also goes to the
    system clipboard. In a chat reply `V` then `y` copies the Markdown behind the selected lines (bullets, numbers,
    emphasis, links and code fences as written; a code block partly covered keeps its fences), while `v` then `y`
    copies the text as shown. While the register is empty, `p` / `P` put the system clipboard instead, so text copied in
    another app pastes with `p`; clipboard text that ends in a newline goes in as whole lines. There are no named
    registers and no `"+`: the clipboard is only the fallback. Lines put into a one-line field (a menu's search)
    go in as text.
19. **Every reader takes counts and searches the same way.** A count repeats a motion (`5j`, `3w`, `2}`) and
    `NG` / `Ngg` go to line N (in a diff, the Nth row; in the chat transcript, which has no line numbers, `G`
    goes to the conversation's true last line, just above the composer: the last reply's action row when it has
    one, otherwise the start of the last line you can see (a line in a shut fold, like a running command's timer, gives way to the fold's row); `i`, `a`, `esc` or `j` from there go into the composer). Fields take the same counts, before or after an operator (`2d3w`).
    `/` searches forwards and `?` backwards: a prompt opens (the shared menu, prefix `/` or `?`), typing
    highlights every match in the reader and lists them nearest first, `enter` jumps to the one picked. After
    that `n` repeats the search in its direction and `N` the other way, each with a count; going past an end
    wraps with a short notice ("Search hit BOTTOM, continuing at TOP"). Matching is literal and smart case (all
    lower case ignores case). `esc` in the reader first clears the search, then does its usual step back
    (rule 2). While a search is active `n` repeats it, even in a thread with a waiting request (rule 14); with
    no search, `n` answers the request. In a reader `?` is the backward search; the keyboard popup's `?` works
    from every other surface.
20. **A focused popup keeps its own keys; other chords close a menu first.** While a temporary surface has the
    keys, the keys it uses always win: typing, `ctrl-n` / `ctrl-p` / `ctrl-j` / `ctrl-k`, the arrows, enter, tab and
    esc. So inside the ctrl-k palette or ctrl-p file search, ctrl-k and ctrl-p move the list, and a search never opens
    on top of itself. Any other global chord or the leader (alt-h j k l, the leader, mod-k / mod-p on a Mac, where the
    list uses ctrl) closes a menu first and then runs, as in VS Code and Vim: leaving a popup by moving away is
    natural. A dialog that holds your input (the commit message, Settings, a sign-in) keeps every chord until you
    close it, so nothing is lost by accident. ctrl-tab and ctrl-` always pass, so the tab and workspace switchers keep cycling.
    Popped-out tabs are panes, not menus: every global works in them as usual. (`input/dispatcher.ts`: a surface
    marked `local`, with `dismiss` for a menu; `shell/keyboard.ts` marks every overlay local; `ui/Menu.tsx` dismisses.
    `input/keyclash.test.ts` fails on a key bound twice, a global a menu can't keep, a dialog that lets a chord through,
    a terminal global that takes a shell key, or a surface handler a global would always pre-empt.)
21. **A popup with a search or input field opens in INSERT.** The palette, file search, the `:` line, the workspace
    menu, the model picker, thread move, the folder picker, the commit filter and go-to-file all start with the caret
    in the field, so typing filters at once. `ctrl-n` / `ctrl-p` and the arrows move the selection while typing,
    `esc` drops the field to NORMAL for `j` / `k`, and a second `esc` closes. A popup without a field (a row's ⋯
    menu, the ctrl-tab and ctrl-` switchers while ctrl is held) has nothing to type into and is a plain list. One rule in
    `ui/Menu.tsx`, not a per-popup choice.
22. **`/` is always a search where you are, never the palette.** In the chat reader, a file, a diff and the
    terminal scrollback it searches the text (`?` backwards, `n` / `N` step). In the sidebar, Files or any list it
    filters the list. From app NORMAL with nothing focused it searches the focused pane's text (a chat goes into its
    reader, a terminal into its scrollback). In a menu it goes back to the search field. ctrl-k is the palette.
    (A deliberate change from the mockup, where app NORMAL `/` opened the palette; `search` in `shell/commands.ts`.)

23. **Code is read and edited in one editor.** An open file is the code editor (ui/editor/CodeEditor.tsx:
    CodeMirror 6 with its Vim mode and Lezer highlighting), so it has Vim's full set of motions, text objects,
    operators, `.`, macros and named registers, and it stays highlighted while you type. The dispatcher still
    runs first: the leader, the global chords and an open popup take their keys before the editor sees them.
    Then the view's own keys (a file: `/` `?` `n` `N` through the shared search, `:` the command line with `:w`,
    `-` the folder list, ctrl-s / cmd-s). Then, only in NORMAL with nothing pending, Skein's NORMAL keys win over
    Vim's (`H` `L` `|` `\` `g t` `g T` `g v` `esc` `ctrl-w`; each listed with its reason in ui/editor/route.ts,
    and input/keyclash.test.ts fails if a new one appears unlisted). A key Vim is in the middle of (`2H`,
    `dL`, `gg`) is Vim's. The mode in the status bar is the editor's. One selection colour (`--sel`) in `v`,
    `V` and with the mouse; `V` shades whole lines, never the gutter; the cursor's line is not shaded while
    there is a selection. Its unnamed register is the app's (rule 18): a yank in a file puts in a composer.

## 4. Per-surface summary

| Surface | Kind | Opens in | Notes |
|---|---|---|---|
| Composer, edit box | Field (the code editor, rule 23) | INSERT | The same CodeMirror Vim as an open file, so motions, text objects, operators, `.` and registers behave as there. `enter` sends from INSERT or NORMAL; `shift-enter` is a newline, and on a list item it starts the next item (on an empty item it ends the list); `o` on a list item opens the next item. While a turn runs `enter` queues and `mod-enter` steers (Settings swaps them); after a stop, `enter` with nothing typed continues a Codex turn |
| Queued messages (above the composer) | List | NORMAL | `k` from the composer's first line lands on the last row, and `j` past the thread's last line (with no background processes) on the first; `j` / `k` move (`gg` / `G`), `j` past the last row is a waiting question, else the composer, `k` past the first goes to the background processes when there are any, else reads the thread. `h` / `l` ring the row's buttons and `enter` / `space` press (Steer first); `s` steers (Send now when idle), `x` / `dd` delete (Undo in the toast), `e` / `i` / `a` / `c` edit it in the composer (`enter` saves, `esc` `esc` keeps it as it was and brings back what the composer held; it is not sent meanwhile), `K` / `J` move the row, `r` resumes a queue a stop paused. A batch of messages from threads is one row: `o` opens it into its messages, which `j` / `k` step through and `x` / `dd` drop one at a time; `m` merges a row of thread messages into the one above (never into your own), `M` splits a batch |
| Questions the agent asks (on the composer, below the queue) | List | NORMAL | takes the keys when it comes while you are not typing or reading; else `k` from the composer, or `j` past the thread's last line (with no queue or background processes), lands on it. `j` / `k` move over the options and the last row, your own answer (`gg` / `G`); `j` past it is the composer, `k` past the first row the queue, the background processes or the thread. `1`-`9` pick an option (a single choice goes on to the next question), `enter` picks the row and goes on (on the last question it sends), `space` / `x` pick or tick without going on; where several can be picked `enter` goes on. `i` / `a` / `o` / `c`, or `enter` / `space` on the last row, type your own answer (a Field: `enter` goes on, `esc` to NORMAL then to the rows, `j` / `k` from NORMAL leave it). `h` / `l` (`tab` / `shift-tab`) the previous / next question, keeping what each has; `s` skips this one, `S` all of them, `mod-enter` sends now; `esc` back to the composer. A click picks (and goes on), a click on the last row types there |
| Background processes (above the queue) | List | NORMAL | `k` from the composer (past the queue) lands on the tray, and `j` past the thread's last line on its heading; its first row is the heading, where `enter` / `space` / `l` open or shut it and `h` shuts it. `j` / `k` move (`gg` / `G`), `j` past the last row is the queue or the composer, `k` past the heading reads the thread. On a row `enter` / `o` shows its output (a subagent opens its popup), `x` / `dd` stop it (dismiss an ended one), `h` goes back to the heading |
| A background process's output (over the composer) | Reader | NORMAL | the scrollback's keys: the cursor starts on the last line and keeps to it as more prints; `j` / `k` (counts), `ctrl-d` / `ctrl-u`, `gg` / `G` (`5G` line 5) move, `v` / `V` select lines, `y` copies them (or the cursor's line), `Y` all of it, `/` `?` `n` `N` search; a click puts the cursor on a line. `x` stops it; `esc` clears a selection, then a search, then closes, as `q` and `enter` do; a click outside closes it |
| Terminal (TUI or shell) | Terminal | TERMINAL (NORMAL, its scrollback, when `H` / `L` step onto it from NORMAL) | rule 11; leader `[` for its scrollback |
| Mirror bar, handoff card, upload error, SSH dialog buttons, move dialog | List (one row) | NORMAL | rule 16 |
| SSH sign-in (passphrase, code) | Field | INSERT | `enter` connects; `esc` NORMAL on the buttons, `esc` again cancels |
| Composer controls (attach, permissions, model, send; machine, directory) | List | NORMAL | `j` from the text's last line; `h` `l` along, `enter` presses (a menu it opens closes back onto the same control, and an edit box stays open), `k` back to the text; in an edit box `j` reads the conversation below it |
| Menu search field | Field | INSERT (NORMAL in menus that open on a pick, like a folder's crumbs) | Typing filters the list. In composer menus, moving the pointer over a result selects it (other menus keep the keyboard's selection under the pointer). Arrow keys continue from that result and Enter or Tab opens it; in NORMAL `space` picks and leaves the menu open; `ctrl-h` / `ctrl-l` are left / right. With nothing to pick, a menu without a search field closes and lets the key through. In NORMAL the field keeps its cursor and is a Field wherever that does not clash with the list: `j` `k` `gg` `G` (with counts) move the list, `enter` picks, `q` / `esc` close; `h` `l` `w` `b` `e` `0` `$` move the field's cursor, `x` `dw` `D` `C` `~` `p` `u` edit it, `i` `a` `I` `A` (and `/`) type again. A menu's own keys come first: a folder field's `h` / `l` go up and into folders, the workspace list's `d` closes a workspace. A menu without a search field keeps `h` / `l` for its items' values (the model picker's effort, rule 3) and `l` picks. |
| Model picker | Field + list | INSERT | A menu search field over the models. The effort track is a row of its own: `j` past the last model and `k` from the top (wrapping) land on it, and it shows the hovered-row highlight; there `h` / `l` change the effort and `j` / `k` move off it. `h` / `l` (and left / right while typing) change the effort from any row too. `enter` on any row, the effort row included, picks the highlighted model (on the effort row, the current one) with the current effort and closes. The pointer works the track as before (click or drag a stop). |
| Side chat or subagent popup | Field | INSERT | opens ready to type into its composer |
| Thread, side chat, subagent, file, diff, scrollback | Reader | NORMAL | entered from the field below, by click, or leader `[`; counts, `/` `?` `n` `N` (rule 19). `ctrl-d` / `ctrl-u` (and page down / up) move half a screen, the cursor keeping its place on screen. In a thread `zr` / `zm` show more or less of the agent's work in this view (Compact, Balanced, Detailed; the default is in Settings, Agent work), `zR` / `zM` open or shut every fold, and a cursor inside a fold that shuts moves to its row. A long message of yours shows its first lines with Show more (`tab` to it, `enter` presses); a cursor that moves below its fold opens it. A Mermaid diagram is a row: `enter` opens it large, `g p` shows its code (the cursor on its first line) and `g p` again the diagram, `y` copies its code. On a shell command's row `y` copies the command and `Y` what it printed; on an open one with a long command `l` / `h` show and hide the rest (then `h` shuts it). A turn that edited files ends with an Edited card: its header, each file and Show N more files are rows; `enter` on the header presses View changes (Changes on that turn), on a file opens it, on Show more toggles it (`l` / `h` too). A link in a reply (or a file named in one): a click puts the cursor on it and follows it; on it `enter` or `g x` (also `g f`) follows it, `shift-enter` / `O` or a modifier click opens a file in a new split. A file opens in Skein's file view at the line the link names (`#L12`, `:12`); a web link opens the system browser (`shift-enter` / `O` or a modifier click: a Browser tab); on this computer a page, PDF or image opens in its default app. A right-click on a web link, or `shift-f10` / the menu key on it, opens its menu: New tab or Default browser (also in the file preview and on a terminal's links) |
| Changes (diff + file tree) | Reader + Field | NORMAL | `/` `?` search the diff like any reader; `f` searches the tree, `enter` there goes to the first match; on a file's header `s` stages, `x` reverts (Undo in the toast), `X` reverts every file in its folder (one Undo), `Y` copies its relative path, `g f` opens it in a tab (as a click on its name does), `enter` on "N unmodified lines" shows them; `enter` on a line opens the file there, `shift-enter` / `O` in a new split |
| Browser tab | Terminal (the page) + Field (address) | NORMAL (a new tab: INSERT in the address) | `i` / `gi` or a click give the page the keys (TERMINAL), `esc` takes them back; while the page has them Skein keeps only rule 11's keys and mod-l. In NORMAL: `r` reload, `[` `]` and `ctrl-o` / `ctrl-i` back and forward, `o` / `ctrl-l` / mod-l the address (`enter` goes, `esc` `esc` puts it back), `j` `k` `ctrl-d` `ctrl-u` `gg` `G` scroll the page, `enter` on an error presses Retry, `H` / `L` tabs. `v` annotates (below) |
| Annotating a page (Browser tab, Page tab, HTML Preview) | List over the page's elements | VISUAL | `v` from NORMAL. An outline follows the pointer or the keys: `j` / `k` the next and previous element (a link, button, field, image, or block of words), `h` / `l` out to the element around it and back in, `gg` / `G` the first and last, `f` letter hints on what is in view (typing one picks it). `enter` / `space` or a click picks, with the Add to Chat bar (mod-l, mod-shift-s) and its camera toggle (`c`: attach a picture of the element, on by default). The quote is a composer chip; while it waits its element stays lit in the page, and the chip's reveal scrolls to it. `esc` drops the hints, then the pick, then annotating; `v` ends it |
| HTML file Preview | Terminal (the page) | NORMAL | as a Browser tab's page: `i` / `enter` or a click give the page the keys (TERMINAL), `esc` takes them back; in NORMAL `j` `k` `ctrl-d` `ctrl-u` `gg` `G` scroll, `r` reloads, `g p` shows the source, `v` annotates (below) |
| Excalidraw file Preview | Terminal (the canvas) | NORMAL | `i` / `enter` or a click give Excalidraw the keys (TERMINAL); `esc` cancels there first (text, selection, tool, menu) and, with nothing to cancel, comes back to NORMAL, where `g p` shows the JSON. `ctrl-s` / cmd-s saves in either |
| CSV / TSV file Preview | Field (its cursor is a cell) | NORMAL | `h` `j` `k` `l`, `w` / `b` (on to the next row), `0` / `$`, `{` / `}` (the edge of the filled cells), `gg` / `G` / `5G`, `ctrl-d` / `ctrl-u`, with counts. `i` / `a` / `enter` type in the cell (INSERT) with the caret at its start or end, `cc` / `s` replace it; there `tab` / `shift-tab` and `enter` go on to the next cell or row with its text selected (past the last row a new one, written once something is typed), `shift-enter` is a line break, `esc` back to NORMAL. `v` selects cells, `V` rows, with the Add to Chat bar. `x` clears, `yl` copies the cell, `dd` / `yy` / `p` / `P` / `o` / `O` work on rows (`p` puts cells over cells), `u` / `ctrl-r` undo. `/` `?` `n` `N` search, `g p` shows the text with the cursor at the same place. A click selects a cell (rule 10's one exception: as in any spreadsheet a double click types), a drag selects cells, a click on a letter or number its column or row, and the menu (right-click, `shift-f10`) adds and deletes rows and columns. mod-c / mod-x / mod-v trade cells with other spreadsheets. Vim keys off: arrows (with shift to select), typing replaces the cell, `F2` / `enter` edit it, `esc` cancels |
| Opening a file | any | any | From a pane showing a file or a tool (Files, Changes, Browser) a file opens as a tab in that pane; from a thread or a shell it opens beside it, in the pane that already shows files (else the one to the right, else one new split). `shift-enter` in ctrl-p, `shift-enter` / `O` in Files and Changes, or a click with a modifier, opens it in a new split instead, as the sidebar does for a thread |
| Open file | Field (the code editor, rule 23) | NORMAL | edits in place: no separate reading mode. `ctrl-o` / `ctrl-i` back and forward through files opened in that tab; the path's folders and the tree switch file in place. A Markdown file opens as a live preview: the same editor and the same Vim, with headings, emphasis, inline code, links, lists, task boxes, quotes and rules drawn rendered while you edit; the syntax marks (`**`, `#`, `- [ ]`, `](url)`) show, dimmed and with the styling kept, only on the cursor's line; a table stays drawn while it is edited, its cells the file's text: the cursor moves through cells and never rests on a hidden pipe (`h` `l` `w` `b` cross into the next cell), `j` / `k` go to the same column a row down or up, typing `tab` / `shift-tab` select the next / previous cell's text and `enter` goes a row down (past the last cell or row, a new row), `o` / `O` add a row, and the menu (right-click, `shift-f10`) inserts and deletes rows and columns; a Mermaid diagram draws in place of its fence until the cursor is in it (Show code puts it there), then shows its source with the diagram drawn live under it, and `enter` there opens it large; fenced code stays raw; V-LINE shades the text column only; and the file's text never changes by itself. `gp` or the switch shows the plain source. A click on a task box ticks it. A click on a line number puts the cursor at the line's start. The header's ⋯ menu (a List; also `:filemenu`, and each row is a command and a ctrl-k action) reveals the file, copies its path or remote URL, and switches the diff view, line numbers and word wrap; a switch keeps the menu open. In the preview `tab` / `shift-tab` move the cursor to the next or previous link and show where it goes; `enter` or `g x` on a link follows it (`shift-enter` or a modifier click in a new split; a plain click puts the cursor there). A file link moves this tab (`ctrl-o` comes back), `#heading` puts the cursor on it, a folder lists its files, a web link opens the system browser (`shift-enter` or a modifier click: a Browser tab; a right-click or `shift-f10`: New tab or Default browser); a missing target says so in a toast |
| Open image or PDF | Reader | NORMAL | `j` `k` `h` `l` scroll, `ctrl-d` / `ctrl-u` half a screen, `gg` / `G` the ends; `+` / `-` zoom a step, `=` fits, `0` is actual size (the header's − / + and percentage do the same); a pinch or ctrl-wheel zooms about the pointer. In a PDF `J` / `K` go to the next / previous page, `/` `?` `n` `N` search its text (rule 19), a mouse drag selects text with the Add to Chat bar and `y` copies it. In an image (an SVG's Preview too) `y` or `mod-c` copies the image as a PNG, and a right-click opens Copy image. An SVG has Preview and Source, like Markdown. The ⋯ menu has one copy row for what is on screen: Copy image (an SVG's Preview), Copy contents (a text file, an SVG's Source) or Copy PDF (the file itself, to paste as an attachment), also on a remote file |
| Rows inside a thread | List | NORMAL | `l` / `h` unfold / fold; `enter` opens. A row of buttons (a request's answers, a reply's copy / fork / side chat row) is one line for `j` / `k` (rule 9); on it `h` / `l` (and `w` / `b`, `0` / `$`) move a ring between its buttons and `enter` or `space` presses the ringed one (rule 16). A reply's action row shows while the cursor is on it, though it otherwise shows on hover; `v` there starts at the reply's last character |
| Menus, keyboard popup | List | NORMAL | `esc` closes |
| A command's answer (/status, /context) | Reader | NORMAL | opens over the composer; `j` / `k` scroll, `ctrl-d` / `ctrl-u` half a screen, `gg` / `G` the ends, `y` copies it; `esc`, `q` or `enter` close it and the keys go back to the composer. /mcp is a List: `j` / `k` (`gg` / `G`) move over the servers, `enter` / `l` open one (its details and tools, read with the keys above; `h` / `esc` back), `r` reconnects it, `space` turns it on or off, `s` signs in; the same buttons show on the row under the cursor or the pointer |
| Settings | List (two: sections, then the section's rows) | NORMAL | The section list has the keys first: `j` / `k` move over sections (the page follows), `l`, `enter` or `tab` go into its rows. In the rows `j` / `k` move, `h` / `l` lower and raise a row's value (a choice, a switch, a number), `enter` presses (a number's field takes typing until `enter` or `esc`), `d` removes a machine (it asks first); `esc`, `shift-tab`, or `h` on a row with no value go back to the sections; `esc` there closes, `q` closes from either. `H` / `L` mean tabs everywhere and do nothing in this dialog. The cursor (a ring on the section, a filled row) shows while the keys are in use and hides when the pointer moves, so a click leaves nothing outlined; the next key brings it back where it was. |
| Folder fields (workspace menu, a machine's +, a new thread's directory) | List + Field | INSERT | known folders and the machines to browse; type a path (`~/...`, `/...`, or in the workspace menu `machine:~/...`) to list that folder; `tab` (or `l` / right in NORMAL) goes into the folder under the cursor (on a row with nothing to go into, `tab` moves on), `h` back up, `enter` chooses it |
| Sidebar | List (a pane) | NORMAL | leader `h` / `alt-h` from the leftmost pane focuses it (opening it if hidden); `j` `k` move over sections, projects and threads; `h` / `l` fold and unfold (`h` on a thread goes to its project); `enter` / `o` opens in the last pane, `shift-enter` / `O` in a split; `c` new thread in the project, `p` pin (a thread or a project), `r` rename, `u` mark unread or read, `x` archive, `f` the Organize menu (organize, sort and filter; a letter picks and it stays open), `J` / `K` move a pinned thread, or a project within its group (pinned or not), down or up, as dragging it does; a thread archived or put in another group leaves the cursor in place, on the row below in its section, else the one above; `.` / `shift-f10` / the menu key the row's menu (as a right-click: a letter picks a row), `m` move to another project or machine (a menu of projects on every machine plus Other folder…, then a confirm dialog whose buttons are a row, rule 16; the mouse drags the row onto a project or a machine heading); the row's menu puts a thread in a group (`g`: a menu of groups plus New group); on a group (Groups view) `c` starts a thread in it, `r` renames it and `h` from a thread goes to the thread that started it, then the group; `l`, leader `l` or `esc` back to the panes. A click in the sidebar gives it the keys (opening a thread hands them to the thread); a click in the panes takes them back. In app NORMAL with nothing to type into, `j` / `k` (and the arrows) move its cursor among threads without focusing it and `enter` / `o` (`O` in a split) open the thread there, as the mockup; a chat's own app-NORMAL keys (`k` reader, `enter` composer, `y` / `n`) come first. Switching workspace clears the cursor |
| Workspaces (a whole layout per project) | Layout | any | ``ctrl-` `` most recent first, release to switch; leader `w` or `:workspace` to search, create, rename (`r`), close (`d`) |
| Where the tab runs (status bar) | List (a popup) | any | leader `g` or `:branch` opens the branch picker above the status bar's branch (type to filter or to name a new branch; `:branch name` switches or creates straight away); leader `m` or `:moveto` opens the thread's move menu above its machine and folder, as `m` in the sidebar. A click on either opens the same popup. On a new thread's page leader `g` opens its branch chip's picker instead, whose first row starts the thread in a new worktree |
| Panes, tabs, popups | Layout | any | `\|` `\` split, `H` `L` tabs, `g t` / `g T` tabs, `g v` chat or terminal, `/` the palette, leader for the rest: `o` focuses each popup in turn then the panes, `d` docks the focused popup as a tab, `r` rotates the split, `<` `>` resize side by side and `+` `-` stacked, `esc` reads a terminal's scrollback (elsewhere: NORMAL), `space` NORMAL. `ctrl-w` in NORMAL arms the leader (`ctrl-w v`, `ctrl-w q` ...); `:only` has no default key. `ctrl-o` from a popup goes back to the pane it came from, leaving it open; `ctrl-i` goes forward to that same popup |

## 5. Keyboard by OS

One table, read by the input layer before anything else (`src/renderer/src/input/platform.ts`).

| Kind of key | Windows | Mac | Why |
|---|---|---|---|
| App commands: search, file search, pane search, quote to chat / side chat | `ctrl-k` `ctrl-p` `ctrl-shift-a` `ctrl-l` `ctrl-shift-s` | `⌘K` `⌘P` `⌘⇧A` `⌘L` `⌘⇧S` | Mac apps use cmd; cmd never reaches a terminal, so on a Mac these work there too |
| Vim's own ctrl keys: jump list, window prefix, list movement | `ctrl-o` `ctrl-i` `ctrl-w` `ctrl-n/p/j/k` | `⌃O` `⌃I` `⌃W` `⌃N/P/J/K` | they are Vim keys, not app shortcuts; cmd-w keeps its Mac meaning (close tab) |
| Leader | `ctrl-space` | `⌃Space` | macOS can claim ⌃Space for input sources; Settings offers `ctrl-\` instead |
| Pane focus | `alt-h/j/k/l` | `⌥H/J/K/L` | read by physical key (`e.code`), since ⌥H types ˙ |
| Tabs (as well as `H` `L`, in every mode) | `ctrl-pageup` `ctrl-pagedown` | `⌘⇧[` `⌘⇧]` | each OS's usual tab keys |
| Tabs, most recent first (release ctrl to pick) | `ctrl-tab` | `⌃Tab` | as VS Code; the popup lists the workspace's tabs |
| Workspaces, most recent first | ``ctrl-` `` | ``⌃` `` | as ``⌘` `` steps a Mac's windows |
| Sidebar | leader `b` | leader `b`, `⌘B` | `⌘B` as in Codex and Cursor; not `ctrl-b` on Windows, which is Vim's page up |

The Electron build must also drop the default menu accelerators that would swallow these keys (`ctrl-w`,
`ctrl-tab`, `ctrl-shift-a`, `cmd-k` in some menus) by building its own application menu (G3).

## 6. Where the build does not yet follow this

- **Search in the chat transcript matches within one run of text.** A phrase split by formatting (inline code,
  bold, a link) is not found as a whole; each part is.
- **Search is literal.** No regular expressions, no `*` / `#` (search for the word under the cursor), no `:s`.
- **One register outside the code editor.** The small fields (a menu's search, a dialog) have no named registers, no explicit `"+` / `"*`, and `p` in VISUAL does not replace the selection; the code editor has all of these, as Vim does, and every composer and the edit box are the code editor.
- **Counts stop at the edges they knew before**: `5j` past a reader's last line goes to the field below (rule 7)
  like `j` does, and a count before `G` in the chat transcript is ignored.
- **App NORMAL `k` in a chat** enters the transcript reader (and `enter` goes back to the composer), so there only
  `j`, the arrows, `o` / `O` move and open the sidebar cursor; in the mockup `k` moves the cursor up too.
- **The mockup** still has the old behaviour (Settings' `H` / `L`, a model selector with a search field whose
  `h` / `l` change effort, no counts or search in readers); the build follows this document.
