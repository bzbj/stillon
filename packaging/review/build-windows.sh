#!/bin/bash
set -euo pipefail
out="$PWD/dist/review"
cp packaging/review/windows.go "$out/"
cd "$out/windows"
rm -f ../payload.zip
zip -q -r ../payload.zip . -x 'node_modules/.bin/*'
cd ..
unzip -tq payload.zip
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-H windowsgui -s -w" -o StillOn-private-review-x64.exe windows.go
