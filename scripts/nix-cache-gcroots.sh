#!/usr/bin/env bash
# Keep the outputs this runner built for the current system's flake checks
# through the garbage collection that cache-nix-action runs before it saves.
#
# That collection treats every unrooted path as garbage and stops at the size
# cap in no useful order, so without roots it keeps substituted paths a binary
# cache already serves and drops the slow local builds: the next run rebuilt
# them all. This roots only paths built here ("ultimate" in the Nix store),
# within the build closure of the current checks, so outputs of older inputs
# still age out. Roots live under RUNNER_TEMP and end with the job.
#
# Usage: nix-cache-gcroots.sh   (from the flake's directory)
# Env:   RUNNER_TEMP   required; where the root links go
set -euo pipefail

roots="${RUNNER_TEMP:?RUNNER_TEMP is not set}/nix-cache-gcroots"
mkdir -p "$roots"

drvs="$(
  FLAKE_DIR="$PWD" nix eval --raw --impure --expr \
    "builtins.concatStringsSep \"\n\" (builtins.attrValues (import $(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nix-check-drvs.nix))"
)"
if [ -z "$drvs" ]; then
  echo "No checks for this system; nothing to keep."
  exit 0
fi

# --include-outputs lists only outputs that exist, so failed or skipped builds drop out.
mapfile -t built < <(
  printf '%s\n' "$drvs" \
    | xargs nix-store --query --requisites --include-outputs \
    | grep -v '\.drv$' \
    | nix path-info --stdin --sigs \
    | awk '$2 == "ultimate" { print $1 }'
)
if [ "${#built[@]}" -eq 0 ]; then
  echo "No locally built check outputs; nothing to keep."
  exit 0
fi

nix-store --add-root "$roots/built" --realise "${built[@]}" > /dev/null
closure="$(nix path-info --recursive --size "${built[@]}" | awk '{ s += $2 } END { printf "%.1f GiB", s / 2^30 }')"
echo "Kept ${#built[@]} locally built paths ($closure with their runtime closure) for the Nix cache."
