# Telling coding agents to use pst

Paste this into your `AGENTS.md` or `CLAUDE.md`:

```markdown
## Running tests

Several agents work in this repository at once, each in its own git worktree,
against ONE Postgres and ONE Redis. Always run tests through pst:

    npx pst exec -- npm test

(`npm test` already does this if its script starts with `pst exec --`.)

- pst gives this worktree its own database, cloned from the current
  migrations, and a Redis block of its own. Never point tests at a shared
  database by hand, and never run `TRUNCATE`/`FLUSHDB` against one.
- If it prints "waiting for this worktree's databases … held by …", another
  run of this same worktree is in progress. Wait; do not kill it.
- Exit code 75 means the run lost its lock and was stopped. Run it again.
- `npx pst doctor` checks the setup; `npx pst status` shows this worktree's
  databases.
```
