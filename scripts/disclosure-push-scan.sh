#!/usr/bin/env bash
set -euo pipefail

remote="${PRE_COMMIT_REMOTE_URL:-}"
case "$remote" in
  https://github.com/*) repo_path="${remote#https://github.com/}" ;;
  ssh://git@github.com/*) repo_path="${remote#ssh://git@github.com/}" ;;
  git@github.com:*) repo_path="${remote#git@github.com:}" ;;
  *)
    [[ -n "$remote" ]] || { echo "Cannot determine push remote; refusing push." >&2; exit 1; }
    exit 0
    ;;
esac

repo_path="${repo_path%.git}"
if [[ ! "$repo_path" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Cannot determine GitHub repository from push remote; refusing push." >&2
  exit 1
fi

if ! status="$(curl -q --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 3 "https://github.com/$repo_path")"; then
  echo "Could not check GitHub repository visibility; refusing push." >&2
  exit 1
fi
case "$status" in
  404) exit 0 ;;
  200) ;;
  *) echo "Could not verify GitHub repository visibility (HTTP $status); refusing push." >&2; exit 1 ;;
esac

from_ref="${PRE_COMMIT_FROM_REF:-}"
to_ref="${PRE_COMMIT_TO_REF:-}"
if [[ -z "$from_ref" || -z "$to_ref" ]]; then
  echo "Cannot determine pushed ref range; refusing push." >&2
  exit 1
fi
range="$from_ref..$to_ref"
identifier_list="${HOME:-}/.config/gh-guard/identifiers.txt"

failed=0
if ! bash "$SHARED_CHECKS/scripts/disclosure-denylist-scan.sh" \
  "$identifier_list" "$range" "$SHARED_CHECKS/scripts/disclosure-denylist-allowlist.txt"; then
  failed=1
fi

report="$(mktemp)"
trap 'rm -f "$report"' EXIT
if gitleaks git --config "$SHARED_CHECKS/configs/gitleaks-push.toml" --redact --no-banner \
  --report-format json --report-path "$report" --log-opts="--remerge-diff $range" >/dev/null 2>&1; then
  gitleaks_status=0
else
  gitleaks_status=$?
fi

if python3 - "$report" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as report_file:
        findings = json.load(report_file)
except (OSError, json.JSONDecodeError):
    sys.exit(2)

for finding in findings:
    path = str(finding.get("File", "unknown file")).replace("\n", "\\n")
    line = finding.get("StartLine", "?")
    rule = str(finding.get("RuleID", "unknown rule")).replace("\n", " ")
    print(f"{path}:{line} {rule}")
sys.exit(1 if findings else 0)
PY
then
  report_status=0
else
  report_status=$?
fi

if [[ "$gitleaks_status" -ne 0 || "$report_status" -ne 0 ]]; then
  if [[ "$report_status" -eq 2 || ( "$gitleaks_status" -ne 1 && "$gitleaks_status" -ne 0 ) || ( "$gitleaks_status" -eq 1 && "$report_status" -eq 0 ) ]]; then
    echo "Gitleaks could not scan the pushed range." >&2
  fi
  failed=1
fi

exit "$failed"
