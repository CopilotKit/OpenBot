#!/usr/bin/env bash
# EXPERIMENT (removed before merge): samples the runner's CPU while the browser tests run.
#   bash scripts/ci-cpu.sh start   # in the background, every 2 s, into $RUNNER_TEMP/cpu.log
#   bash scripts/ci-cpu.sh report  # mean busy share of all cores, and per 20 s
set -uo pipefail
log="${RUNNER_TEMP:-/tmp}/cpu.log"
case "${1:-}" in
  start)
    nohup bash -c "while true; do head -1 /proc/stat; sleep 2; done" > "$log" 2>/dev/null &
    echo "cores: $(nproc)"
    ;;
  report)
    awk '
      { idle = $5 + $6; total = 0; for (i = 2; i <= NF; i++) total += $i;
        if (NR > 1) { dt = total - pt; if (dt > 0) {
          v = 100 * (1 - (idle - pi) / dt); s += v; n++; if (v > mx) mx = v;
          acc += v; k++; if (k == 10) { series = series sprintf("%d ", acc / k); acc = 0; k = 0 } } }
        pt = total; pi = idle }
      END {
        if (k) series = series sprintf("%d", acc / k)
        if (n) printf "CPU-BUSY mean %.0f%% max %.0f%% over %d samples; per 20 s: %s\n", s / n, mx, n, series
      }' "$log"
    ;;
esac
