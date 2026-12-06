#!/usr/bin/env bash
cd /work/repo
echo "### J. werksfeer post-checkout hook installed once; then plain 'git worktree add'"
cp /root/.local/share/werksfeer/hooks/post-checkout .git/hooks/post-checkout
git worktree add /work/wt40 -b wt40 2>&1 | grep -E 'Cloning|ERROR|Preparing' | grep -v 'build cache'
grep TEST_DATABASE_NAME /work/wt40/.envrc
rm .git/hooks/post-checkout
