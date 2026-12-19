#!/bin/bash
set -euo pipefail
out="$PWD/dist/review"
app="$out/image/StillOn private review.app"
mkdir -p "$app/Contents/"{Resources,MacOS}
swiftc -target arm64-apple-macos13 packaging/review/Review.swift -o "$app/Contents/MacOS/Review"
# Never sign stale payload files from an earlier rehearsal.
ditto "$out/mac" "$app/Contents/Resources/payload"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.bzbj.stillon.installreview</string>
<key>CFBundleExecutable</key><string>Review</string>
<key>CFBundleName</key><string>StillOn private review</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.8.7</string>
<key>CFBundleVersion</key><string>3</string>
<key>CFBundleIconFile</key><string>Review.icns</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSDesktopFolderUsageDescription</key><string>检查桌面目录的读取权限，供你选择的工作区使用。</string>
<key>NSDownloadsFolderUsageDescription</key><string>检查下载目录的读取权限，供你选择的工作区使用。</string>
<key>NSDocumentsFolderUsageDescription</key><string>检查文稿目录的读取权限，供你选择的工作区使用。</string>
</dict></plist>
PLIST
icon="$out/Review.iconset"
mkdir -p "$icon"
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" public/icon-512.png --out "$icon/icon_${n}x${n}.png" >/dev/null
  if ((n<512)); then sips -z "$((2*n))" "$((2*n))" public/icon-512.png --out "$icon/icon_${n}x${n}@2x.png" >/dev/null; fi
done
iconutil -c icns "$icon" -o "$app/Contents/Resources/Review.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ln -sfn /Applications "$out/image/Applications"
echo '拖到 Applications 后打开。仅供测试。退出请按 ⌘Q。' > "$out/image/安装说明.txt"
hdiutil create -volname "StillOn private review" -srcfolder "$out/image" -ov -format UDZO "$out/StillOn-private-review-arm64.dmg"
