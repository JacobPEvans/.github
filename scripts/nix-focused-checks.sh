#!/usr/bin/env bash
# Evaluate every flake output, then build the current system's checks.
#
# Usage: nix-focused-checks.sh
# Env:   ALL_SYSTEMS_FLAG      optional; --all-systems to evaluate every declared system
#        FOCUSED_CHECKS_SHARD  optional; "i/n" builds only shard i of n of the checks
#        BASE_DIR              optional; a checkout of the PR's base commit. A check whose
#                              derivation matches the base was already validated there and
#                              is not built. A base that fails to evaluate builds every check.
#        BASE_SHA              optional; the base commit, for the log
set -euo pipefail

# Evaluation errors anywhere still fail here, whatever is built below.
# shellcheck disable=SC2086 # Expands deliberately to zero or one flag.
nix flake check --no-build ${ALL_SYSTEMS_FLAG:-} --print-build-logs --show-trace --keep-going
system="$(nix eval --impure --raw --expr builtins.currentSystem)"

# Each current-system check mapped to its derivation path. `checks` is an
# optional flake output, so a missing output or system yields {}.
# shellcheck disable=SC2016 # Nix, not shell, expands ${...} here.
check_drvs='builtins.mapAttrs (_: check: check.drvPath) (((builtins.getFlake (builtins.getEnv "FLAKE_DIR")).checks or {}).${builtins.currentSystem} or {})'
base_drvs='{}'
if [ -n "${BASE_DIR:-}" ] && [ -d "$BASE_DIR" ]; then
  if ! base_drvs="$(FLAKE_DIR="$(cd "$BASE_DIR" && pwd)" nix eval --json --impure --expr "$check_drvs")"; then
    echo "::warning::Base ${BASE_SHA:-} did not evaluate; building every check."
    base_drvs='{}'
  fi
fi
# shellcheck disable=SC2016 # Nix, not shell, expands ${...} here.
check_names="$(
  FLAKE_DIR="$PWD" BASE_DRVS="$base_drvs" nix eval --raw --impure --expr '
    let
      head = '"$check_drvs"';
      base = builtins.fromJSON (builtins.getEnv "BASE_DRVS");
    in
      builtins.concatStringsSep "\n" (
        builtins.filter (name: (base.${name} or null) != head.${name}) (builtins.attrNames head)
      )
  '
)"
echo "Building $(printf '%s\n' "$check_names" | awk 'NF { n++ } END { print n + 0 }') checks whose derivation differs from ${BASE_SHA:-no base}."

if [ -n "${FOCUSED_CHECKS_SHARD:-}" ]; then
  # Shard i of n builds the checks at 1-based positions p with p % n == i % n.
  # Every position falls in exactly one shard, so shards 1..n cover all checks once.
  if ! [[ "$FOCUSED_CHECKS_SHARD" =~ ^([1-9][0-9]{0,8})/([1-9][0-9]{0,8})$ ]] \
    || [ "${BASH_REMATCH[1]}" -gt "${BASH_REMATCH[2]}" ]; then
    echo "::error::focused_checks_shard must be i/n with 1 <= i <= n, got '$FOCUSED_CHECKS_SHARD'"
    exit 1
  fi
  shard_index="${BASH_REMATCH[1]}"
  shard_count="${BASH_REMATCH[2]}"
  total="$(printf '%s\n' "$check_names" | awk 'NF { n++ } END { print n + 0 }')"
  check_names="$(printf '%s\n' "$check_names" | awk -v i="$shard_index" -v n="$shard_count" 'NF && NR % n == i % n')"
  selected="$(printf '%s\n' "$check_names" | awk 'NF { n++ } END { print n + 0 }')"
  # Self-check: the shard must hold exactly the positions i, i+n, i+2n, ... up to total.
  expected=0
  if [ "$shard_index" -le "$total" ]; then
    expected=$(( (total - shard_index) / shard_count + 1 ))
  fi
  if [ "$selected" -ne "$expected" ]; then
    echo "::error::shard $shard_index/$shard_count selected $selected of $total checks, expected $expected"
    exit 1
  fi
  echo "Shard $shard_index/$shard_count builds $selected of $total checks."
fi

if [ -n "$check_names" ]; then
  check_installables=()
  while IFS= read -r check; do
    check_installables+=(".#checks.${system}.${check}")
  done <<< "$check_names"
  nix build --no-link --print-build-logs --show-trace --keep-going "${check_installables[@]}"
fi
