# decision-trace

Each round of your chat with Claude Code, beside the chat, with the
decisions Claude asked you about in it, and what you said. Click a decision
to find Claude's words for it in the reply. Branch from the end of any round
to try another path.

```
 the chat                                  │ Decisions                       ✕
                                           │
 > Let's add a cache.                      │   1 · Look at why search is slow.
                                           │   2 ▾ Add a cache to the search.
 ● Redis, or a cache in memory? I'd pick   │       ✓ Use Redis, or a cache in
   memory. I will also add a test unless   │         memory
   you say no.                             │         you picked: memory
                                           │       ✓ Add a test for the cache
 > memory is fine                          │ › 3 … Haiku is listing this round.
                                           │ ──────────────────────────────
 ● Done. Shall I commit it?                │  Round 3 · 16:21
                                           │  Your message: memory is fine
```

decision-trace is a Claude Code plugin. A round is one message you type and
Claude's reply to it. When a reply ends, Haiku reads it and lists the
decisions the reply asks you to make or proposes to you. Each decision is
tied to the exact words of the reply that ask for it. When you send your next
message, Haiku reads that message and marks each decision.

- `✓` you said yes. For a choice, the line below says what you picked.
- `✗` you said no, or you did not answer it.
- `○` waiting for your next message.
- `·` a round with no decisions. It is drawn dim.
- `▸` `▾` a round you can open or close.
- `…` Haiku is working on this round.
- `⚠` the Haiku call failed. It tries again by itself.

A decision that Claude says it will do unless you say no gets `✓` when you
do not answer it. Any other decision you do not answer gets `✗`.

Every round is also a checkpoint. Put the cursor on a round, press `b`, and
a new Claude session starts from the end of that round, in its own folder,
with the chat, the code, and Claude's memory as they were then. The original
session is never changed.

## Install

You need Claude Code 2.1.287 or newer. Plugins with code of their own, like
this one, are early access in Claude Code.

In Claude Code, run:

```
/plugin marketplace add arpxspace/decision-trace-cc
/plugin install decision-trace@decision-trace
```

Then start a new session. The pane opens by itself once the terminal is at
least 144 columns wide. Run `/decision-trace` to open it at any width.

Each round costs two short Haiku calls: one to list the decisions, one to
mark them. See [Privacy](#privacy).

Optional:

- **git** in the folder you work in. Without it, a checkpoint has no code,
  and a branch shares the original folder.
- **tmux**. When Claude runs in tmux, a branch opens in a new tmux window.
  Without tmux, it opens in a new tab of your terminal (see
  [Terminals and systems](#terminals-and-systems)).

## Use it

Talk as you normally do. You don't type anything to make a round.

| Command | Does |
|---------|------|
| `/decision-trace` | Opens the pane on this session's rounds |
| `/decision-trace <session>` | Opens another session's rounds. The start of its id is enough. |

**Click the pane once** to give it the keys. `esc` gives them back to the
prompt.

| Key | Does |
|-----|------|
| `j` `k` or `↓` `↑` | Move between rows |
| click | On a round: open or close it. On a decision: highlight its words in the chat |
| `g` `G` | Jump to the top or bottom |
| `.` | Jump to the latest round |
| `space` | Open or close the round under the cursor |
| `enter` | On a round: open or close it. On a decision: scroll the chat to the reply, and put a colour behind the words that ask for the decision. Press it again to take the colour away. On a branch (`⎇`): open its rounds |
| `b` | Branch from the end of the round under the cursor. It shows the plan and asks first: `y` makes it, `n` cancels |
| `B` | The same, then jump to the new tmux window (a new tab comes to the front by itself) |
| `p` | In a branch: open the rounds it came from |
| `f` | Back to this session's rounds |
| `q` | Close the screen on top, or the pane |

Long titles wrap. The lines at the bottom of the pane say more about the row
under the cursor: for a decision, its kind and Claude's exact words; for a
round, your message.

To stop the pane from opening at the start of every session, turn off
decision-trace's `openAtStart` in `/config`.

## How the mod works

Claude Code can load plugins that carry code: a TypeScript module of hooks
that runs inside Claude Code itself. Claude Code calls these hooks at fixed
moments, such as when a session starts, when you send a message, or when a
turn ends. A hook can answer the moment, or change what happens.
decision-trace is one such module, with no program of its own to install.

```
              Claude Code
 ┌───────────────────────────────────────────────────────────┐
 │                                                           │
 │  you send a message ─────────▶ hooks/register.tsx         │
 │  Claude's turn ends ─────────▶   │                        │
 │                                  │  the hooks module      │
 │  Haiku ◀── list, then mark ───── │  (the one file that    │
 │                                  │   talks to Claude Code)│
 │  the pane ◀── draws ──────────── │                        │
 │  the chat ◀── the highlight ──── │                        │
 └──────────────────────────────────┼────────────────────────┘
                                    │ files and programs, through
                                    │ Claude Code's own tools
                                    ▼
      the rounds file    git          claude -p        tmux
      (one per session)  (snapshots,  (forks the chat  (opens a
                          worktrees)   for a branch)    branch window)
```

### The hooks

| Moment | What the hook does |
|--------|--------------------|
| The session starts | Registers `/decision-trace`. Starts a timer that keeps the pane fresh and starts the Haiku calls. Opens the pane. |
| You send a message | Starts a new round. The message is also saved as the next message of the round before, for Haiku to mark that round. A slash command, or a message you did not type, starts no round. |
| Claude's turn ends | Saves Claude's reply with the round, and takes the round's checkpoint |
| The timer ticks | Starts the Haiku call a round needs: the list when the round has ended, the marks when your next message has come. A failed call is tried again after 30 seconds. |
| A reply in the chat is drawn | Remembers the reply's text. When you picked one of its decisions, draws the reply again with a colour behind the decision's words. |
| The pane is drawn | Draws the rounds with `hooks/view.ts` |
| A key is pressed in the pane | `hooks/view.ts` moves the cursor and opens rounds itself. For anything that reads or changes files, or scrolls the chat, it asks the hooks module. |

### What counts as a decision

Haiku follows these rules when it lists a round's decisions (they are in
`hooks/haiku.ts`):

- A decision counts only if the reply asks you to choose it, asks you to
  confirm it, or proposes it to you.
- Each decision comes with the exact words of the reply that ask for it. A
  decision with no such words is left out.
- Each decision has a kind: a **choice** names options to pick from; a
  **default** is something Claude will do unless you say no; any other
  decision is a **proposal**.
- Things the reply only states, only tells you, or only puts in code are left
  out. So are Haiku's own opinions.

The round's title is one short sentence that starts with a verb, like "Plan
a pane that lists the rounds of a session."

When you send your next message, Haiku reads only that one message, and says
for each decision: approved, rejected, or not answered. A mark never changes
after it is set, even if you change your mind in a later message.

### What is saved, and where

| What | Where |
|------|-------|
| One rounds file per session | macOS and Linux: `~/.local/state/decision-trace/rounds/<session>.json` (or `$XDG_STATE_HOME/decision-trace/rounds`). Windows: `%LOCALAPPDATA%\decision-trace\rounds` |
| Each round | Your message, Claude's reply, your next message, the title, the decisions and their marks, and the state of the two Haiku calls |
| The code at the end of each round | A git commit of the working folder, uncommitted and new files included. It is kept under a hidden ref, `refs/decision-trace/checkpoints/<session>/r<round>`. It is built in a temporary index, so your branch, staging area, stash, and log never change. Files git ignores are left out. |
| Claude's memory at the end of each round | A copy of the project's memory folder, in the state folder under `checkpoints/` |
| Where the round ends in the chat | The id of the last chat row of Claude's reply. A branch cuts the chat there. |

### Privacy

- **What leaves your computer.** Each round sends two Haiku calls to
  Anthropic. The first holds your message and Claude's whole reply. The
  second holds the round's decisions, Claude's words for them, and your next
  message. Making a branch sends one more: the fork step resumes the chat with
  `claude -p`, which sends the chat, up to the end of the round, to
  Anthropic, as any resumed session does. It is one short Haiku reply.
- **Who can read the files.** On macOS and Linux, the state folder is made
  readable by you alone (`chmod 700`) before anything is written to it. On
  Windows, `%LOCALAPPDATA%` is already your own.
- **Your messages and Claude's replies are kept.** A rounds file saves each
  message you typed and each reply in full. They stay in the rounds file after
  you delete the chat from Claude Code.
- **Snapshots keep files git does not ignore, untracked ones included.** If
  you never added a secret file (like `.env`) to `.gitignore`, a snapshot
  saves a copy of it in `.git`, and the copy stays after you delete the
  file. Normal `git push` does not send the hidden refs, but
  `git push --mirror` does. Keep secrets in `.gitignore`.
- **Branches copy what `.worktreeinclude` names**, like `.env`, into the
  branch's folder in the state folder.

To remove everything decision-trace saved for a repo, and then the rounds,
checkpoints, and branch folders (macOS and Linux):

```sh
git for-each-ref --format='%(refname)' refs/decision-trace | xargs -n 1 git update-ref -d
git worktree list                        # remove any branch worktrees first: git worktree remove <path>
rm -rf ~/.local/state/decision-trace
```

### Making a branch

```
 b on a round ─▶ the plan, and "Create a branch?" ─▶ y
                                                    │
   1. the code     git worktree from the snapshot, in the state folder's
                   worktrees/<project>/<name>. Uncommitted work comes back
                   as uncommitted. Files your .worktreeinclude names
                   (like .env) are copied in.
   2. the chat     claude -p --resume <session> --fork-session
                   --resume-session-at <row>: a new session, cut right after
                   Claude's reply in that round. One short reply from Haiku,
                   with no tools and no hooks.
   3. the memory   the saved copy, in the new folder's own memory folder
   4. the rounds   the rounds up to that one, marked "branch of <session>".
                   The last round's marks are open again, for your first
                   message in the branch.
   5. the window   runs claude --resume <new session>: in a new window of
                   the same tmux session when Claude runs in tmux, else in a
                   new tab of your terminal, else the pane shows the command
```

A branch shows up in the original's pane under the round it came from, as
`⎇ <name> · <n> rounds`.

### The files

| File | What it is |
|------|------------|
| `hooks/register.tsx` | The hooks module: the rounds, the Haiku calls, the pane, the highlight in the chat, `/decision-trace`, and the actions behind the keys |
| `hooks/rounds.ts` | The rules for changing rounds: start, end, the Haiku calls and their retries, marks, a branch's first rounds, and finding a quote in a reply |
| `hooks/haiku.ts` | What Haiku is asked: the two prompts and the shape of their answers |
| `hooks/view.ts` | The pane's screen: layout, cursor, opening rounds, wrapping, and the lines at the bottom |
| `hooks/files.ts` | Rounds on disk, where things are on each system, and copying any kind of file |
| `hooks/checkpoint.ts` | The git snapshot and the memory copy |
| `hooks/branch.ts` | Planning and making a branch |
| `hooks/chat.ts` | Claude Code's chat: a round's reply, and where the chat is cut |

## Terminals and systems

The pane is drawn by Claude Code, so it works in any terminal that Claude
Code runs in. A few things depend on your setup.

- **The keys need the fullscreen layout.** There, the pane sits beside the
  chat, and a click gives it the keys. Without the fullscreen layout, the
  pane sits above the prompt, and Claude Code does not pass clicks to it: you
  can read the rounds, but not use the keys. To turn the fullscreen layout
  on, set `"tui": "fullscreen"` in `~/.claude/settings.json`.
- **Inside tmux, turn the mouse on** (`set -g mouse on`). Without it, tmux
  keeps clicks for itself, and the pane never gets the keys.
- **The pane opens by itself only from 144 columns.** Below that, run
  `/decision-trace`.
- **Fonts.** The pane uses symbols (`· ▸ ▾ ✓ ✗ ○ … ⚠ ⎇ ›`). Most
  programming fonts draw them one cell wide. A font that draws them wider
  moves the text after them.
- **macOS and Linux** are tested. Windows under WSL works as Linux does.
- **Windows without WSL** should work, but has not been tested yet. Files are
  copied with `robocopy`, which ships with Windows.

### Where a branch opens

When Claude runs in tmux, a branch opens in a new window of the same tmux
session. Otherwise it opens in a new tab of the terminal Claude Code runs in:

| Terminal | Opens |
|----------|-------|
| iTerm2 | a new tab in the current window |
| Terminal (macOS) | a new window, since Terminal cannot open a tab from a script |
| Windows Terminal | a new tab, with `wt`. It starts `claude.exe` itself, so it needs the native install of Claude Code. |
| WezTerm | a new tab, with `wezterm cli spawn` |
| kitty | a new tab, with `kitty @ launch`. Turn on `allow_remote_control` in `kitty.conf` first. |
| GNOME Terminal | a new tab |
| Konsole | a new tab |

In any other terminal (Ghostty, the VS Code terminal, and others), the pane
shows the command that starts the branch, ready to paste.

On macOS, the first tab may make macOS ask whether Claude Code may control
iTerm2 or Terminal. Say yes, or the tab cannot open.

## Limits

- Haiku can miss a decision, or list one the reply did not really ask. It
  can also mark a decision wrong.
- The highlight needs the reply to have been drawn in the chat since the
  plugin loaded. If it was not (after a resume, for example), the pane asks
  you to scroll to it. The paragraph with the highlight is
  drawn as plain text while the highlight is on, so its bold and code marks
  are gone until you press `enter` again.
- A turn that Claude starts by itself (after a background task ends, for
  example) is not a round, so its decisions are not listed.
- In a branch, the rounds it got from the original session cannot be
  branched from. Branch from them in the original session.
- Trees saved by version 0.2 and older are not shown.
- Claude Code's API for plugins with code is early access, and may change
  between releases.
- Branching uses Claude Code files and one flag that are not documented: the
  session files in `~/.claude/sessions`, the chat files in
  `~/.claude/projects`, and `--resume-session-at`. A Claude Code update could
  change them.
- Views of every git ref (`git log --all`, `gitk --all`, lazygit's full
  graph) show the checkpoints, as `decision-trace checkpoint: …`. Normal
  `git log`, `git status`, `git branch`, and `git push` do not.
- Checkpoints and branch folders stay until you remove them. There is no
  cleanup command yet; [Privacy](#privacy) shows how to remove them by hand.

## Develop

```sh
git clone https://github.com/arpxspace/decision-trace-cc
cd decision-trace-cc
claude --plugin-dir .            # a session with the plugin loaded from here
```

In that session, saving a file reloads the plugin.

```sh
claude plugin validate .          # checks the manifest and the hooks module
claude plugin test .              # the tests in tests/
bun test dev/                     # checkpoints and branches against real git
```

Claude Code writes the API's types to `.claude-plugin/types/` when it loads
the plugin. After that, `tsc -p .` type-checks the code (TypeScript 5.4 or
newer).

## License

MIT. See [LICENSE](LICENSE).
