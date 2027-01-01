#!/usr/bin/env bash
# Checks the new commits and tags of a push to a public repository on github.com, with their messages and the names of files and refs:
# first for the names on the workstation's list, then with gitleaks and configs/gitleaks-push.toml.
# A finding prints its file, line and rule, never the text; a listed name in a file's path is masked.
# As Git's own pre-push hook it gets the remote and its URL as arguments and every pushed ref on standard input.
# pre-commit hands over the first ref only, in its environment.
set -euo pipefail

list="$HOME/.config/gh-guard/identifiers.txt"
repository() {
  sed -nE 's#^(https://([^@/]*@)?|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+)$#\3#p' <<<"${1%/}" | sed 's/\.git$//'
}
if [ $# = 2 ]; then
  url=$2
  lines=$(cat)
  pushed=$(awk '$2 !~ /^0+$/ { print $2 }' <<<"$lines")
  refs=$(awk '$2 !~ /^0+$/ && $4 ~ /^0+$/ { print $3 }' <<<"$lines")
else
  url=$PRE_COMMIT_REMOTE_URL
  pushed=${PRE_COMMIT_TO_REF:-$PRE_COMMIT_LOCAL_BRANCH}
  refs=
fi
repo=$(repository "$url")
[ -n "$repo" ] && [ -n "$pushed" ] || exit 0
# Only a repository that the public cannot see is left out.
[ "$(curl -sLo /dev/null -w '%{http_code}' --max-time 3 "https://github.com/$repo")" != 404 ] || exit 0

if [ ! -r "$list" ] || [ ! -s "$list" ]; then
  echo "Refused: the list of names cannot be read: $list" >&2
  exit 1
fi
command -v gitleaks >/dev/null || { echo "Refused: gitleaks is not installed." >&2; exit 1; }

# Everything printed from here on, such as the path in a finding, has the listed names masked.
exec > >(perl -pe 'BEGIN {
    open my $list, "<", shift or die;
    $names = join "|", map { s/^cs://; s/\s+$//; my $name = quotemeta; $name =~ s/_|\\ /[_ ]/g; $name } grep { !/^\s*(#|$)/ } <$list>;
  }
  s/(?<![A-Za-z0-9])(?:$names)(?![A-Za-z0-9])/<name>/gi' "$list") 2>&1

# Commits that the repository does not have yet, going by every remote that is this repository.
# shellcheck disable=SC2206
new=($pushed --not)
shopt -s nocasematch
for remote in $(git remote); do
  [[ "$(repository "$(git remote get-url "$remote")")" != "$repo" ]] || new+=("--remotes=$remote")
done
commits=$(git rev-list "${new[@]}")
# An annotated tag has a message of its own, and it can name another tag.
tags=$(for object in $pushed; do
  while [ "$(git cat-file -t "$object")" = tag ]; do
    git rev-parse "$object"
    object=$(git cat-file tag "$object" | sed -n '1s/^object //p')
  done
done)
[ -n "$commits$tags$refs" ] || exit 0

messages=$(mktemp -d)
names=$(mktemp)
trap 'rm -rf "$messages" "$names"' EXIT

# A name that the repository already holds is public there, so only the other names count. A `cs:` entry is a name in
# this exact capitalisation.
entries() { grep -vE '^[[:space:]]*(#|$)' "$list"; }
plain() { entries | sed 's/^cs://'; }
public=$(git rev-list --boundary "${new[@]}" | sed -n 's/^-//p')
[ -n "$commits" ] || public=$pushed
known=$(for commit in $public; do
  git grep -hoIiwFf <(plain) "$commit" || [ $? = 1 ]
  git ls-tree -r --name-only --full-tree "$commit" | grep -oiwFf <(plain) || [ $? = 1 ]
done)
entries | awk 'NR == FNR { held[$0]; held_in_any_case[tolower($0)]; next }
  /^cs:/ ? !(substr($0, 4) in held) : !(tolower($0) in held_in_any_case)' <(echo "$known") - >"$names"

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
names_in() {
  [ -s "$names" ] || return 0
  result=$(GITHUB_REPOSITORY=$repo DISCLOSURE_COMMIT=$1 bash "$SHARED_CHECKS/scripts/disclosure-denylist-scan.sh" \
    "$names" "$2" "$SHARED_CHECKS/scripts/disclosure-denylist-allowlist.txt") || true
  # Only the last line of a finished scan means clean: bash 3.2 can end a broken one with 0.
  [[ "$result" == "Disclosure denylist: 0 hits." ]] || { echo "$result"; failed=1; }
}
for commit in $commits; do
  git log -1 --format=%B "$commit" >"$messages/message-of-${commit:0:12}"
  names_in "$commit" "$(base "$commit" || true)"
done
empty=$(git hash-object -t tree /dev/null)
if [ -n "$refs" ]; then
  echo "$refs" >"$messages/names-of-new-branches-and-tags"
  DISCLOSURE_REFS=$refs names_in "$empty" "$empty"
fi
for tag in $tags; do
  git cat-file tag "$tag" >"$messages/message-of-${tag:0:12}"
  names_in "$tag" "$tag"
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
