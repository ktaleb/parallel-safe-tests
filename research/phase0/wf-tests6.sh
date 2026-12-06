#!/usr/bin/env bash
cd /work/repo
sed -i 's/^host = "bouncer"/host = "pg"/' .worktree.toml; git commit -qam direct
echo "### E2. a 20 s session on the test template (fixture_test) while worktree wt30 is set up"
git worktree add -q /work/wt30 -b wt30
(psql postgres://lab:labpw@pg:5432/fixture_test -c 'select pg_sleep(20)' > /tmp/sess.out 2>&1; echo "session exit $?" >> /tmp/sess.out) &
sleep 1; (cd /work/wt30 && werksfeer 2>&1 | grep -E 'Cloning|ERROR' | grep -v 'build cache'); wait; cat /tmp/sess.out
