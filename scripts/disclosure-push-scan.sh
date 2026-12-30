#!/usr/bin/env bash
# Checks the new commits of a push to a public repository on github.com, with their messages and file names: first for
# the names on the workstation's list, then with gitleaks and configs/gitleaks-push.toml.
# A finding prints its file, line and rule, never the text.
set -euo pipefail

list="$HOME/.config/gh-guard/identifiers.txt"
repository() {
  sed -nE 's#^(https://([^@/]*@)?|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+)$#\3#p' <<<"${1%/}" | sed 's/\.git$//'
}
repo=$(repository "$PRE_COMMIT_REMOTE_URL")
[ -n "$repo" ] || exit 0
# Only a repository that the public cannot see is left out.
[ "$(curl -sLo /dev/null -w '%{http_code}' --max-time 3 "https://github.com/$repo")" != 404 ] || exit 0

if [ ! -r "$list" ] || [ ! -s "$list" ]; then
  echo "Refused: the list of names cannot be read: $list" >&2
  exit 1
fi
command -v gitleaks >/dev/null || { echo "Refused: gitleaks is not installed." >&2; exit 1; }

# Commits that the repository does not have yet, going by every remote that is this repository.
new=("${PRE_COMMIT_TO_REF:-$PRE_COMMIT_LOCAL_BRANCH}" --not)
shopt -s nocasematch
for remote in $(git remote); do
  [[ "$(repository "$(git remote get-url "$remote")")" != "$repo" ]] || new+=("--remotes=$remote")
done
commits=$(git rev-list "${new[@]}")
[ -n "$commits" ] || exit 0

messages=$(mktemp -d)
names=$(mktemp)
trap 'rm -rf "$messages" "$names"' EXIT

# A name that the repository already holds is public there, so only the other names count.
entries() { grep -vE '^[[:space:]]*(#|$)' "$list"; }
public=$(git rev-list --boundary "${new[@]}" | sed -n 's/^-//p')
known=$(for commit in $public; do
  git grep -hoIiwFf <(entries) "$commit" || [ $? = 1 ]
  git ls-tree -r --name-only --full-tree "$commit" | grep -oiwFf <(entries) || [ $? = 1 ]
done)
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
  git log -1 --format=%B "$commit" >"$messages/message-of-${commit:0:12}"
  [ -s "$names" ] || continue
  result=$(GITHUB_REPOSITORY=$repo DISCLOSURE_COMMIT=$commit bash "$SHARED_CHECKS/scripts/disclosure-denylist-scan.sh" \
    "$names" "$(base "$commit" || true)" "$SHARED_CHECKS/scripts/disclosure-denylist-allowlist.txt") || true
  # Only the last line of a finished scan means clean: bash 3.2 can end a broken one with 0.
  [[ "$result" == "Disclosure denylist: 0 hits." ]] || { echo "$result"; failed=1; }
done

leaks() {
  gitleaks "$@" --config "$SHARED_CHECKS/configs/gitleaks-push.toml" --redact --no-banner --log-level error \
    --report-format template --report-template "$SHARED_CHECKS/configs/gitleaks-push.tmpl" --report-path - 2>&1 >&3
}
# gitleaks ends with 0 when git cannot read the commits, so its error text counts too.
exec 3>&1
errors=$(leaks git --log-opts="--remerge-diff ${new[*]}") || failed=1
errors+=$(cd "$messages" && leaks dir .) || failed=1
if [ -n "$errors" ]; then
  echo "$errors" >&2
  failed=1
fi

[ "$failed" = 0 ] || echo "Refused: $repo is public. Remove what is listed above from the commits, then push again." >&2
exit "$failed"
