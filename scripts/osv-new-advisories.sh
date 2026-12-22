#!/usr/bin/env bash
# Fails when the working tree has an OSV advisory that a base commit does not, and only lists the
# ones both have. Used on pull requests by .github/workflows/security-scans.yml.
# Usage: OSV_IMAGE=<osv-scanner image> scripts/osv-new-advisories.sh <base commit>
set -euo pipefail

base="${1:?Usage: osv-new-advisories.sh <base commit>}"
: "${OSV_IMAGE:?Set OSV_IMAGE to the osv-scanner image}"
files=(osv-scanner.toml pnpm-lock.yaml apps/toiletmap-app/pubspec.lock)

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Each side is scanned with its own osv-scanner.toml, so removing an entry counts as adding its
# advisory.
for file in "${files[@]}"; do
  mkdir -p "$work/base/$(dirname "$file")" "$work/head/$(dirname "$file")"
  git show "$base:$file" > "$work/base/$file"
  cp "$file" "$work/head/$file"
done

# Writes one sorted "ecosystem package advisory" line per finding to $work/<side>.txt.
scan() {
  local side="$1" status=0
  docker run --rm -v "$work/$side:/repo:ro" --workdir /repo "$OSV_IMAGE" \
    scan source --config osv-scanner.toml --format json \
    --lockfile pnpm-lock.yaml --lockfile apps/toiletmap-app/pubspec.lock \
    > "$work/$side.json" 2> "$work/$side.log" || status=$?
  # 0: nothing found. 1: advisories found. Anything else: the scan itself failed.
  if ((status > 1)); then
    cat "$work/$side.log" >&2
    echo "::error::OSV-Scanner failed on the $side lockfiles (exit $status)"
    exit 1
  fi
  jq -r '.results[]?.packages[]? | .package as $p | .vulnerabilities[]?
    | "\($p.ecosystem) \($p.name) \(.id)"' "$work/$side.json" | LC_ALL=C sort -u > "$work/$side.txt"
  if ((status == 1)) && [[ ! -s "$work/$side.txt" ]]; then
    echo "::error::OSV-Scanner reported advisories on the $side lockfiles, but none could be read"
    exit 1
  fi
}
scan base
scan head

existing="$(LC_ALL=C comm -12 "$work/base.txt" "$work/head.txt")"
added="$(LC_ALL=C comm -13 "$work/base.txt" "$work/head.txt")"

if [[ -n "$existing" ]]; then
  echo "::warning::The base branch already has $(wc -l <<< "$existing" | tr -d ' ') open advisories. They do not fail this pull request; see the log."
  echo "Already on the base branch:"
  sed 's|\([^ ]*\)$|https://osv.dev/\1|' <<< "$existing"
fi
if [[ -n "$added" ]]; then
  echo "::error::This pull request adds $(wc -l <<< "$added" | tr -d ' ') advisories. See docs/deployment.md, \"When the dependency scan fails\"."
  echo "Added by this pull request:"
  sed 's|\([^ ]*\)$|https://osv.dev/\1|' <<< "$added"
  exit 1
fi
echo "This pull request adds no advisories."
