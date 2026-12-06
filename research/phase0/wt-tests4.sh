#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
echo "### I. through PgBouncer (transaction mode, wildcard db): main .env -> bouncer, setup wt5"
sed -i 's#@pg:5432#@bouncer:5432#' .env
[ -d /work/wt5 ] || git worktree add -q /work/wt5 -b wt5; ln -sf /work/repo/node_modules /work/wt5/node_modules
(cd /work/wt5 && wt setup --no-install 2>&1 | grep -E 'Database|failed|rror')
grep DATABASE_URL /work/wt5/.env && (cd /work/wt5 && REDIS_URL= npm test -s)
sed -i 's#@bouncer:5432#@pg:5432#' .env
echo "### G2. kill -9 of 'wt setup' at increasing delays, one new worktree each"
n=6; for d in 0.05 0.1 0.15 0.2 0.25; do
  git worktree add -q /work/wt$n -b wt$n
  (cd /work/wt$n && exec wt setup --no-install > /tmp/k.out 2>&1) & p=$!; sleep $d; kill -9 $p 2>/dev/null && k=killed || k=finished; wait $p 2>/dev/null
  db=$($PSQL -c "select count(*) from pg_database where datname='fixture_wt$n'")
  reg=$(jq -r --arg p /work/wt$n '[.allocations[]|select(.worktreePath==$p)]|length' .worktree-registry.json)
  env=$(grep -c "fixture_wt$n" /work/wt$n/.env 2>/dev/null || echo 0)
  r=$(cd /work/wt$n && wt setup --no-install 2>&1 | grep -E 'Database|failed|rror' | tr -d '\n')
  echo "delay $d: $k; db exists=$db registry=$reg env-patched=$env; rerun -> $r"
  n=$((n+1))
done
