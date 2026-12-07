#!/bin/bash
set -euo pipefail

project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
products_dir="${1:?Usage: package_app.sh <SwiftPM release products directory>}"
output_dir="$project_dir/build"
app="$output_dir/MdAI.app"
runtime="$output_dir/MdAINotesRuntime.app"
category_resources="$products_dir/MdAI_CategoryUI.bundle"
icon_source="$project_dir/Resources/AppIcon.png"

test -x "$products_dir/MdAI"
test -d "$runtime"
test -d "$category_resources"
test -f "$icon_source"
test -f "$project_dir/Plugins/NotesAgent/dist/bundle.js"
test -f "$project_dir/Plugins/NotesScripts/server.mjs"
runtime_executable="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$runtime/Contents/Info.plist")"
ELECTRON_RUN_AS_NODE=1 "$runtime/Contents/MacOS/$runtime_executable" -e 'if (!process.versions.node) process.exit(1)'
staging="$(mktemp -d "$output_dir/.mdai.XXXXXX")"
trap 'rm -rf -- "$staging"' EXIT

staged_app="$staging/MdAI.app"
contents="$staged_app/Contents"
iconset="$staging/AppIcon.iconset"
mkdir -p "$contents/MacOS" "$contents/Resources" "$contents/Helpers" "$iconset"

for size in 16 32 128 256 512; do
    retina_size=$((size * 2))
    sips -z "$size" "$size" "$icon_source" --out "$iconset/icon_${size}x${size}.png" >/dev/null
    sips -z "$retina_size" "$retina_size" "$icon_source" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$contents/Resources/AppIcon.icns"

install -m 755 "$products_dir/MdAI" "$contents/MacOS/MdAI"
cp "$project_dir/Sources/NotesManagerFeature/markdown-attachments.js" "$contents/Resources/"
cp "$project_dir/Info.plist" "$contents/Info.plist"
cp "$project_dir/LICENSE" "$contents/Resources/MdAI-LICENSE.txt"
cp "$project_dir/THIRD_PARTY_NOTICES.md" "$contents/Resources/THIRD_PARTY_NOTICES.md"
node "$project_dir/scripts/stage_notes_plugins.mjs" "$contents/Resources/Plugins"
test -f "$contents/Resources/Plugins/NotesScripts/server.mjs"
ditto "$category_resources" "$contents/Resources/$(basename "$category_resources")"
ditto "$runtime" "$contents/Helpers/MdAINotesRuntime.app"

plutil -lint "$contents/Info.plist"
codesign --force --sign - "$staged_app"
codesign --verify --deep --strict "$staged_app"

if [[ -e "$app" || -L "$app" ]]; then
    mv "$app" "$staging/previous.app"
fi
if ! mv "$staged_app" "$app"; then
    if [[ -e "$staging/previous.app" || -L "$staging/previous.app" ]]; then
        mv "$staging/previous.app" "$app"
    fi
    exit 1
fi

printf '%s\n' "$app"
