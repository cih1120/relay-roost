#!/bin/sh
# Renders cover.html to cover.png (1280×640) and cover@2x.png (2560×1280) with headless Chrome.
set -e
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
url="file://$(pwd)/cover.html"
"$chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=1280,640 --force-device-scale-factor=1 --screenshot="$(pwd)/cover.png" "$url"
"$chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=1280,640 --force-device-scale-factor=2 --screenshot="$(pwd)/cover@2x.png" "$url"
