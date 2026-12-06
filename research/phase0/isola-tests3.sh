#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'fixture%'"; }
echo "### F. orphans: delete wt3 by hand; plus fixture_wt9 that isola never made"
$PSQL -qc 'CREATE DATABASE fixture_wt9'; rm -rf /work/wt3
echo "before: $(dbs)"; isola down --prune 2>&1 | tail -4; echo "after:  $(dbs)"
echo "### G. kill -9 of 'isola accessory up' at increasing delays (new worktree each)"
n=5; for d in 0.02 0.05 0.1 0.2 0.4; do
  git worktree add -q /work/wt$n -b wt$n
  (cd /work/wt$n && exec isola accessory up > /tmp/k.out 2>&1) & p=$!; sleep $d; kill -9 $p 2>/dev/null && k=killed || k=finished; wait $p 2>/dev/null
  have=$($PSQL -c "select count(*) from pg_database where datname='fixture_wt$n'")
  r=$(cd /work/wt$n && timeout 60 isola accessory up 2>&1 | head -1)
  echo "delay $d: $k; db existed after kill=$have; rerun -> $r"
  n=$((n+1))
done
echo "### H. PgBouncer (transaction mode) as server_url, new worktree wt20"
sed -i 's#server_url = "postgres://lab:labpw@pg:5432/lab"#server_url = "postgres://lab:labpw@bouncer:5432/lab"#' .isola.toml; git commit -qam bouncer
git worktree add -q /work/wt20 -b wt20; ln -s /work/repo/node_modules /work/wt20/node_modules; cp .env /work/wt20/.env
(cd /work/wt20 && timeout 60 isola up 2>&1 | grep -iE 'database|error|fail' ; isola down >/dev/null 2>&1)
grep DATABASE_URL /work/wt20/.env; (cd /work/wt20 && npm test -s | tail -1)
