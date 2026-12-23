#!/usr/bin/env bash
set -euo pipefail

: "$GH_TOKEN"
: "$GH_REPO"

# GitHub server errors are transient: gh exits 1 with an "HTTP 5xx" line on
# stderr. Retry such calls up to three times, pausing per
# RELEASE_TAG_GUARD_RETRY_DELAYS (default "2 5" seconds). Any other error,
# such as HTTP 404 or 403, ends the script at once.
run_gh() {
  local attempt=1 err_file rc=0
  local -a retry_delays
  read -ra retry_delays <<< "${RELEASE_TAG_GUARD_RETRY_DELAYS:-2 5}"
  err_file=$(mktemp)
  while :; do
    rc=0
    gh "$@" 2>"$err_file" || rc=$?
    cat "$err_file" >&2
    if (( rc == 0 )); then
      rm -f "$err_file"
      return 0
    fi
    if grep -Eq 'HTTP 5[0-9][0-9]' "$err_file" && (( attempt <= ${#retry_delays[@]} )); then
      sleep "${retry_delays[attempt - 1]}"
      attempt=$((attempt + 1))
      continue
    fi
    rm -f "$err_file"
    return "$rc"
  done
}

prs=$(run_gh pr list --repo "$GH_REPO" --state merged --label "autorelease: pending" \
  --base develop --limit 1000 --json number,mergeCommit)
rows=$(jq -r '.[] | [.number, .mergeCommit.oid] | @tsv' <<< "$prs")
safe=true

while IFS=$'\t' read -r number sha; do
  [[ -n "$number" ]] || continue
  status=$(run_gh api "repos/$GH_REPO/compare/$sha...main" --jq .status)
  printf 'PR #%s sha=%s status=%s\n' "$number" "$sha" "$status"
  case "$status" in
    ahead|identical) ;;
    *) safe=false ;;
  esac
done <<< "$rows"

printf 'safe=%s\n' "$safe"
