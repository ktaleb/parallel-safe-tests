#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
echo "### F. two runs in the SAME worktree (wt1) at once"
(cd /work/wt1 && REDIS_URL= npm test -s) & (cd /work/wt1 && REDIS_URL= npm test -s) & wait
echo "### G. kill -9 of 'wt setup' 300 ms in (new worktree wt4)"
git worktree add -q /work/wt4 -b wt4; ln -s /work/repo/node_modules /work/wt4/node_modules
(cd /work/wt4 && exec wt setup --no-install > /tmp/wt4.out 2>&1) & p=$!; sleep 0.3; kill -9 $p; wait $p 2>/dev/null
echo "after kill: dbs=[$($PSQL -c "select string_agg(datname,',' order by datname) from pg_database where datname like 'fixture%'")] .env=$(ls /work/wt4/.env 2>&1)"
jq -c 'keys' .worktree-registry.json 2>/dev/null || jq -c '.allocations|keys' .worktree-registry.json
echo "-- rerun setup:"; (cd /work/wt4 && wt setup --no-install 2>&1 | grep -E 'Database|failed|rror')
echo "### H. orphans: delete wt3 by hand, plus a fixture_wt9 database wt never made"
$PSQL -c 'CREATE DATABASE fixture_wt9'
rm -rf /work/wt3
wt prune --dry-run 2>&1 | tail -6
wt doctor 2>&1 | tail -12
echo "-- doctor --fix:"; wt doctor --fix 2>&1 | tail -6
echo "dbs now: $($PSQL -c "select string_agg(datname,',' order by datname) from pg_database where datname like 'fixture%'")"
echo "### I. through PgBouncer (transaction mode): main .env -> bouncer, setup a new worktree wt5"
sed -i 's#@pg:5432#@bouncer:5432#' .env
git worktree add -q /work/wt5 -b wt5
(cd /work/wt5 && wt setup --no-install 2>&1 | grep -E 'Database|failed|rror')
grep DATABASE_URL /work/wt5/.env
sed -i 's#@bouncer:5432#@pg:5432#' .env
