#!/usr/bin/env bash
# Checks the new commits of a push to a public repository on github.com: first for the names on the
# workstation's list, then with gitleaks and configs/gitleaks-push.toml.
# A finding prints its file, line and rule, never the text.
set -euo pipefail

list="$HOME/.config/gh-guard/identifiers.txt"
repo=$(sed -nE 's#^(https://([^@/]*@)?|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+)$#\3#p' <<<"${PRE_COMMIT_REMOTE_URL%/}")
repo=${repo%.git}
[ -n "$repo" ] || exit 0
# Only a repository that the public cannot see is left out.
[ "$(curl -sLo /dev/null -w '%{http_code}' --max-time 3 "https://github.com/$repo")" != 404 ] || exit 0

if [ ! -r "$list" ] || [ ! -s "$list" ]; then
  echo "Refused: the list of names cannot be read: $list" >&2
  exit 1
fi

# Commits that the remote does not have yet.
new=("${PRE_COMMIT_TO_REF:-$PRE_COMMIT_LOCAL_BRANCH}" --not "--remotes=$PRE_COMMIT_REMOTE_NAME")
commits=$(git rev-list "${new[@]}")
[ -n "$commits" ] || exit 0

# A name that the remote already holds is public there, so only the other names count.
names=$(mktemp)
trap 'rm -f "$names"' EXIT
entries() { grep -vE '^[[:space:]]*(#|$)' "$list"; }
public=$(git rev-list --boundary "${new[@]}" | sed -n 's/^-//p')
# shellcheck disable=SC2086
known=$([ -z "$public" ] || git grep -hoIiwFf <(entries) $public || [ $? = 1 ])
entries | grep -vixFf <(sort -u <<<"$known") >"$names" || true

# What a commit's own change is compared with: nothing, its parent, or git's own merge of its parents.
base() {
  # shellcheck disable=SC2046
  set -- $(git rev-list --parents -n 1 "$1")
  case $# in
    1) git hash-object -t tree /dev/null ;;
    2) echo "$2" ;;
    *) git merge-tree --write-tree --allow-unrelated-histories "$2" "$3" | head -n 1 ;;
  esac
}

failed=0
for commit in $commits; do
  [ -s "$names" ] || break
  GITHUB_REPOSITORY=$repo DISCLOSURE_COMMIT=$commit bash "$SHARED_CHECKS/scripts/disclosure-denylist-scan.sh" \
    "$names" "$(base "$commit" || true)" "$SHARED_CHECKS/scripts/disclosure-denylist-allowlist.txt" || failed=1
done

# gitleaks ends with 0 when git cannot read the commits, so its error text counts too.
exec 3>&1
errors=$(gitleaks git --config "$SHARED_CHECKS/configs/gitleaks-push.toml" --redact --no-banner --log-level error \
  --report-format template --report-template "$SHARED_CHECKS/configs/gitleaks-push.tmpl" --report-path - \
  --log-opts="--remerge-diff ${new[*]}" 2>&1 >&3) || failed=1
if [ -n "$errors" ]; then
  echo "$errors" >&2
  failed=1
fi

[ "$failed" = 0 ] || echo "Refused: $repo is public. Remove what is listed above from the commits, then push again." >&2
exit "$failed"
