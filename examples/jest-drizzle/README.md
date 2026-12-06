# Example: Jest + Drizzle

1. `cp .env.example .env` and set `DATABASE_URL`.
2. `npm install`.
3. `npm test`. Run it from two worktrees at once: each gets its own database.

`pst` builds a template with `npx drizzle-kit migrate` (the `drizzle` preset)
and points `DATABASE_URL` at this worktree's clone. Redis is off.
