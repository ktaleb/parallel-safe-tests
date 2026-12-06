#!/usr/bin/env bash
cd /work/repo
echo "### C. setup wt2, wt3 one at a time, while the MAIN checkout's suite is running"
(cd /work/repo && npm test -s > /tmp/main.out 2>&1; echo "main exit $?" >> /tmp/main.out) &
sleep 0.5
for i in 2 3; do (cd /work/wt$i && wt setup --no-install 2>&1 | grep -E 'Database|failed'); grep DATABASE_URL /work/wt$i/.env; done
wait; echo "-- main checkout's suite:"; cat /tmp/main.out
echo "### D. 50 concurrent rounds, Postgres + Redis (wt isolates only Postgres here)"
bash /phase0/collide.sh 50 npm test -s | tail -1
echo "### E. 50 concurrent rounds, Postgres only (REDIS_URL blanked)"
bash /phase0/collide.sh 50 env REDIS_URL= npm test -s | tail -1
