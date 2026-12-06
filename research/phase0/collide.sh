#!/usr/bin/env bash
# collide.sh N CMD... : run CMD in wt1, wt2, wt3 at the same time, N rounds.
# Prints one line per round and a total. A round fails if any of the three fails.
N=$1; shift
fail=0
for round in $(seq 1 "$N"); do
  pids=(); for i in 1 2 3; do (cd /work/wt$i && "$@" > /tmp/out.$i 2>&1) & pids+=($!); done
  st=""; bad=0; for idx in 0 1 2; do if wait "${pids[$idx]}"; then st+="P"; else st+="F"; bad=1; fi; done
  [ $bad = 1 ] && fail=$((fail+1))
  echo "round $round: $st"
  [ "$round" = 1 ] && for i in 1 2 3; do sed 's/^/  wt'$i': /' /tmp/out.$i | grep -E 'fixture|rror' | head -3; done
done
echo "TOTAL: $fail of $N rounds failed"
