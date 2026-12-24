set -u
safaridriver -p 4555 & D=$!
sleep 2
for round in 1 2 3; do for mbit in $MBITS; do for v in main cure; do
  echo "RESULT $(node long.mjs rt-$v.js --player ../packages/player/dist/hyperframes-player.global.js --mbit $mbit --safari --label $v-$round 2>&1 | tail -1 | cut -c1-700)"
done; done; done
kill $D
