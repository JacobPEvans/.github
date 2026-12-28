#!/usr/bin/env bash
# Usage: shallow-sources.sh <requirements file> <directory>
# ansible-galaxy clones the whole history of a Git source and has no option for less. This fetches
# only the pinned version of each source from github.com/ansible-collections, and writes
# <directory>/gitconfig, which makes git read these copies instead of the remote repositories.
set -euo pipefail
copies=$2
mkdir -p "$copies"

fetch() {
  local url=$1 version=$2 copy=$3
  git init -q --bare "$copy" &&
    GIT_CONFIG_COUNT=0 git -C "$copy" fetch -q --depth 1 "$url" "$version" &&
    git -C "$copy" update-ref refs/heads/main 'FETCH_HEAD^{commit}' &&
    { [[ "$version" =~ ^[0-9a-f]{40}$ ]] || git -C "$copy" update-ref "refs/tags/$version" FETCH_HEAD; }
}

pids=()
while read -r url version; do
  copy="$copies/$(basename "$url")"
  git config --file "$copies/gitconfig" "url.$copy.insteadOf" "$url"
  fetch "$url" "$version" "$copy" &
  pids+=("$!")
done < <(tr -d "\"'" < "$1" | awk '
  { sub(/^ *- */, "") }
  $1 == "name:" { url = $2 }
  $1 == "version:" && url ~ /^https:\/\/github\.com\/ansible-collections\/.*\.git$/ { print url, $2 }')
for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid"; done
