# AGENTS.md

Track this file in Git. Changes to `AGENTS.md` follow the same workflow as all other repository changes.

## Personal preferences

If `AGENTS.override.md` exists at the repository root, read it unless it is already loaded. Apply its personal preferences as a supplement to these shared rules. If it is absent, continue without creating it. Keep the file local and never commit it.

[Codex loads only one instruction file per directory](https://developers.openai.com/codex/guides/agents-md/) and prefers `AGENTS.override.md`. Start your local file with the following instruction to keep the shared rules active.

> Read and follow `AGENTS.md` at the repository root before applying the preferences below. This override is already loaded.

## Task threads

Use a separate thread for each task. Keep follow-up requests, verification, and pull request discussions for the same task in its original thread.

Use `Type · Target version · Summary` for thread titles. Keep the summary brief.

- `Feature · 0.5.0 · Batch sharing`
- `Optimization · 0.5.0 · Faster PDF loading`
- `Fix · 0.5.0 · Blank preview`

## Git and GitHub

Use the appropriate skill for every Git and GitHub operation, including work on issues, branches, commits, and pull requests (PRs). Do not use browser or desktop graphical interfaces for these operations.

Write all Git and GitHub content in English, including branch and tag names, commit messages, issue and PR titles and descriptions, comments, reviews, and release notes.

Follow these steps in every task thread so that the task, branch, commits, and PR can be traced back to one another.

1. **Link the task.** Before starting work, identify the GitHub issue or task ticket. Reuse an existing record when possible. Define the scope and acceptance criteria.
2. **Use a task branch.** Continue on the existing task branch if one exists. Otherwise, create one from the latest target branch. Codex branches use the `codex/` prefix by default, for example `codex/issue-42-fix-preview`. Use Git worktrees as needed to isolate parallel tasks.
3. **Commit and verify.** Limit commits to the task and explain the purpose of each change in the commit message. Run the relevant checks in [CONTRIBUTING.md](CONTRIBUTING.md).
4. **Merge through a PR.** Link the issue or ticket and describe the changes and verification results. If the PR fully resolves a GitHub issue, use a closing keyword such as `Closes #42` so GitHub closes the issue when the PR merges into the default branch. For partial work, reference the issue number without a closing keyword and leave it open for follow-up.
