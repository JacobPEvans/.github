#!/usr/bin/env bash
# Fails when a caller workflow's `uses:` names a reusable workflow or local
# path that does not exist.
#   ./.github/workflows/<file>            must exist in the checked-out repo
#   JacobPEvans/.github or JacobPEvans/.github-ai, .github/workflows/<file>@<ref>
#                                         must exist at <ref>, read via the API
# Other `uses:` values are not checked: other dryvist repos may be private,
# and this run's token cannot read them, so a valid ref would false-fail.
# Other dryvist refs print a notice instead, and actions are ignored.
# actionlint does not resolve either form, so this check is the enforcement.
#
# Pin policy for internal GitHub owners in the checked-out repo:
#   workflow `uses:`         every internal reference          uses @vN
#   flake.nix                every internal input              carries ?ref=vN
#   requirements.yml         every internal git source         version is vN
# Branch pins follow PIN_POLICY_MODE. Other non-vN internal refs,
# including exact release tags, warn by default. Set PIN_POLICY_MODE=fail or
# PIN_POLICY_FAIL_INTERNAL_REFS=true to fail on them too.
# warn mode: each finding is a ::warning annotation and the script exits 0.
# fail mode: each finding is an ::error annotation and the script exits 1.
#
# Environment:
#   GH_TOKEN         token for `gh api` (dryvist remote refs only)
#   PIN_POLICY_MODE  fail (default) or warn
#   PIN_POLICY_FAIL_INTERNAL_REFS  true to fail on newly covered refs (default false)
set -euo pipefail

mode=${PIN_POLICY_MODE:-fail}
case "$mode" in
  warn | fail) ;;
  *)
    echo "::error::PIN_POLICY_MODE must be warn or fail, not '${mode}'"
    exit 2
    ;;
esac

# Branch pins fail by default; other non-vN internal refs warn unless
# PIN_POLICY_MODE=fail is set explicitly or PIN_POLICY_FAIL_INTERNAL_REFS=true.
fail_new_internal=false
if [[ ${PIN_POLICY_MODE+x} == x && "$mode" = fail ]]; then
  fail_new_internal=true
fi
case "${PIN_POLICY_FAIL_INTERNAL_REFS:-false}" in
  true) fail_new_internal=true ;;
  false) ;;
  *)
    echo "::error::PIN_POLICY_FAIL_INTERNAL_REFS must be true or false"
    exit 2
    ;;
esac

# Every internal GitHub owner, matched without case.
internal_owners=(
  dryvist jacobpevans jacobpevans-ai jpe-ai-agents jpe-ansible jpe-claude
  jpe-cribl jpe-nix jpe-splunk jpe-openbao-plugin-secrets jpe-private
)
internal_owner_re=$(IFS='|'; printf '%s' "${internal_owners[*]}")
flake_sources_re="github:(${internal_owner_re})/|git[+][a-z]+://(git@)?github[.]com/(${internal_owner_re})/"

errors=0
findings=0
policy_errors=0

fail() {
  echo "::error file=${1}::${1} calls ${2}, which does not resolve (${3})"
  errors=$((errors + 1))
}

# One pin-policy finding using the selected mode.
policy_at_mode() {
  local policy_mode=$1
  local file=$2
  local line=$3
  local message=$4
  local level=warning
  findings=$((findings + 1))
  if [ "$policy_mode" = fail ]; then
    level=error
    policy_errors=$((policy_errors + 1))
  fi
  echo "::${level} file=${file},line=${line}::${message}"
}

# Branch-pin checks follow PIN_POLICY_MODE (default fail).
policy() {
  policy_at_mode "$mode" "$1" "$2" "$3"
}

# Newly covered internal refs warn unless rollout enforcement is explicitly on.
rollout_policy() {
  local rollout_mode=warn
  if [[ "$fail_new_internal" = true ]]; then rollout_mode=fail; fi
  policy_at_mode "$rollout_mode" "$1" "$2" "$3"
}

is_internal_owner() {
  local candidate
  for candidate in "${internal_owners[@]}"; do
    if [[ "$1" = "$candidate" ]]; then return 0; fi
  done
  return 1
}

# Files with the given name, skipping VCS, worktree and dependency trees.
find_named() {
  find . \( -name .git -o -name .worktrees -o -name node_modules \) -prune -o -name "$1" -print
}

shopt -s nullglob
uses_files=(.github/workflows/*.yml .github/workflows/*.yaml)
while IFS= read -r action; do
  uses_files+=("${action#./}")
done < <(find_named action.yml; find_named action.yaml)
# A `uses` key as a block entry, a flow-style entry (`{uses: ...}`, `, uses: ...`) or a quoted key.
uses_key='(^|[[:space:]{,"'\''])uses["'\'']?[[:space:]]*:'
for wf in ${uses_files[@]+"${uses_files[@]}"}; do
  while IFS= read -r hit; do
    lineno=${hit%%:*}
    line=${hit#*:}
    line=$(printf '%s' "$line" | tr -d "\"'{}")
    value=${line#*uses:}
    value=${value%%#*}
    value=${value%%,*}
    value=$(printf '%s' "$value" | tr -d " \t")
    # The org name is matched without case; the original text is kept for messages.
    lower=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')

    owner=${lower%%/*}
    if is_internal_owner "$owner"; then
      ref=''
      if [[ "$value" == *@* ]]; then ref=${value##*@}; fi
      if [[ ! "$ref" =~ ^v[0-9]+$ ]]; then
        if [[ -z "$ref" ]]; then
          reason='has no ref'
        else
          reason="uses ref ${ref}"
        fi
        rollout_policy "$wf" "$lineno" "internal workflow reference ${reason}; expected @vN"
      fi
    fi

    case "$lower" in
      ./.github/workflows/*)
        if [[ ! -f "${value#./}" ]]; then
          fail "$wf" "$value" "local file missing"
        fi
        ;;
      dryvist/*/.github/workflows/*@* | jacobpevans/*/.github/workflows/*@*)
        owner=${value%%/*}
        rest=${value#*/}
        repo=${rest%%/*}
        if [[ "$repo" != ".github" && "$repo" != ".github-ai" && "$repo" != "ai-workflows" ]]; then
          echo "::notice::not checked (${value})"
          continue
        fi
        rest=${rest#*/}
        file=${rest%@*}
        ref=${value##*@}
        file=${file#.github/workflows/}
        if ! gh api --method HEAD \
          "repos/${owner}/${repo}/contents/.github/workflows/${file}?ref=${ref}" \
          >/dev/null 2>&1; then
          fail "$wf" "$value" "not found at ref, or not readable with this token"
        fi
        ;;
    esac
  done < <({ grep -nE "$uses_key" "$wf" || true; } | { grep -vE '^[0-9]+:[[:space:]]*#' || true; })
done

# Flake inputs accept exactly a floating major ref; exact release tags warn.
flake_query_ref='[?&]ref=([^&"[:space:]#;]+)'
while IFS= read -r file; do
  file=${file#./}
  while IFS= read -r hit; do
    lineno=${hit%%:*}
    text=${hit#*:}
    stripped=${text#"${text%%[![:space:]]*}"}
    case "$stripped" in
      '#'*) continue ;;
    esac
    lower_text=$(printf '%s' "$text" | tr '[:upper:]' '[:lower:]')
    owner=''
    for candidate in "${internal_owners[@]}"; do
      if [[ "$lower_text" == *"github:${candidate}/"* || "$lower_text" == *"github.com/${candidate}/"* ]]; then
        owner=$candidate
        break
      fi
    done
    ref=''
    if [[ "$text" =~ $flake_query_ref ]]; then
      ref=${BASH_REMATCH[1]}
      ref=${ref%"'"}
    fi
    if [[ ! "$ref" =~ ^v[0-9]+$ ]]; then
      if [[ -z "$ref" ]]; then
        reason='has no ref'
      else
        reason="uses ref ${ref}"
      fi
      message="${owner} flake input ${reason}; expected ?ref=vN"
      if [[ "$owner" = dryvist || "$owner" = jacobpevans ]] && [[ ! "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        policy "$file" "$lineno" "$message"
      else
        rollout_policy "$file" "$lineno" "$message"
      fi
    fi
  done < <(grep -inE "$flake_sources_re" "$file" || true)
done < <(find_named flake.nix)

# Flag `use flake` references whose remote address names either supported GitHub
# organization.
envrc_remote='^[[:space:]]*use[[:space:]]+flake[[:space:]]+["'\'']?[a-zA-Z+]+[:@][^[:space:]]*(dryvist|JacobPEvans)/'
while IFS= read -r file; do
  file=${file#./}
  while IFS= read -r hit; do
    policy "$file" "${hit%%:*}" "use flake loads a remote dryvist or JacobPEvans flake"
  done < <(grep -nE "$envrc_remote" "$file" || true)
done < <(find_named .envrc)

# An internal git source must have a version that is exactly vN. The version is
# the key on the source's own list entry, or the comma suffix of a bare
# `url,version` entry.
while IFS= read -r file; do
  file=${file#./}
  while IFS=$'\t' read -r lineno version owner; do
    if [[ -z "$version" ]]; then
      message="internal Ansible git source has no version; expected vN"
    else
      message="internal Ansible git source uses version ${version}; expected vN"
    fi
    if [[ "$owner" = dryvist && ( "$version" = main || "$version" = develop || "$version" = head ) ]]; then
      policy "$file" "$lineno" "$message"
    else
      rollout_policy "$file" "$lineno" "$message"
    fi
  done < <(awk -v owner_list="$internal_owner_re" '
    function find_owner(line, lower, count, names, i) {
      lower = tolower(line)
      count = split(owner_list, names, /[|]/)
      for (i = 1; i <= count; i++) {
        if (index(lower, "/" names[i] "/") || index(lower, ":" names[i] "/")) {
          return names[i]
        }
      }
      return ""
    }
    function flush() {
      if (src && ver !~ /^v[0-9]+$/) {
        line = vline ? vline : srcline
        printf "%d\t%s\t%s\n", line, ver, owner
      }
    }
    /^[[:space:]]*-/ { flush(); src = 0; ver = ""; owner = ""; vline = 0; srcline = NR }
    find_owner($0) != "" && $0 ~ /git[+]|:\/\/|git@|github[.]com/ {
      src = 1
      owner = find_owner($0)
      srcline = NR
      if ($0 ~ /,[[:space:]]*[^[:space:]]+[[:space:]]*$/) {
        v = $0
        sub(/.*,[[:space:]]*/, "", v)
        sub(/[[:space:]]+$/, "", v)
        gsub(/"/, "", v)
        gsub(sprintf("%c", 39), "", v)
        sub(/[[:space:]]*#.*$/, "", v)
        ver = tolower(v)
        vline = NR
      }
    }
    /^[[:space:]]*(-[[:space:]]+)?version:/ {
      v = $0
      sub(/^[[:space:]]*(-[[:space:]]+)?version:[[:space:]]*/, "", v)
      gsub(/"/, "", v)
      gsub(sprintf("%c", 39), "", v)
      sub(/[[:space:]]*#.*$/, "", v)
      sub(/[[:space:]]+$/, "", v)
      ver = tolower(v)
      vline = NR
    }
    END { flush() }
  ' "$file")
done < <(find_named requirements.yml)

if [[ "$errors" -gt 0 ]]; then
  echo "uses resolve check: ${errors} unresolved reference(s)"
  exit 1
fi
if [[ "$policy_errors" -gt 0 ]]; then
  echo "pin policy: ${policy_errors} error(s), ${findings} finding(s)"
  exit 1
fi
if [[ "$findings" -gt 0 ]]; then
  echo "pin policy: ${findings} warning(s)"
fi
echo "uses resolve check: all reusable workflow references resolve"
