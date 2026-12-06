#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'fixture%'"; }
echo "### C. 'isola up' in wt2 and wt3 at the same time, then 50 concurrent rounds (Postgres + Redis)"
for i in 2 3; do (cd /work/wt$i && timeout 60 isola up > /tmp/up.$i 2>&1; isola down >/dev/null 2>&1) & done; wait
for i in 1 2 3; do grep -E 'DATABASE_URL|REDIS_URL' /work/wt$i/.env | tr '\n' ' '; echo; done
bash /phase0/collide.sh 50 npm test -s | tail -1
echo "### D. two runs in the SAME worktree (wt1) at once"
(cd /work/wt1 && npm test -s | tail -1) & (cd /work/wt1 && npm test -s | tail -1) & wait
echo "### E. does provisioning touch a suite running on the template (main checkout)?"
git worktree add -q /work/wt4 -b wt4; ln -s /work/repo/node_modules /work/wt4/node_modules; cp .env /work/wt4/.env
(cd /work/repo && REDIS_URL= npm test -s > /tmp/main.out 2>&1; echo "main exit $?" >> /tmp/main.out) &
sleep 0.5; (cd /work/wt4 && timeout 60 isola accessory up 2>&1 | tail -2); wait; tail -2 /tmp/main.out; echo "dbs: $(dbs)"
