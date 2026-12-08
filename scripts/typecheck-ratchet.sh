#!/usr/bin/env bash
# Typecheck ratchet: fail if `pnpm -r typecheck` reports more `error TS`
# lines than the checked-in baseline. Lower the baseline as errors are fixed.
set -uo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
baseline_file="${TYPECHECK_BASELINE_FILE:-$root/.github/typecheck-baseline}"
pnpm_cmd="${PNPM:-pnpm}"

baseline="$(tr -d '[:space:]' < "$baseline_file")"
if ! [[ "$baseline" =~ ^[0-9]+$ ]]; then
  echo "Invalid baseline in $baseline_file: '$baseline'" >&2
  exit 2
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

(cd "$root" && $pnpm_cmd -r --no-bail typecheck) >"$log" 2>&1
status=$?
count="$(grep -c 'error TS' "$log" || true)"

grep 'error TS' "$log" || true
echo "typecheck errors: $count (baseline: $baseline, pnpm exit: $status)"

if (( count > baseline )); then
  echo "FAIL: typecheck error count $count exceeds baseline $baseline" >&2
  exit 1
fi
if (( count == 0 && status != 0 )); then
  echo "FAIL: typecheck exited $status without any 'error TS' lines:" >&2
  cat "$log" >&2
  exit 1
fi
if (( count < baseline )); then
  echo "Typecheck improved: lower $baseline_file to $count."
fi
echo "OK: within baseline"
