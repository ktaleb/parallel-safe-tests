#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname not in ('lab','postgres','template0','template1')"; }
grep REDIS /work/wt1/.envrc
RUN='set -a; source .envrc; set +a; npm test -s'
echo "### C. 50 concurrent rounds, Postgres + werksfeer's REDIS_URL"
bash /phase0/collide.sh 1 bash -c "$RUN" | tail -4
echo "### C2. 50 concurrent rounds, Postgres only (REDIS_URL blanked)"
bash /phase0/collide.sh 50 bash -c "set -a; source .envrc; set +a; REDIS_URL= npm test -s" | tail -1
echo "### D. two runs in the SAME worktree (wt1) at once"
(cd /work/wt1 && bash -c "set -a; source .envrc; set +a; REDIS_URL= npm test -s" | tail -1) & (cd /work/wt1 && bash -c "set -a; source .envrc; set +a; REDIS_URL= npm test -s" | tail -1) & wait
echo "### E. suite running on the template (fixture_test) while a new worktree is set up"
git worktree add -q /work/wt4 -b wt4
(cd /work/repo && DATABASE_URL=postgres://lab:labpw@pg:5432/fixture_test REDIS_URL= npm test -s > /tmp/main.out 2>&1; echo "main exit $?" >> /tmp/main.out) &
sleep 0.5; (cd /work/wt4 && werksfeer 2>&1 | grep -E 'ERROR|WARN' | grep -v 'build cache'); wait; grep -E 'fixture\]|main exit|code' /tmp/main.out
grep TEST_DATABASE_NAME /work/wt4/.envrc
