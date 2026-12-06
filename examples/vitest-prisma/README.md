# Example: Vitest + Prisma

1. `cp .env.example .env` and set `DIRECT_URL`.
2. `npm install`, then `npx prisma generate`.
3. `npm test`. Run it from two worktrees at once: each gets its own database.

`pst` builds a template with `npx prisma migrate deploy` (the `prisma`
preset) and gives each of Vitest's 4 workers a clone of it.
