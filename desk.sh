#!/usr/bin/env bash
# desk.sh — colour-coded Windows Terminal tabs, one git worktree per tab.
#
#   desk.sh [--repo PATH] [--force] [--print] ROLE[:NAME] ...
#   desk.sh [--repo PATH] [--force] [--print] (--prompt TEXT | --prompt-file FILE) ROLE[:NAME]
#   desk.sh [--force] [--print] --here [--prompt TEXT | --prompt-file FILE]
#   desk.sh [--repo PATH] --status   slots with branch, commits ahead/behind base, clean/dirty
#   desk.sh [--repo PATH] --init     walk this repo through its desk.* settings
#   desk.sh [--repo PATH] --doctor   check tools, accounts, MCP profiles and this repo's settings
#   desk.sh [--repo PATH] --prune [--yes] [--force] [NAME|PATH ...]
#   desk.sh --register ROLE [--color HEX] [--no-worktree] [--mcp NAME | --no-mcp]
#   desk.sh --unregister ROLE
#   desk.sh --roles
#   desk.sh --mcp-profiles
#   desk.sh [--repo PATH] --mcp-scan
#   desk.sh --group NAME --roles LIST      save a group
#   desk.sh [--repo PATH] [--print] --group NAME   open one
#   desk.sh --groups | --ungroup NAME
#   desk.sh --wt-profile NAME      save NAME as the Windows Terminal profile of every tab ('' clears)
#
# A LIST is comma-separated, and each * on a role opens one more of it:
# 'spec,feature**,bug' is spec, three features and bug. Any ROLE argument
# takes the same form. Groups live in ~/.config/desk/groups (or
# $DESK_GROUPS), so a group opens the same roles in whichever repo it is
# run from.
#
# ROLE sets the tab colour, and a role is the same colour in every repo.
# Roles beyond the built-ins are registered in ~/.config/desk/roles (or
# $DESK_ROLES); registering a built-in changes its colour. A --no-worktree
# role opens in the repo's main checkout, or the current directory outside
# a repo, and holds no slot, so any number can be open at once.
# --color is needed only for a role not yet known; re-registering a known
# role keeps its colour. --mcp NAME attaches the MCP profile NAME (a file
# <name>.json in ~/.config/desk/mcp, or $DESK_MCP_DIR) to the role; the file
# must exist and parse. Re-registering keeps the profile unless --no-mcp
# clears it. --mcp-profiles lists the profiles and the roles using each;
# --mcp-scan lists this repo's MCP servers afresh (claude mcp list, under
# the account a tab here gets) and rewrites that account's settings files
# for the repo from the new list.
# Bare ROLE takes the first free default slot, <repo>.desk/<role>N, and puts
# it detached at the freshly fetched default branch. A slot with uncommitted
# changes, or commits on no branch, is skipped rather than reset. ROLE:NAME
# takes an existing worktree whose path ends in NAME, else creates
# <repo>.desk/NAME on branch NAME. A slot is taken while the tab that opened
# it is alive: that tab's shell pid sits in <git-dir>/desk.lock. A taken
# NAME is refused unless --force. --print prepares the worktrees but prints
# the wt command instead of running it. --prompt or --prompt-file hands the
# new tab a brief. It opens one tab only, and the brief must not be empty. desk
# copies the brief at once to $DESK_PROMPTS (else ~/.config/desk/prompts), so
# the file may change afterwards. The tab starts claude on it after the usual
# setup and returns to the shell when claude exits. Each repo gets its own window, so a rerun adds tabs to it.
#
# --here, run from inside a desk tab, opens a new tab on that tab's own role
# and worktree, untouched (no copy, setup or checkout), for a fresh session
# on a brief; it takes no roles, and refuses a worktree another live tab holds
# unless --force. It runs only from a desk tab. From a tab opened by an older
# version of desk (no DESK_TAB), or when another open tab holds the worktree,
# add --force. A tab that has a worktree lock has DESK_TAB, the pid in
# desk.lock; --no-worktree tabs write no lock.
#
# --prune removes worktrees that are closed, clean, and whose work is safe:
# merged into the default branch, or held by another branch, remote branch or
# tag (a deleted upstream alone is not proof the work is safe). It
# lists them and asks first; --yes skips the question. Named targets narrow
# the sweep; --force removes a named target whatever its state.
#
# Per repo, in its local git config: desk.base overrides the default branch
# (git config desk.base origin/architect), desk.pool the slot directory,
# relative to the repo root (git config desk.pool worktrees/feature).
# desk.prefix.ROLE puts a branch prefix on a slash-free NAME, so with
# desk.prefix.bug fix/, bug:CRE-1 is worktree CRE-1 on branch fix/CRE-1.
# Each desk.copy path (git config --add, one per file) is copied from the
# main checkout into every slot that lacks it: the gitignored files a fresh
# worktree has none of. desk.setup is a command run in a newly created
# slot's tab before its shell starts (git config desk.setup 'pnpm install').
# desk.mcp names the MCP profile for every role in the repo, beating each
# role's own; set empty (git config desk.mcp ''), it turns profiles off.
#
# Each tab opens on the Claude account of the context the repo is under (its
# account directory, from the contexts file: $DESK_CONTEXTS, else
# ~/.config/desk/contexts.json, else an older config named by $DESKD_CONFIG);
# a context with no account opens on the default
# one. DESK_ACCOUNT=DIR set where desk.sh runs wins over all of them (empty:
# the default account). CLAUDE_CONFIG_DIR does not: every tab exports its own,
# and a tab's account must not follow desk.sh into another context's repo, so
# one set for a repo under a context is ignored with a warning. A repo under no
# context keeps the shell's CLAUDE_CONFIG_DIR. A tab with
# a profile runs claude with only the servers the profile keeps: desk lists
# the account's servers for the repo (claude mcp list, once; --mcp-scan
# refreshes), writes the rest as a deny-list settings file, and the tab's
# claude function passes it as --settings to every session. Subcommands
# (claude mcp list) run untouched, so they list every server; /mcp inside a
# session shows what the profile kept. A --settings of your own replaces the
# profile. When the profile can't be resolved, one desk: warning says why and
# the tab opens as if it had none. --print shows each tab's account and
# profile with its kept and blocked counts and the server list's age.
set -euo pipefail

declare -A COLOR=(
  [spec]='#8E44AD'    # new specs, workflow improvement
  [feature]='#2E86DE' # specs and plans for features in flight
  [bug]='#E67E22'     # pull a ticket, fix it, open the MR
  [review]='#27AE60'  # review an MR, leave feedback
  [merge]='#C0392B'   # apply feedback, verify, merge
)
BUILTIN=" ${!COLOR[*]} "

die() { echo "desk: $*" >&2; exit 1; }
warn() { echo "desk: $*" >&2; }
upath() { cygpath -u "$1"; }

# Runs inside the new tab: --hold ROLE COLOR TEXT [lock] [setup]
# [account=PATH] [mcp=FILE] [prompt=FILE]. exec keeps the pid, so the lock stays valid for
# the life of the interactive shell and goes stale on its own when it exits.
# The prompt draws the role as a segment in DESK_COLOR, the tab's own colour,
# with its label in DESK_TEXT. setup runs the repo's desk.setup here, in the
# tab, where its output shows and a slow install holds up no other tab; a
# failure still opens the shell. The tokens are read one by one, so account=
# and mcp= values may hold spaces: account= becomes CLAUDE_CONFIG_DIR (an
# empty one unsets it: the default account), and mcp= a settings file that
# the claude function below passes to every session. prompt= names a brief
# file: the shell first runs claude on its text, once, then stays interactive.
if [[ ${1:-} == --hold ]]; then
  hold_lock= hold_setup= hold_acctset= hold_account= hold_mcp= hold_prompt=
  for tok in "${@:5}"; do
    case $tok in
      lock) hold_lock=1 ;;
      setup) hold_setup=1 ;;
      account=*) hold_acctset=1 hold_account=${tok#account=} ;;
      mcp=*) hold_mcp=${tok#mcp=} ;;
      prompt=*) hold_prompt=${tok#prompt=} ;;
    esac
  done
  if [[ $hold_lock ]]; then
    echo "$$" > "$(upath "$(git rev-parse --path-format=absolute --git-dir)")/desk.lock"
  fi
  # A tab is a fresh shell of the user's own. Launched from a Claude Code
  # session it would inherit that session's markers, and a claude started in
  # it would take itself for a child session and not save its transcript.
  # CLAUDE_CONFIG_DIR stays unless desk.sh chose the account (account=).
  unset CLAUDECODE CLAUDE_PID CLAUDE_EFFORT
  for v in $(compgen -e); do [[ $v == CLAUDE_CODE_* ]] && unset "$v"; done
  if [[ $hold_acctset ]]; then
    if [[ $hold_account ]]; then export CLAUDE_CONFIG_DIR=$hold_account; else unset CLAUDE_CONFIG_DIR; fi
  fi
  # The panel's process view takes a session's account from this registry:
  # "<pid> <account dir name|default>" under this shell's Windows pid. The
  # exec below starts a new process whose recorded parent is this pid, so it
  # stays an ancestor of every claude started here. Best effort: a failed
  # write never stops the tab.
  tabs_dir=${DESK_TABS_DIR:-$HOME/.config/desk/tabs}
  tab_pid=$(cat "/proc/$$/winpid" 2>/dev/null || true)
  [[ $tab_pid =~ ^[0-9]+$ ]] || tab_pid=$$
  tab_acct=${CLAUDE_CONFIG_DIR:-}
  tab_acct=${tab_acct//\\//}
  tab_acct=${tab_acct%/}
  tab_acct=${tab_acct##*/}
  { mkdir -p "$tabs_dir" && printf '%s %s\n' "$tab_pid" "${tab_acct:-default}" > "$tabs_dir/$tab_pid"; } 2>/dev/null || true
  # The role's MCP profile: every claude session gets the deny-list file via
  # --settings, except subcommands, which take no session settings. A
  # --settings of the user's own replaces it whole rather than relying on how
  # two of them would merge. A function, unlike an alias, reaches subshells
  # and aliases that call claude; `command claude` bypasses it.
  if [[ $hold_mcp ]]; then
    export DESK_MCP_SETTINGS=$hold_mcp
    claude() {
      local a
      for a in "$@"; do
        if [[ $a == --settings || $a == --settings=* ]]; then
          echo "desk: your --settings replaces this tab's MCP profile" >&2
          command claude "$@"; return
        fi
      done
      case ${1:-} in
        mcp|auth|config|doctor|update|install|plugin|setup-token|migrate-installer) command claude "$@" ;;
        *) command claude --settings "$DESK_MCP_SETTINGS" "$@" ;;
      esac
    }
    export -f claude
  fi
  if [[ $hold_setup ]]; then
    cmd=$(git config --get desk.setup || true)
    if [[ $cmd ]]; then
      echo "desk: setting up: $cmd"
      bash -c "$cmd" || echo "desk: setup exited $?; the shell opens anyway" >&2
    fi
  fi
  export DESK_ROLE=${2:-} DESK_COLOR=${3:-} DESK_TEXT=${4:-}
  # The pid desk.lock holds: --here compares a worktree's holder to it.
  export DESK_TAB=$$
  if [[ ! $hold_prompt ]]; then exec bash -il; fi
  # An rc file that reads what bash -il reads, then starts claude on the brief
  # before the first prompt. The quoted heredoc expands nothing here, and the
  # brief is read with read -d '' so quotes, $(...) and trailing newlines
  # reach claude as written.
  export DESK_PROMPT_FILE=$hold_prompt
  rc=$(mktemp)
  cat > "$rc" <<'RC'
rm -f "${BASH_SOURCE[0]}"
[[ -r /etc/profile ]] && . /etc/profile
for f in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [[ -r $f ]]; then . "$f"; break; fi
done
if [[ -r $DESK_PROMPT_FILE ]]; then
  IFS= read -r -d '' desk_p < "$DESK_PROMPT_FILE" || true
  MSYS_NO_PATHCONV=1 claude -- "$desk_p" || true
  rm -f "$DESK_PROMPT_FILE"
else
  echo "desk: prompt file $DESK_PROMPT_FILE is unreadable; no claude started" >&2
fi
unset desk_p f DESK_PROMPT_FILE
RC
  exec bash --rcfile "$rc" -i
fi

# Registered roles, one "ROLE #RRGGBB [no-worktree] [mcp=NAME]" per line.
# MCP maps a role to its MCP profile name.
ROLES=${DESK_ROLES:-$HOME/.config/desk/roles}
declare -A NOWT=() REGISTERED=() MCP=()
if [[ -f $ROLES ]]; then
  while read -r r c rest; do
    [[ $r && $r != \#* ]] || continue
    COLOR[$r]=${c%$'\r'}
    REGISTERED[$r]=1
    for flag in $rest; do
      flag=${flag%$'\r'}
      [[ $flag == no-worktree ]] && NOWT[$r]=1
      [[ $flag == mcp=?* ]] && MCP[$r]=${flag#mcp=}
    done
  done < "$ROLES"
fi
MCP_DIR=${DESK_MCP_DIR:-$HOME/.config/desk/mcp}

# White or near-black, whichever reads better on background $1 (#RRGGBB) by
# the WCAG contrast formula. For any background one of the two reaches
# 4.5:1, so every role label is legible whatever colour it is given.
text_on() {
  local h=${1#\#}
  awk -v r=$((16#${h:0:2})) -v g=$((16#${h:2:2})) -v b=$((16#${h:4:2})) '
    function lin(c) { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ^ 2.4 }
    BEGIN { l = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
            dark = lin(17)
            print (1.05 / (l + 0.05) >= (l + 0.05) / (dark + 0.05)) ? "#FFFFFF" : "#111111" }'
}

# Prints the pid of the live tab holding worktree $1, or nothing. The bash
# check stops a stale lock matching an unrelated process that reused its pid.
holder() {
  [[ -e $1/.git ]] || return 0
  local lock pid
  lock="$(upath "$(git -C "$1" rev-parse --path-format=absolute --git-dir)")/desk.lock"
  [[ -f $lock ]] && read -r pid < "$lock" || return 0
  if [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null \
    && [[ $(cat "/proc/$pid/exename" 2>/dev/null) == */bash ]]; then
    echo "$pid"
  fi
}

repo=. force= print= status= prune= yes= register= color= nowt= unregister= roles=
group= list= groups= ungroup= mcp= nomcp= mcpprofiles= mcpscan= init= doctor=
prompt_set= prompt_text= prompt_file= prompt_copy= here= here_dir=
specs=()
while (($#)); do
  case $1 in
    --repo) repo=${2:?--repo needs a path}; shift 2 ;;
    --force) force=1; shift ;;
    --here) here=1; shift ;;
    --print) print=1; shift ;;
    --status) status=1; shift ;;
    --init) init=1; shift ;;
    --doctor) doctor=1; shift ;;
    --prune) prune=1; shift ;;
    --yes) yes=1; shift ;;
    --register) register=${2:?--register needs a role name}; shift 2 ;;
    --color) color=${2:?--color needs a hex colour}; shift 2 ;;
    --no-worktree) nowt=1; shift ;;
    --mcp) mcp=${2:?--mcp needs a profile name}; shift 2 ;;
    --no-mcp) nomcp=1; shift ;;
    --prompt) prompt_set=1; prompt_text=${2?--prompt needs text}; shift 2 ;;
    --prompt-file) prompt_file=${2:?--prompt-file needs a path}; shift 2 ;;
    --mcp-profiles) mcpprofiles=1; shift ;;
    --mcp-scan) mcpscan=1; shift ;;
    --unregister) unregister=${2:?--unregister needs a role name}; shift 2 ;;
    # Alone, --roles lists the roles; followed by a LIST it saves a group.
    --roles)
      if [[ ${2:-} && $2 != -* ]]; then list=${2// /}; shift 2; else roles=1; shift; fi ;;
    --group) group=${2:?--group needs a name}; shift 2 ;;
    --groups) groups=1; shift ;;
    --ungroup) ungroup=${2:?--ungroup needs a group name}; shift 2 ;;
    --wt-profile) wtp_set=1; wtp=${2?--wt-profile needs a name ('' clears)}; shift 2 ;;
    -h|--help) awk 'NR>=3 && !/^#/ {exit} NR>=3' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) specs+=("$1"); shift ;;
  esac
done

# A brief for the tab: refuse a bad one before anything is created.
PROMPTS=${DESK_PROMPTS:-$HOME/.config/desk/prompts}
[[ $prompt_set && $prompt_file ]] && die "use either --prompt or --prompt-file"
[[ $prompt_set && -z $prompt_text ]] && die "--prompt is empty"
if [[ $prompt_file ]]; then
  [[ -f $prompt_file ]] || die "no such prompt file: $prompt_file"
  [[ -s $prompt_file ]] || die "prompt file $prompt_file is empty"
fi

# Prints file $1 without the line keyed $2, keeping every other line.
without() { [[ -f $1 ]] && awk -v k="$2" '$1 != k' "$1" || true; }

[[ -z $register && ( $mcp || $nomcp ) ]] && die "--mcp and --no-mcp go with --register"

# Dies unless MCP profile $1 is a valid name with a readable shared profile file.
# Values reach node through argv and the environment, never through the source.
check_profile() {
  [[ $1 =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "profile names are lowercase letters, digits and hyphens"
  local lib
  lib=$(cygpath -m "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib/mcp-profiles.mjs")
  DESK_MCP_DIR=$(cygpath -m "$MCP_DIR") node -e '
    import(require("url").pathToFileURL(process.argv[1]).href)
      .then((m) => m.loadProfile({ dir: process.env.DESK_MCP_DIR, context: null, name: process.argv[2] }))
      .catch((e) => { console.error("desk: " + e.message); process.exit(1); });
  ' "$lib" "$1" || exit 1
}

if [[ $register ]]; then
  [[ $register =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "role names are lowercase letters, digits and hyphens"
  [[ $mcp && $nomcp ]] && die "--mcp and --no-mcp contradict each other"
  [[ $color || ${COLOR[$register]:-} ]] || die "--register needs --color, e.g. --color 7f00ff"
  color=${color:-${COLOR[$register]}}
  color=${color#\#}
  [[ $color =~ ^[0-9A-Fa-f]{6}$ ]] || die "colour must be six hex digits, e.g. 7f00ff"
  color="#${color^^}"
  prof=${MCP[$register]:-}
  [[ $nomcp ]] && prof=
  if [[ $mcp ]]; then check_profile "$mcp"; prof=$mcp; fi
  mkdir -p "$(dirname "$ROLES")"
  { without "$ROLES" "$register"; echo "$register $color${nowt:+ no-worktree}${prof:+ mcp=$prof}"; } > "$ROLES.tmp"
  mv "$ROLES.tmp" "$ROLES"
  echo "registered $register $color${nowt:+, no worktree}${prof:+, mcp $prof}"
  exit 0
fi

# Each profile file in the shared directory, with the roles that use it; then
# any profile a role names that has no file.
if [[ $mcpprofiles ]]; then
  declare -A users=() seen=()
  for r in $(printf '%s\n' "${!MCP[@]}" | sort); do
    users[${MCP[$r]}]+="${users[${MCP[$r]}]:+,}$r"
  done
  for f in "$MCP_DIR"/*.json; do
    [[ -f $f ]] || continue
    p=$(basename "$f" .json); seen[$p]=1
    printf '%-16s %s\n' "$p" "${users[$p]:--}"
  done
  for p in $(printf '%s\n' "${!users[@]}" | sort); do
    [[ ${seen[$p]:-} ]] || printf '%-16s %s\n' "$p (missing)" "${users[$p]}"
  done
  exit 0
fi

if [[ $unregister ]]; then
  [[ ${REGISTERED[$unregister]:-} ]] || {
    [[ $BUILTIN == *" $unregister "* ]] && die "$unregister is built in; re-register it to change its colour"
    die "no registered role '$unregister'"
  }
  without "$ROLES" "$unregister" > "$ROLES.tmp"
  mv "$ROLES.tmp" "$ROLES"
  if [[ $BUILTIN == *" $unregister "* ]]; then
    echo "unregistered $unregister; back to its built-in colour"
  else
    echo "unregistered $unregister"
  fi
  exit 0
fi

if [[ $roles ]]; then
  for r in $(printf '%s\n' "${!COLOR[@]}" | sort); do
    src=registered
    [[ $BUILTIN == *" $r "* && -z ${REGISTERED[$r]:-} ]] && src=built-in
    printf '%-12s %s  %-10s%s%s\n' "$r" "${COLOR[$r]}" "$src" "${NOWT[$r]:+  no worktree}" "${MCP[$r]:+  mcp=${MCP[$r]}}"
  done
  exit 0
fi

# Groups, one "NAME LIST" per line.
GROUPS_FILE=${DESK_GROUPS:-$HOME/.config/desk/groups}
# The Windows Terminal profile the tabs use, one line; unset means no -p.
WT_PROFILE_FILE=${DESK_WT_PROFILE_FILE:-$HOME/.config/desk/wt-profile}
wt_profile() { [[ -f $WT_PROFILE_FILE ]] && head -n1 "$WT_PROFILE_FILE" | tr -d '\r' || true; }

if [[ ${wtp_set:-} ]]; then
  if [[ $wtp ]]; then
    mkdir -p "$(dirname "$WT_PROFILE_FILE")"
    printf '%s\n' "$wtp" > "$WT_PROFILE_FILE"
    echo "tabs use the Windows Terminal profile '$wtp'"
  else
    rm -f "$WT_PROFILE_FILE"
    echo "tabs use the default Windows Terminal profile"
  fi
  exit 0
fi

# Appends LIST $1 to the expanded array, one role spec per tab: each trailing
# * repeats the role once more, so 'spec,feature**' is spec feature feature
# feature. Every role must be known.
expanded=()
expand() {
  local item base stars i
  local -a items
  IFS=, read -ra items <<< "$1"
  for item in "${items[@]}"; do
    [[ $item ]] || continue
    base=${item%%\**}
    stars=${item#"$base"}
    [[ $base ]] || die "'$item' names no role"
    [[ $stars =~ ^\**$ ]] || die "'$item': the stars go after the role, e.g. feature**"
    [[ $stars && $base == *:* ]] && die "'$item': a named worktree opens once, so it takes no *"
    [[ ${COLOR[${base%%:*}]:-} ]] || die "unknown role '${base%%:*}' (known: ${!COLOR[*]})"
    for ((i = 0; i <= ${#stars}; i++)); do expanded+=("$base"); done
  done
}

if [[ $list ]]; then
  [[ $group ]] || die "--roles LIST saves a group, so it needs --group NAME"
  [[ $group =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "group names are lowercase letters, digits and hyphens"
  expand "$list"
  ((${#expanded[@]})) || die "the list names no roles"
  mkdir -p "$(dirname "$GROUPS_FILE")"
  { without "$GROUPS_FILE" "$group"; echo "$group $list"; } > "$GROUPS_FILE.tmp"
  mv "$GROUPS_FILE.tmp" "$GROUPS_FILE"
  echo "saved group $group: ${#expanded[@]} tabs (${expanded[*]})"
  exit 0
fi

if [[ $groups ]]; then
  [[ -s $GROUPS_FILE ]] || { echo "no groups saved"; exit 0; }
  awk '{ printf "%-12s %s\n", $1, $2 }' "$GROUPS_FILE" | tr -d '\r'
  exit 0
fi

if [[ $ungroup ]]; then
  [[ -f $GROUPS_FILE ]] && awk -v g="$ungroup" '$1 == g { f = 1 } END { exit !f }' "$GROUPS_FILE" \
    || die "no group '$ungroup'"
  without "$GROUPS_FILE" "$ungroup" > "$GROUPS_FILE.tmp"
  mv "$GROUPS_FILE.tmp" "$GROUPS_FILE"
  echo "removed group $ungroup"
  exit 0
fi

# Opening a group puts its list ahead of any roles also given.
if [[ $group ]]; then
  saved=
  [[ -f $GROUPS_FILE ]] && saved=$(awk -v g="$group" '$1 == g { print $2 }' "$GROUPS_FILE" | tr -d '\r')
  [[ $saved ]] || die "no group '$group' (see --groups)"
  specs=("$saved" "${specs[@]}")
fi

# Outside a git repo only --no-worktree roles can open; need_repo guards the rest.
main=
if common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
  main=$(upath "$common"); main=${main%/.git}
  name=$(basename "$main")
else
  name=$(basename "$(realpath "$repo")")
fi
need_repo() { [[ $main ]] || die "not a git repo: $repo"; }

# Per-repo overrides live in the repo's own git config, never in a tracked file:
#   desk.base  ref to base slots on, when origin/HEAD is not the working branch
#   desk.pool  slot directory relative to the repo root, when the repo expects
#              its worktrees somewhere of its own
#   desk.prefix.ROLE, desk.copy, desk.setup  see the header
# A role starting with a digit is no valid key, so it reads as unset.
setting() { git -C "$main" config --get "desk.$1" 2>/dev/null || true; }

# Copies each desk.copy path from the main checkout into slot $1 unless the
# slot has it already, so a file edited in the slot is never overwritten.
copy_in() {
  local f
  while read -r f; do
    f=${f%$'\r'}
    [[ $f && ! -e $1/$f ]] || continue
    [[ -e $main/$f ]] || { warn "desk.copy: $f is not in the main checkout"; continue; }
    mkdir -p "$(dirname "$1/$f")"
    cp -R "$main/$f" "$1/$f"
  done < <(git -C "$main" config --get-all desk.copy || true)
}
pool=
if [[ $main ]]; then
  pool=$(setting pool)
  if [[ $pool ]]; then pool=$main/$pool; else pool="$(dirname "$main")/$name.desk"; fi
fi

worktrees() {
  git -C "$main" worktree list --porcelain | sed -n 's/^worktree //p' \
    | while read -r wt; do upath "$wt"; done
}

# One fetch per run, and only when something is about to be based on it.
fetched=
fetch_once() {
  [[ $fetched ]] && return
  fetched=1
  git -C "$main" remote get-url origin >/dev/null 2>&1 || return 0
  git -C "$main" fetch -q --prune origin 2>/dev/null || warn "fetch failed; using local refs"
}

base_ref() {
  local b
  b=$(setting base)
  [[ $b ]] && { echo "$b"; return; }
  git -C "$main" symbolic-ref -q --short refs/remotes/origin/HEAD && return
  for b in origin/main origin/master; do
    git -C "$main" rev-parse -q --verify "$b" >/dev/null && { echo "$b"; return; }
  done
  echo HEAD
}

# Why worktree $1 must not be reset or removed, or nothing if it is safe to.
# Detached commits count as saved when any branch or remote ref contains them.
unsafe() {
  [[ -z $(git -C "$1" status --porcelain) ]] || { echo "uncommitted changes"; return; }
  git -C "$1" symbolic-ref -q HEAD >/dev/null && return
  [[ $(git -C "$main" for-each-ref --contains "$(git -C "$1" rev-parse HEAD)" refs/heads refs/remotes) ]] \
    || echo "commits on no branch"
}

# Why worktree $1 must stay when pruning, or nothing if it can go.
keep_reason() {
  [[ $1 == "$main" ]] && { echo "main checkout"; return; }
  [[ -e $1 ]] || return 0
  [[ $(holder "$1") ]] && { echo "open in a tab"; return; }
  local why b
  why=$(unsafe "$1"); [[ $why ]] && { echo "$why"; return; }
  b=$(git -C "$1" symbolic-ref -q --short HEAD) || return 0
  git -C "$main" merge-base --is-ancestor "refs/heads/$b" "$base" && return
  [[ $(other_holder "$b") ]] && return
  [[ $(git -C "$main" cherry "$base" "refs/heads/$b") == *+* ]] || return 0
  echo "branch $b is not merged"
}

# The first ref, short name, other than branch $1 and its own upstream, that
# holds the branch's tip, or nothing. A deleted upstream is not proof: the
# remote branch may have gone without being merged. The work is safe only if
# another ref still holds its tip. The branch's own upstream does not count: a
# pushed branch that is still in progress is held there too, and is not
# finished work.
other_holder() {
  local r up
  up=$(git -C "$main" for-each-ref --format='%(upstream)' "refs/heads/$1")
  while read -r r; do
    [[ $r != "refs/heads/$1" && $r != "$up" ]] && { git -C "$main" rev-parse --abbrev-ref "$r"; return; }
  done < <(git -C "$main" for-each-ref --format='%(refname)' --contains "refs/heads/$1" refs/heads refs/remotes refs/tags)
  return 0
}

# Why worktree $1, which keep_reason cleared, is safe to remove.
safe_reason() {
  [[ -e $1 ]] || { echo "folder gone"; return; }
  local b r
  if ! b=$(git -C "$1" symbolic-ref -q --short HEAD); then
    # The base if it holds the commit, else the first other ref (origin/HEAD
    # shortens to "origin" and names no branch, so it is skipped).
    r=$(git -C "$main" for-each-ref --format='%(refname:short)' \
          --contains "$(git -C "$1" rev-parse HEAD)" refs/heads refs/remotes \
      | awk -v base="$base" '
          $0 == base { print; found = 1; exit }
          $0 !~ /\/HEAD$/ && $0 != "origin" && !first { first = $0 }
          END { if (!found && first) print first }')
    echo "detached, held by ${r:-a branch}"
    return
  fi
  git -C "$main" merge-base --is-ancestor "refs/heads/$b" "$base" && { echo "merged into $base"; return; }
  r=$(other_holder "$b")
  [[ $r ]] && { echo "held by $r"; return; }
  echo "merged into $base (cherry-picked)"
}

# Rescans under the account a tab here would get, lists the servers, and
# rewrites the settings files already written for that account and repo.
if [[ $mcpscan ]]; then
  need_repo
  DESK_MCP_DIR=$(cygpath -m "$MCP_DIR") exec node \
    "$(cygpath -m "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib/tab-context.mjs")" \
    --scan --repo "$(cygpath -m "$main")"
fi

# Read-only checks of the machine, then of the repo when run inside one; exits 1
# on any FAIL. lib/doctor.mjs does the checking; this gathers what it checks.
if [[ $doctor ]]; then
  args=(--mcp-dir "$(cygpath -m "$MCP_DIR")" --wt-profile-file "$(cygpath -m "$WT_PROFILE_FILE")")
  for r in "${!MCP[@]}"; do args+=(--role "$r=${MCP[$r]}"); done
  if [[ $main ]]; then
    args+=(--repo "$(cygpath -m "$main")" --base "$(base_ref)")
    while read -r f; do
      f=${f%$'\r'}
      [[ $f ]] && args+=(--copy "$f")
    done < <(git -C "$main" config --get-all desk.copy || true)
    m=$(setting mcp); [[ $m ]] && args+=(--mcp "$m")
  fi
  exec node "$(cygpath -m "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib/doctor.mjs")" "${args[@]}"
fi

# One row per worktree: open or free, the tab's pid, the slot, its branch,
# commits ahead and behind the base, and clean or dirty. Read-only: it does
# not fetch, so ahead/behind is as of the last fetch, shown in the footer.
if [[ $status ]]; then
  need_repo
  base=$(base_ref)
  # Resolved once, in the main checkout: HEAD (no origin, no desk.base) would
  # mean each slot's own HEAD, so it counts as no base at all.
  bsha=
  [[ $base != HEAD ]] && bsha=$(git -C "$main" rev-parse -q --verify "$base^{commit}" 2>/dev/null || true)
  while read -r wt; do
    pid=$(holder "$wt")
    state=free; [[ $pid ]] && state=open
    if [[ ! -e $wt ]]; then
      printf '%-5s %-7s %-14s %s\n' "$state" "${pid:--}" "$(basename "$wt")" missing
      continue
    fi
    b=$(git -C "$wt" symbolic-ref -q --short HEAD || echo '(detached)')
    ab='?'
    if [[ $bsha ]] && counts=$(git -C "$wt" rev-list --left-right --count "HEAD...$bsha" 2>/dev/null); then
      read -r ahead behind <<< "$counts"
      ab="+$ahead -$behind"
    fi
    clean=clean; [[ -z $(git -C "$wt" status --porcelain 2>/dev/null) ]] || clean=dirty
    printf '%-5s %-7s %-14s %-24s %-9s %s\n' "$state" "${pid:--}" "$(basename "$wt")" "$b" "$ab" "$clean"
  done < <(worktrees)
  # Each worktree has its own FETCH_HEAD, and slots are where people fetch,
  # so the newest of them all is the last fetch.
  common=$(upath "$(git -C "$main" rev-parse --path-format=absolute --git-common-dir)")
  newest=0
  for fh in "$common/FETCH_HEAD" "$common"/worktrees/*/FETCH_HEAD; do
    [[ -f $fh ]] || continue
    t=$(stat -c %Y "$fh"); ((t > newest)) && newest=$t
  done
  if ((newest)); then
    mins=$(( ($(date +%s) - newest) / 60 ))
    if ((mins < 120)); then ago="$mins min"
    elif ((mins < 2880)); then ago="$((mins / 60)) h"
    else ago="$((mins / 1440)) days"; fi
    echo "last fetch: $ago ago"
  else
    echo "last fetch: never"
  fi
  exit 0
fi

# Hands the main checkout to the interactive settings walk-through.
if [[ $init ]]; then
  need_repo
  exec node "$(cygpath -m "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib/init.mjs")"     --repo "$(cygpath -m "$main")" --base "$(base_ref)" --wt-profile-file "$(cygpath -m "$WT_PROFILE_FILE")"
fi

if [[ $prune ]]; then
  need_repo
  fetch_once
  base=$(base_ref)
  mapfile -t all < <(worktrees)
  targets=()
  if ((${#specs[@]})); then
    for t in "${specs[@]}"; do
      [[ -e $t ]] && t=$(realpath "$t")
      hit=
      for wt in "${all[@]}"; do
        [[ $wt == "$t" || $wt == */"$t" ]] && { targets+=("$wt"); hit=1; }
      done
      [[ $hit ]] || die "no worktree matches '$t'"
    done
  else
    targets=("${all[@]}")
  fi

  doomed=() branches=() reasons=()
  for wt in "${targets[@]}"; do
    why=$(keep_reason "$wt")
    if [[ $why && ! ($force && ${#specs[@]} -gt 0 && $wt != "$main") ]]; then
      ((${#specs[@]})) && warn "keeping $wt: $why"
      continue
    fi
    doomed+=("$wt")
    if [[ $why ]]; then reasons+=("removed by --force ($why)"); else reasons+=("$(safe_reason "$wt")"); fi
    # The branch goes too only when its work is proven safe, never on --force.
    b=
    [[ -z $why && -e $wt ]] && b=$(git -C "$wt" symbolic-ref -q --short HEAD) || true
    branches+=("$b")
  done
  ((${#doomed[@]})) || { echo "nothing to prune"; exit 0; }

  for i in "${!doomed[@]}"; do
    echo "  ${doomed[$i]}${branches[$i]:+  (and branch ${branches[$i]})}  — ${reasons[$i]}"
  done
  if [[ -z $yes ]]; then
    [[ -t 0 ]] || die "not a terminal; rerun with --yes to remove these"
    read -rp "Remove ${#doomed[@]} worktree(s)? [y/N] " answer
    [[ $answer == [yY]* ]] || exit 0
  fi
  for i in "${!doomed[@]}"; do
    wt=${doomed[$i]}
    if [[ -e $wt ]]; then
      git -C "$main" worktree remove ${force:+--force} "$wt"
    fi
    [[ ${branches[$i]} ]] && git -C "$main" branch -q -D "${branches[$i]}"
  done
  git -C "$main" worktree prune
  rmdir "$pool" 2>/dev/null || true
  echo "pruned ${#doomed[@]}"
  exit 0
fi

# --here hands this tab's own worktree to a fresh session: the role is the
# tab's, the directory is the checkout it runs in. Resolved before expand so a
# prompt counts it as the one tab, and before any worktree is touched.
if [[ $here ]]; then
  ((${#specs[@]} == 0)) || die "--here takes no roles"
  [[ ${DESK_ROLE:-} ]] || die "--here runs from a desk tab (DESK_ROLE is unset)"
  here_dir=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null) || die "--here runs inside a git worktree"
  here_dir=$(upath "$here_dir")
  h=$(holder "$here_dir")
  if [[ $h && $h != "${DESK_TAB:-}" && -z $force ]]; then
    die "$here_dir is held by another tab (pid $h); --force to take it over"
  fi
  specs=("$DESK_ROLE")
fi
for s in "${specs[@]}"; do expand "$s"; done
specs=("${expanded[@]}")
((${#specs[@]})) || die "no roles given (known: ${!COLOR[*]}); see --help"
if [[ $prompt_set || $prompt_file ]]; then
  ((${#specs[@]} == 1)) || die "--prompt opens one tab; this run opens ${#specs[@]}"
  mkdir -p "$PROMPTS"
  prompt_copy=$(mktemp "$PROMPTS/XXXXXXXX.md")
  # Removed again if the run dies before it hands the tab to wt.exe.
  trap 'rm -f "$prompt_copy"' EXIT
  if [[ $prompt_file ]]; then cp "$prompt_file" "$prompt_copy"; else printf '%s' "$prompt_text" > "$prompt_copy"; fi
fi

# Each tab's MCP profile: the repo's desk.mcp, when set, for every role (set
# empty, it turns profiles off), else the role's own.
ovset= ov=
if [[ $main ]] && ov=$(git -C "$main" config --get desk.mcp 2>/dev/null); then ovset=1; fi
profile_for() { if [[ $ovset ]]; then echo "$ov"; else echo "${MCP[$1]:-}"; fi; }

# One helper call resolves the tab's account and writes a settings file per
# profile wanted. It runs only when a profile is wanted, DESK_ACCOUNT is set
# or deskd.json exists, so a run outside any configured setup costs nothing
# extra. It says a repo is under no context only when a profile is wanted,
# since otherwise the tabs open as they always did. Its warnings start
# "desk: " already. An empty account line means the default account: the
# tab gets account= and unsets CLAUDE_CONFIG_DIR.
declare -A wanted=() MFILE=() MKEPT=() MBLOCKED=() MSKIP=()
for spec in "${specs[@]}"; do
  p=$(profile_for "${spec%%:*}")
  [[ $p ]] && wanted[$p]=1
done
acctset= account= servers_age=
# The contexts file to read, or nothing for "no contexts" (the rule lib/contexts.mjs uses): a set
# $DESK_CONTEXTS is final, else ~/.config/desk/contexts.json, else a set $DESKD_CONFIG is final,
# else ~/.config/desk/deskd.json.
contexts_file() {
  if [[ ${DESK_CONTEXTS:-} ]]; then [[ -f $DESK_CONTEXTS ]] && echo "$DESK_CONTEXTS"; return 0; fi
  [[ -f $HOME/.config/desk/contexts.json ]] && { echo "$HOME/.config/desk/contexts.json"; return 0; }
  if [[ ${DESKD_CONFIG:-} ]]; then [[ -f $DESKD_CONFIG ]] && echo "$DESKD_CONFIG"; return 0; fi
  [[ -f $HOME/.config/desk/deskd.json ]] && echo "$HOME/.config/desk/deskd.json"
  return 0
}
if ((${#wanted[@]})) || [[ ${DESK_ACCOUNT+x} || $(contexts_file) ]]; then
  pargs=()
  for p in "${!wanted[@]}"; do pargs+=(--profile "$p"); done
  rc=0
  ctx=$(DESK_MCP_DIR=$(cygpath -m "$MCP_DIR") node \
      "$(cygpath -m "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib/tab-context.mjs")" \
      --repo "$(cygpath -m "${main:-$(realpath "$repo")}")" "${pargs[@]}") || rc=$?
  if ((rc)); then
    warn "tab-context failed (exit $rc); tabs open without MCP profiles or a chosen account"
    ctx=
  fi
  while IFS=$'\t' read -r k f1 f2 f3 f4 f5; do
    case $k in
      account) acctset=1 account=${f1%$'\r'} ;;
      servers) servers_age=$f1 ;;
      mcp) MFILE[$f1]=$f2 MKEPT[$f1]=$f3 MBLOCKED[$f1]=$f4 MSKIP[$f1]=${f5%$'\r'} ;;
    esac
  done <<< "$ctx"
fi

declare -A claimed=() opened=()
taken() { [[ ${claimed[$1]:-} || $(holder "$1") ]]; }

launcher="$(cygpath -w /)bin\\bash.exe"
self=$(cygpath -w "$(realpath "${BASH_SOURCE[0]}")")
args=() notes=()
wtprof=$(wt_profile)
for spec in "${specs[@]}"; do
  role=${spec%%:*} nm= fresh=
  [[ $spec == *:* ]] && nm=${spec#*:}
  [[ ${COLOR[$role]:-} ]] || die "unknown role '$role' (known: ${!COLOR[*]})"
  hold=(--hold "$role" "${COLOR[$role]}" "$(text_on "${COLOR[$role]}")" lock)

  if [[ $here ]]; then
    dir=$here_dir
    title="$role: $(basename "$here_dir")"
    if [[ ${NOWT[$role]:-} ]]; then title=$role; hold=("${hold[@]:0:4}"); fi
  elif [[ ${NOWT[$role]:-} ]]; then
    [[ $nm ]] && die "$role opens no worktree, so it takes no :NAME"
    dir=${main:-$(realpath "$repo")}
    opened[$role]=$(( ${opened[$role]:-0} + 1 ))
    title=$role
    ((opened[$role] > 1)) && title="$role ${opened[$role]}"
    hold=("${hold[@]:0:4}")
  elif [[ $nm ]]; then
    need_repo
    dir=
    while read -r wt; do
      [[ $wt == */"$nm" ]] && { dir=$wt; break; }
    done < <(worktrees)
    if [[ -z $dir ]]; then
      dir=$pool/$nm
      branch=$nm
      [[ $nm == */* ]] || branch=$(setting "prefix.$role")$nm
      fetch_once
      if git -C "$main" rev-parse -q --verify "refs/heads/$branch" >/dev/null \
        || git -C "$main" rev-parse -q --verify "refs/remotes/origin/$branch" >/dev/null; then
        git -C "$main" worktree add -q "$dir" "$branch"
      else
        git -C "$main" worktree add -q -b "$branch" "$dir" "$(base_ref)"
      fi
      fresh=1
    elif taken "$dir" && [[ -z $force ]]; then
      die "$nm is already open in a tab${claimed[$dir]:+ in this run}; --force to open it anyway"
    fi
    title="$role: $nm"
  else
    need_repo
    n=1
    while :; do
      dir=$pool/$role$n
      if taken "$dir"; then
        :
      elif [[ ! -e $dir ]]; then
        fetch_once
        git -C "$main" worktree add -q --detach "$dir" "$(base_ref)"
        fresh=1
        break
      elif [[ ! -e $dir/.git ]]; then
        die "$dir exists but is not a worktree"
      elif why=$(unsafe "$dir"); [[ $why ]]; then
        warn "skipping $role$n: $why"
      else
        fetch_once
        git -C "$dir" checkout -q --detach "$(base_ref)"
        break
      fi
      n=$((n + 1))
    done
    title=$role
    ((n > 1)) && title="$role $n"
  fi

  if [[ -z $here && -z ${NOWT[$role]:-} ]]; then
    claimed[$dir]=1
    copy_in "$dir"
    if [[ $fresh && $(setting setup) ]]; then hold+=(setup); fi
  fi
  [[ $acctset ]] && hold+=("account=$account")
  p=$(profile_for "$role")
  desc="mcp as configured"
  if [[ $p && ${MFILE[$p]:-} ]]; then
    hold+=("mcp=${MFILE[$p]}")
    desc="mcp $p (${MKEPT[$p]} kept, ${MBLOCKED[$p]} blocked)${ovset:+ (desk.mcp)}${MSKIP[$p]:+ · skipped ${MSKIP[$p]}}${servers_age:+ · servers ${servers_age}d old}"
  fi
  if [[ $prompt_copy ]]; then
    hold+=("prompt=$(cygpath -m "$prompt_copy")")
    desc+=" · prompt $(cygpath -m "$prompt_copy")"
  fi
  notes+=("tab $title: account ${account:-default} · $desc")
  ((${#args[@]})) && args+=(\;)
  args+=(new-tab ${wtprof:+-p "$wtprof"} --title "$title" --tabColor "${COLOR[$role]}"
         --suppressApplicationTitle -d "$(cygpath -w "$dir")"
         "$launcher" "$self" "${hold[@]}")
done

if [[ $print ]]; then
  trap - EXIT   # the printed command names the copy, so it stays
  printf '%s\n' "${notes[@]}"
  printf '%q ' wt.exe -w "$name" "${args[@]}"; echo
else
  wt.exe -w "$name" "${args[@]}"
  trap - EXIT   # the tab owns the copy now
fi
