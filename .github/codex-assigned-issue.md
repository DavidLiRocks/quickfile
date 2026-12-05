# Assigned Issue automation

GitHub Actions records each assignment to the repository owner as a run named
`Codex issue #N`, including Issues opened with the owner already assigned. Set
the repository variable `CODEX_ISSUE_ASSIGNEE` and the receiver's environment
variable of the same name to use a different account.
The workflow runs on GitHub-hosted infrastructure and needs no repository secrets.

The macOS receiver checks those runs every 15 seconds while the Mac is awake.
It confirms the Issue is open and assigned to the configured account, then opens
a dedicated local Codex chat and Git worktree based on the default branch. The
chat works through acceptance criteria, implementation, and validation. For a
large Issue, the main chat creates an ordered plan. The receiver opens a separate
Codex chat and Git worktree for each task. Later tasks start from the previous
task's committed result. The main chat reviews and verifies the combined changes.
The receiver pushes completed changes to a topic branch and opens a draft PR
that links the Issue. Incomplete work stays in its Codex chat
and worktree for review. New chats use worktrees under Codex's local worktree
directory and are associated with the repository's Codex project. The receiver
updates a local `chats.md` with direct links to Issue and task chats, including
when the desktop sidebar has not refreshed. SQLite stores the plan, chat IDs,
and task results so the receiver can resume across restarts.

Chats reply in readable Markdown. The receiver reads a separate, ignored result
file for task plans and PR creation. The receiver prepares npm dependencies from
the local cache so chats can run checks in new worktrees.

The receiver saves the `assigned-issue` permission profile in each worktree's
local `.codex/config.toml` so Codex can reopen that chat. The profile limits writes
to the issue worktree and disables shell networking. The receiver excludes the
generated file through the repository's local Git ignore rules and relinquishes
its connection to each chat when it finishes processing it.

GitHub file attachments are downloaded into the worktree's ignored
`.cache/issue-inputs` directory for reproduction. Assigning a blocked Issue again
resumes its existing chat and any unfinished task chats. A maintainer can also
run the **Codex assigned issue** workflow from the default branch with the Issue
number to retry it. The Issue must be open and assigned to the configured account.

## Run the receiver

Use a macOS account with the repository cloned, GitHub CLI and Git push access
configured, a working local Codex CLI, and the Node version in `.node-version`.
Run one receiver per repository. Pass the checkout and a private state directory
as absolute paths. A macOS LaunchAgent can keep this command running after login.
Set `CODEX_BIN` if `codex` is unavailable on the LaunchAgent's `PATH`.

```sh
node .github/codex-assigned-issue.mjs "$PWD" "$HOME/Library/Application Support/QuickFile Issue Receiver"
```

The health check opens a temporary Codex chat and archives it when it finishes.

```sh
CODEX_ISSUE_PROBE=1 node .github/codex-assigned-issue.mjs "$PWD" "${TMPDIR:-/tmp}/quickfile-issue-probe"
```

The receiver logs the Issue and task chat IDs, errors, and resulting PR URL. Its state
directory holds the SQLite queue and worktrees from older installations. GitHub retains recent
workflow runs while the Mac is offline. A new state directory looks back 24 hours
on its first scan and subsequent scans resume from the saved cursor.
