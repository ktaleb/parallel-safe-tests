#!/usr/bin/env bash
cd /work/repo
echo "### H. PgBouncer (transaction mode) as [database] host, new worktree wt20"
sed -i 's/^host = "pg"/host = "bouncer"/' .worktree.toml; git commit -qam bouncer
git worktree add -q /work/wt20 -b wt20
(cd /work/wt20 && werksfeer 2>&1 | grep -E 'ERROR|WARN' | grep -v 'build cache')
grep TEST_DATABASE_NAME /work/wt20/.envrc
(cd /work/wt20 && set -a && source .envrc && set +a && DATABASE_URL=postgres://lab:labpw@bouncer:5432/x REDIS_URL= npm test -s | tail -2)
