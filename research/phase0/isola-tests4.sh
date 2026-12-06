#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'fixture%'"; }
echo "### F2. after 'git worktree prune' (wt3 deleted by hand earlier)"
git worktree prune; isola down --prune 2>&1 | tail -4; echo "after: $(dbs)"
echo "### F3. a database isola did not create but whose name it computes (fixture_wt9 made by hand, then worktree wt9 came up)"
$PSQL -c "select datname, (select count(*) from pg_class) from pg_database where datname='fixture_wt9'" >/dev/null
echo "marker table I put in fixture_wt9 by hand:"; psql -At postgres://lab:labpw@pg:5432/fixture_wt9 -c "create table if not exists handmade(x int); select 'handmade table present'"
rm -rf /work/wt9; git worktree prune; isola down --prune 2>&1 | tail -3; echo "after removing worktree wt9: $(dbs)"
