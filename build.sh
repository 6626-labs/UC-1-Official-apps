#!/usr/bin/env bash
# Build the arm64 container image for one app, or for all of them.
#
#   ./build.sh <app>|all [--push]
#
# Without --push the image is only built locally and its local image ID is
# printed. A registry digest only exists once the image is pushed, so with
# --push the image is pushed, <repo>@<digest> is printed, and the digest is
# written into <app>/manifest.json (only the "image" value changes), after
# which catalog.json is regenerated.
#
# Needs podman, Go (for the catalog with --push), and qemu-user-static
# (binfmt) when the build host is not arm64.
set -euo pipefail

APPS=(authenticator pgp code git filetools)
REGISTRY=ghcr.io/6626-labs

usage() {
	echo "usage: $0 <app>|all [--push]" >&2
	echo "apps: ${APPS[*]}" >&2
	exit 2
}

cd "$(dirname "$0")"

[[ $# -ge 1 && $# -le 2 ]] || usage
target=$1
push=false
if [[ $# -eq 2 ]]; then
	[[ $2 == --push ]] || usage
	push=true
fi

if [[ $target == all ]]; then
	selected=("${APPS[@]}")
else
	found=false
	for a in "${APPS[@]}"; do
		[[ $a == "$target" ]] && found=true
	done
	$found || { echo "unknown app: $target" >&2; usage; }
	selected=("$target")
fi

manifest_version() {
	python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$1"
}

# set_digest <manifest> <repo> <digest>: replace the digest of every image
# reference to <repo> in place, leaving the rest of the file untouched.
set_digest() {
	python3 - "$1" "$2" "$3" <<'PY'
import re, sys
path, repo, digest = sys.argv[1:]
if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
    sys.exit("bad digest: " + digest)
text = open(path).read()
new, n = re.subn(r'("image"\s*:\s*")' + re.escape(repo) + r'@sha256:[0-9a-f]{64}"',
                 lambda m: m.group(1) + repo + "@" + digest + '"', text)
if n == 0:
    sys.exit(path + ": no image reference to " + repo)
open(path, "w").write(new)
PY
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for app in "${selected[@]}"; do
	repo=$REGISTRY/uc1-$app
	version=$(manifest_version "$app/manifest.json")
	tag=$repo:$version
	echo "==> building $tag" >&2
	podman build --platform linux/arm64 -f "$app/Containerfile" \
		--iidfile "$tmp/$app.iid" -t "$tag" .
	if ! $push; then
		echo "$tag $(cat "$tmp/$app.iid") (local image ID; push to get a registry digest)"
		continue
	fi
	echo "==> pushing $tag" >&2
	podman push --digestfile "$tmp/$app.digest" "$tag"
	digest=$(cat "$tmp/$app.digest")
	set_digest "$app/manifest.json" "$repo" "$digest"
	echo "$repo@$digest"
done

if $push; then
	echo "==> regenerating catalog.json" >&2
	go run ./internal/cmd/catalog >&2
fi
