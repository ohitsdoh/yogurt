#!/bin/sh
# Fork addition: build this fork as Yogurt.app and install it over /Applications/Yogurt.app, for this Mac only.
#
#   sh app/scripts/local-mac.sh          build and install what's checked out
#   sh app/scripts/local-mac.sh --sync   first rebase this branch onto FrigadeHQ/yogurt main (upstream's latest)
#
# - Your meetings stay where they are (~/Library/Application Support/Yogurt): same app name and id.
# - No auto-update: this build has no update feed, so upstream releases never replace it. Use --sync instead.
# - Signed ad hoc on this Mac (not by Apple): the first launch of each new build asks again for microphone, screen and
#   accessibility permission.
# - The audio, call detection, transcription and MCP helpers are compiled Swift/C++ (they need CMake to build); they
#   are copied from the installed app instead when its version matches this source's. Otherwise: pnpm -C app native.
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
APP="$ROOT/app"
INSTALLED=/Applications/Yogurt.app
PNPM="npx -y pnpm@10.7.0"

# Node 24 (the repo's version), from nvm when it's there
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null; nvm use 24 >/dev/null 2>&1 || nvm install 24 >/dev/null; fi
case "$(node -v)" in v24*) ;; *) echo "Node 24 is needed (found $(node -v))"; exit 1;; esac

cd "$ROOT"
if [ "${1:-}" = "--sync" ]; then
  git diff --quiet && git diff --cached --quiet || { echo "Commit or stash your changes before --sync"; exit 1; }
  git fetch upstream --tags
  git rebase upstream/main || { echo; echo "The rebase hit a conflict: fix it, 'git rebase --continue', then run this again (no --sync)."; exit 1; }
  git push --force-with-lease origin HEAD || echo "(couldn't push to your fork; the build goes on)"
fi

VERSION=$(node -p "require('$APP/package.json').version")
echo "== Yogurt $VERSION (fork: $(git rev-parse --short HEAD))"
# only when the lockfile changed since the last install
[ node_modules/.modules.yaml -nt pnpm-lock.yaml ] || $PNPM install --frozen-lockfile

# the native helpers: the installed app's, when it's the same version
if [ ! -x "$APP/resources/bin/yogurt-mac" ] || [ "$(cat "$APP/resources/bin/.version" 2>/dev/null)" != "$VERSION" ]; then
  HAVE=$(defaults read "$INSTALLED/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || echo none)
  if [ "$HAVE" = "$VERSION" ] || [ "$HAVE" = "$VERSION-claude" ]; then
    echo "== helpers: copied from the installed $HAVE"
    rm -rf "$APP/resources/bin" "$APP/resources/vad"
    cp -R "$INSTALLED/Contents/Resources/bin" "$APP/resources/bin"
    cp -R "$INSTALLED/Contents/Resources/vad" "$APP/resources/vad"
    echo "$VERSION" > "$APP/resources/bin/.version"
  elif [ -x "$APP/resources/bin/yogurt-mac" ]; then
    echo "== helpers: keeping the ones already built (installed app is $HAVE, source is $VERSION)"
  else
    echo "== helpers: building them (needs CMake: brew install cmake)"
    $PNPM -C app native
    echo "$VERSION" > "$APP/resources/bin/.version"
  fi
fi

echo "== building"
cd "$APP"
npx electron-vite build
rm -rf dist/mac-arm64
# no update feed (publish=null: no app-update.yml, so updates stay off), no Apple signing or notarizing: signed below
npx electron-builder --mac dir --arm64 \
  -c.publish=null -c.mac.identity=null -c.mac.sign=null -c.mac.hardenedRuntime=false -c.extraMetadata.version="$VERSION-claude"
BUILT="$APP/dist/mac-arm64/Yogurt.app"
[ -d "$BUILT" ] || { echo "no app was built"; exit 1; }
echo "== signing (ad hoc)"
codesign --force --deep --sign - "$BUILT"
codesign --verify --deep "$BUILT"

echo "== installing"
if pgrep -xq Yogurt; then
  osascript -e 'tell application "Yogurt" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -xq Yogurt || break; sleep 1; done
  pgrep -xq Yogurt && { echo "Yogurt is still running (recording?): quit it, then run this again"; exit 1; }
fi
rm -rf "$INSTALLED"
ditto "$BUILT" "$INSTALLED"
echo "== installed $INSTALLED ($VERSION-claude); opening it"
open "$INSTALLED"
