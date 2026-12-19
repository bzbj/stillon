#!/bin/bash
set -euo pipefail
# Run from repository root after bun run build on an Apple Silicon Mac.
out="$PWD/dist/review"
mkdir -p "$out/tools"
if [[ ! -f "$out/tools/package/bin/bun.exe" ]]; then
  (cd "$out/tools"; npm pack --silent @oven/bun-windows-x64-baseline@1.3.14; tar xzf oven-bun-windows-x64-baseline-1.3.14.tgz)
fi
for os in mac windows; do
  dir="$out/$os"
  test ! -e "$dir"
  mkdir -p "$dir"/{runtime,dist,packaging/review}
  cp -R src addons bin public package.json bun.lock LICENSE "$dir/"
  cp -R dist/{client,integrations,export-viewer} "$dir/dist/"
  cp packaging/review/review.ts "$dir/packaging/review/"
  if [[ $os == mac ]]; then
    target=darwin_arm64
    cp "$(command -v bun)" "$dir/runtime/bun"
    bun install --cwd="$dir" --production --frozen-lockfile --ignore-scripts
  else
    target=windows_amd64
    cp "$out/tools/package/bin/bun.exe" "$dir/runtime/"
    bun install --cwd="$dir" --production --os=win32 --cpu=x64 --frozen-lockfile --ignore-scripts
  fi
  bun scripts/prepare-connect-runtime.ts --target="$target" --output="$dir/runtime/frp"
done
