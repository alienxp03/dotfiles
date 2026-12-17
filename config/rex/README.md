# Rex configuration

**Active:** Lua session picker on **⇧⌘O** (`raptor_lua`) and Lua project picker
on **⇧⌘N** (`raptor_lua_open`). The original Swift picker remains available as
`raptor`.

- `init.lua`: keybindings and integrations.
- `lua/raptor.lua`: standalone native session/project launcher.
- `tests/raptor_test.lua`: session/project regression tests.
- `tests/worktree_test.lua`: worktree action regression tests.
- `tests/pins_test.lua`: persistent session-pin regression tests.
- `tests/recency_test.lua`: persistent session-history regression tests.

Mise dotfiles links `init.lua` and `lua/` into `~/.config/rex/` separately,
leaving installed plugins untouched. The Lua launcher does not depend on the
Raptor checkout, binary, resident host, or state files.

## Shortcuts

| Shortcut | Action |
| --- | --- |
| **⇧⌘O** or **⌃⌘O** | Lua: switch open sessions |
| **⇧⌘N** | Lua: New Session |
| **⌥⌘N** or **⌃⌘N** | Raptor: New Session from Current Folder… |
| **⌃⇧N** | Swift: instant Pi worktree |

The Lua worktree actions (`raptor_lua_worktree_instant` and
`raptor_lua_worktree_named`) are available in the command palette only.

Search directly in Rex's native palette; no fzf or
extra query prompt. The session picker never lists directories or creates sessions.
The project picker shows zoxide's frecency list, excluding known open paths.
Select a directory and press Return to create a session there. You can also enter
an absolute path, `~/path`, or a path relative to the origin terminal. Only the
current session has a right-hand **Current** badge.

Open paths are inferred from terminal working directories across windows/panes,
plus destinations remembered until config reload. Exact paths, not basenames,
establish identity. Different symlink spellings or moving all terminals away
from a project can make it appear unopened. The selected directory is validated
and live paths rechecked before creation; an already open project is switched
to instead. New sessions teach zoxide.

The original Raptor plugin setup/bindings and iOS review fallback are active.
The Lua launcher keeps its own pins.

After a Lua session switch, run `raptor_lua_last` from the command palette to
switch back. Run it again to return. This toggle is separate for each client
and resets when Rex reloads the config.

## Close a session

In **⇧⌘O**, choose **Close current session…**, then confirm. This closes the
current session and stops the programs in all its panes. Cancel returns to the
session picker.

## Session pins

In **⇧⌘O**, choose **Manage pins…**. The native multi-select picker
starts with saved pins checked. Toggle sessions, then press **⌘Return** to save.
Save or Cancel returns to the session picker; it does not switch sessions.
Pinned sessions have a subtle native star and are supplied first. Within pinned
and unpinned groups, sessions selected through Raptor Lua appear most recently
selected first; untracked sessions retain Rex's order. History persists across
config reloads in the same state file as pins. Opening/cancelling the picker does
not change history, and switches made outside Raptor Lua are not tracked. History
save failures warn without preventing navigation. Rex still controls search scoring.
There is no extra shortcut or inline pin handler.

Pins live in `$XDG_STATE_HOME/rex/raptor-pins.json`, defaulting to
`~/.local/state/rex/raptor-pins.json`. The `pins_file` setup option overrides this.
State is independent of the legacy Raptor pins and is saved by atomic rename.
Pins use session IDs, surviving config reloads and session renames—not deletion
and recreation under the same label. Closed sessions are hidden; saving the pin
editor drops closed IDs. Clearing all checkboxes removes all pins. Cancel changes
nothing. Unreadable/corrupt state or failed saves report an error rather than
silently replacing the file. Only sessions are pinnable, not project directories.

## Worktree creation

Both worktree actions use the origin pane’s repository and committed `HEAD`
(frozen before the prompt), not the default branch. Uncommitted changes stay in
the original checkout. Instant names are `task-` plus eight UUID hex digits,
checked for existing local branches with bounded collision retries. The named
action asks only for a branch name; cancellation does nothing and existing or
invalid branch names are rejected.

A new Rex session runs `wt switch --create --base <commit> --execute <shell>`
in its terminal. Worktrunk owns configured path templates, hook execution and
approvals; there is no hidden hook execution, automatic approval, or agent launch.
On success, a shell starts in the new worktree. Failures leave the terminal
visible for inspection—do not retry blindly, since a worktree may already exist.
The new session initially starts in the source repository while Worktrunk runs.

The `wt`, `git`, `uuidgen`, and `shell` setup options accept executable paths.
`worktree_path_prefix` adds directories to `PATH` before hooks run. This Mac
adds the mise shims so hooks can find tools such as `pnpm`.
This Mac’s config uses system Git and `uuidgen`, Homebrew Worktrunk, and
`$SHELL` (default `/bin/sh`). Git, Worktrunk and `uuidgen` must be installed on the server.

## Requirements and checks

Unix/macOS, local Rex server, native prompts (API revision 17+). The config uses
zoxide's mise shim; change the `zoxide` setup option if installed elsewhere.
Missing zoxide does not affect switching; the project picker still accepts paths.
Native pickers show at most 2,000 rows. Rex controls filtering/ranking and
broadcasts prompts to eligible connected apps; the first answer/cancel wins.
Bind actions directly, not through `rex.invoke` wrappers.

```sh
cd ~/.dotfiles
make test-rex
rex config reload
```

The Lua launcher requires no Raptor build or installation. The enabled Swift
bindings still require the original Raptor plugin and binary.
