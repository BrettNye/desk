# desk

Coloured Windows Terminal tabs, one git worktree per tab. Run several Claude Code sessions on one repo without them stepping on each other.

## Install

You need:

- Windows 11
- Windows Terminal (without it, only [`--in-place`](#using-the-terminal-you-are-in) works)
- Git for Windows
- Node 22 or later

Clone desk into your home folder. In PowerShell or Git Bash:

```powershell
cd ~
git clone https://github.com/BrettNye/desk.git desk
```

In cmd, use this instead:

```cmd
cd %USERPROFILE%
git clone https://github.com/BrettNye/desk.git desk
```

Then add the `desk` folder to your PATH, for example `C:\Users\someone\desk`. Open a new window after you change PATH.

After that, `desk` works in PowerShell and cmd (it runs `desk.cmd`), and in Git Bash (it runs `desk`).

## First run

Go to a git repo and run:

```
desk feature
```

desk opens a new Windows Terminal tab with its own git worktree. The worktree is a separate folder with its own checkout of the repo, so one Claude session does not touch another's files.

Each tab uses a slot. A slot is a folder named `<repo>.desk/feature1`, next to your repo. The first `desk feature` takes `feature1`, the next one takes `feature2`, and so on.

When you close the tab, its slot is free again. Run `desk feature` once more and it reuses that slot.

## desk --init

Run this inside a repo to set its desk settings:

```
desk --init
```

It first prints the current settings and the base branch. If `claude` is installed, it asks:

```
Let claude read this repo and suggest settings? [y/N]
```

Answer `y` to get suggestions. Claude only reads files in the repo. The run uses your own Claude account, the same one you use for everything else.

For each suggestion you can choose `a` (accept), `e` (edit) or `s` (skip). The suggestions cover `desk.copy`, `desk.setup` and `desk.base`.

Accepted settings are written to the repo's local git config, so they stay with that repo and nowhere else. Run `git config --local --list` to see them.

Last, desk asks for a Windows Terminal profile for the tabs, if you have not saved one yet. Leave it blank to keep the default profile.

## desk --doctor

If something does not work, run this first, in a repo or anywhere else:

```
desk --doctor
```

It checks what desk needs and prints one line per check: `ok`, `warn` or `FAIL`. It checks that git, Windows Terminal (`wt.exe`), Node 22 or later and `claude` are installed, that your `contexts.json` reads and each account folder in it exists, that every MCP profile a role uses exists, and that your saved Windows Terminal profile exists. Inside a repo it also checks the repo's desk settings: that the base branch exists and that each `desk.copy` file is in the main checkout.

A missing Windows Terminal is a `warn`, because `--in-place` works without it.

It changes nothing. It exits with 1 if any check is `FAIL`, so a script can use it.

## Roles and groups

A role sets the colour of a tab. The built-in roles are `spec`, `feature` and `bug`.

Open a role with its name, and add stars for more tabs of that role:

```
desk "spec,feature**,bug"
```

That opens one spec tab, three feature tabs and one bug tab. Keep the list in quotes, so Git Bash does not read the stars as wildcards.

To see the roles you have, run:

```
desk --roles
```

To add your own role, give it a colour:

```
desk --register review --color 16A085
```

To save a set of roles as a group, then open the group later:

```
desk --group weekly --roles "spec,feature**,bug"
desk --group weekly
```

Add `--print` to see the `wt` command desk would run, without opening the tabs:

```
desk --print feature
```

`desk --groups` lists the saved groups. `desk --ungroup NAME` removes one.

## Starting a tab on a prompt

To start Claude on a written brief, give desk a file:

```
desk feature --prompt-file brief.md
```

desk opens a new tab, sets it up as usual, and starts Claude with the brief. When you quit Claude, the tab stays open at the shell. For a short brief, put the text on the command line instead:

```
desk feature --prompt "Fix the failing login test"
```

A prompt goes to one tab only, so give one role, and no stars. desk copies the brief when it runs, so you can edit or delete the file after. It keeps the copies in `~/.config/desk/prompts`, or in the folder named by `DESK_PROMPTS`.

To use a named worktree, put the name after the role:

```
desk feature:login-fix --prompt-file brief.md
```

Git cannot check out one branch in two worktrees. So when the brief is for work in parallel with the tab you are in, give it a new branch name. A new worktree starts from the default branch (or `desk.base`), not from the branch you are on. So it does not see your uncommitted changes or unmerged commits. When the brief needs that work, use `--here` instead.

To carry on in the same worktree instead, run this from inside a desk tab:

```
desk --here --prompt-file brief.md
```

desk opens a new tab on the same worktree and role, with a fresh Claude session on the brief. Nothing is checked out or copied, so your uncommitted work stays. The new tab takes over the lock. Close the old tab yourself.

`--here` runs only from a desk tab. If another open tab holds the worktree, desk refuses; add `--force` to go ahead. From a tab opened by an older version of desk, which has no `DESK_TAB`, you also need `--force`.

## Using the terminal you are in

desk normally opens a new Windows Terminal tab. To get a slot in a terminal that Windows Terminal does not own, such as the terminal panel in VS Code or in the Claude desktop app, add `--in-place`:

```
desk feature --in-place
```

desk prepares the slot as usual, then turns the terminal you are in into the desk tab. It works from PowerShell, cmd and Git Bash, and the desk shell is Git Bash in each case. Type `exit` to free the slot and go back to the shell you came from.

It takes one role or `role:name`, and works with `--prompt` and `--prompt-file`. The account, MCP profile and `desk.setup` are the same as in a new tab. The terminal keeps its own title and colour.

If the terminal is already a desk tab with a slot, desk refuses. Type `exit` first, or use another terminal. It also refuses together with `--here`: you are already in that worktree, so run `claude` there.

In cmd, if you press Ctrl+C while desk is still starting, cmd may ask `Terminate batch job (Y/N)?` when you leave the shell. Either answer is fine.

## Cleaning up

See the state of the worktrees in this repo:

```
desk --status
```

Each line is one worktree: open or free, the tab's process id, the slot, its branch, how many commits it is ahead of and behind the base branch, and whether it has uncommitted changes:

```
open  48120   feature1       feat/search-filters      +3 -12    dirty
free  -       feature2       (detached)               +0 -4     clean
last fetch: 25 min ago
```

The base branch is `desk.base` if you set it, else the default branch. `--status` does not fetch, so the counts are as of the last fetch, shown on the last line. `?` in place of the counts means the base branch could not be found, `?` in place of `clean` means git could not read the worktree, and `missing` means its folder is gone. A worktree that `--prune` leaves alone is marked `locked` or `kept` (see below).

In a big repo with many worktrees the full list takes a while, because git has to check every file. To see less, faster:

```
desk --status --open
desk --status --stale
```

`--open` shows only the worktrees open in a tab. `--stale` shows only closed, clean worktrees with no commits of their own, and those whose folder is gone. Add `--json` to any of these to get the rows as JSON for a script.

Remove the worktrees you no longer need:

```
desk --prune
```

`--prune` lists the worktrees it would remove and asks first. It only removes worktrees that are closed, have no changes, and whose work is safe: merged into the default branch, or still held by another branch, remote branch or tag. A branch whose remote branch was deleted is not enough: if its commits are nowhere else, it stays until you remove it by name with `--force` (its branch is kept even then). Add `--yes` to skip the question. Each worktree in the list says why it is safe to remove: merged into the base branch, held by another branch or tag, or removed by `--force`.

If a worktree cannot be removed, for example because a program still has one of its files open, desk says so and goes on with the rest.

Some worktrees may belong to another tool, or to a job that runs outside a desk tab. desk cannot see that they are in use. To make `--prune` leave them alone, give it their folder names, with `*` for any text:

```
git config --add desk.keep "review-*"
```

To remove one of them anyway, name it with `--force`. A worktree locked with `git worktree lock` is always left alone until you unlock it.

desk also lists the open tabs in `~/.config/desk/tabs`, one file per open tab. When you open tabs, desk deletes the files of tabs that have closed, and its own copies of briefs that are more than 7 days old.

## Tab signals

With several sessions running, desk can show in each tab what its Claude session is doing:

```
desk --signals on
```

Tabs you open after that show a ring in the tab header:

| Ring | Meaning |
|---|---|
| spinning | Claude is working |
| half | Claude is waiting for you: a permission prompt or a question |
| full | Claude has finished, and it is your turn |
| a quarter | the turn stopped on an error |

Windows Terminal draws the ring in one colour, so look at how full it is. Its taskbar button does change colour: yellow for waiting, red for an error. A permission prompt shows the half ring after about six seconds, so one you answer at once does not. After you answer, the ring spins again when the tool has finished.

desk does this with Claude Code hooks that it passes to the sessions in its own tabs. They run beside any hooks you have, and desk does not change your Claude settings. If you start `claude` with your own `--settings`, that session shows no ring.

`desk --signals off` turns it off for tabs you open after that.

## Windows Terminal profile

By default the tabs use your default Windows Terminal profile. To choose another profile for all desk tabs, save its name:

```
desk --wt-profile "Ubuntu"
```

To go back to the default profile, clear it with an empty name. Run this one from cmd or Git Bash, not PowerShell, which drops the empty name:

```cmd
desk --wt-profile ""
```

## Several Claude accounts

If you use more than one Claude account, desk can open each repo on the right one. You list the repo folders and the account folder for each set of repos in a `contexts.json` file.

Put this in `~/.config/desk/contexts.json`:

```json
{
  "contexts": [
    { "name": "work", "paths": ["~/work"], "account": "~/.claude-work" },
    { "name": "home", "paths": ["~/personal"], "account": "~/.claude-home" }
  ]
}
```

Each repo under `~/work` opens Claude on the `~/.claude-work` account. Each repo under `~/personal` opens on `~/.claude-home`. A repo under no context uses the account your shell already has.

To keep the file somewhere else, set `DESK_CONTEXTS` to its path. In cmd:

```cmd
set DESK_CONTEXTS=%USERPROFILE%\desk-contexts.json
```

In PowerShell:

```powershell
$env:DESK_CONTEXTS = "$HOME\desk-contexts.json"
```

When `DESK_CONTEXTS` is set, desk uses that file, even if the file is missing. If the file is missing, desk treats it as having no contexts.

## MCP profiles

An MCP profile is a list of the MCP servers a tab keeps. Each profile is a file named `<name>.json` in `~/.config/desk/mcp`. A tab that has a profile runs claude with only the servers the profile keeps.

To see your profiles and which roles use each one:

```
desk --mcp-profiles
```

To attach a profile to a role when you register it:

```
desk --register feature --mcp work-tools
```

To list the MCP servers for the current repo again, after you add or remove one:

```
desk --mcp-scan
```

## Running Claude headless in a worktree

This is a recipe, not a desk command. Use it when you want a one-off `claude -p` job, such as a review or a fix pass, to run in a desk slot. It works the way desk's own automation does.

Some points, and why:

- Run it from the slot (`cd <repo>.desk/feature1`) and set `CLAUDE_CONFIG_DIR` to the account folder the repo's context names. The job then sees the same settings and skills as the tab.
- Turn off MCP servers with `--strict-mcp-config --mcp-config '{"mcpServers":{}}'`. Each server starts for every session, and a headless job rarely needs one. This also cuts the tokens used at start-up.
- For a read-only job, such as a review, allow only the read tools with `--tools Read,Glob,Grep`.
- For a job that edits files, use `--permission-mode acceptEdits --allowedTools Bash,Edit,Write,Read`. It runs without asking you, and the settings hooks still run, so their denials still count. Do not use `--dangerously-skip-permissions`, because it drops every permission rule. Do not use `--bare`, because it skips the settings hooks.
- Add `--output-format json` when a script will read the result.
- Put the prompt straight after `-p`. The flags `--tools`, `--allowedTools` and `--mcp-config` take several values, so they would take a prompt that came after them.
- From Git Bash, a prompt that starts with `/` (a skill name) gets rewritten into a Windows path. Put `MSYS_NO_PATHCONV=1` in front of the command to stop that.

A read-only review:

```bash
cd ~/work/myrepo.desk/feature1
CLAUDE_CONFIG_DIR=~/.claude-work claude -p "Review the changes on this branch against main. List problems only." --strict-mcp-config --mcp-config '{"mcpServers":{}}' --tools Read,Glob,Grep --output-format json
```

A fix pass that edits files:

```bash
cd ~/work/myrepo.desk/feature1
CLAUDE_CONFIG_DIR=~/.claude-work claude -p "Fix the failing test in test/parse.test.mjs and run it." --strict-mcp-config --mcp-config '{"mcpServers":{}}' --permission-mode acceptEdits --allowedTools Bash,Edit,Write,Read --output-format json
```

## Troubleshooting

Run `desk --doctor` first: it names most setup problems.

**`desk: Git Bash not found`**

desk needs Git Bash, which comes with Git for Windows. Either:

- Install Git for Windows from https://git-scm.com, then open a new window, or
- Point desk at your Git Bash yourself. Run this in PowerShell, using the path to your own `bash.exe`:

  ```
  setx DESK_BASH "C:\Program Files\Git\bin\bash.exe"
  ```

  Then open a new window.
