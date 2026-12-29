#!/bin/sh
# Builds BOTH zero-Gradle ResQLink APKs using standard Android SDK build tools:
#   - ResQLink-Reporter.apk  (io.resqlink.reporter,  minSdk 23, targetSdk 27)
#   - ResQLink-Responder.apk (io.resqlink.responder, minSdk 21, targetSdk 27)
#
# Ubuntu 24.04 prerequisites:
#   sudo apt-get install -qy aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 zip
#
# Optional environment variables:
#   SITE_URL=https://resqlink-demo.<subdomain>.workers.dev   (baked into res/values/strings.xml in build dir)
#   APK_KEY_ALIAS=resqlink                                   (optional alias when using custom signing.keystore)
set -eu
cd "$(dirname "$0")"

VERSION_NAME=${VERSION_NAME:-$(sed -n 's/^  "version": "\([0-9.]*\)".*/\1/p' ../package.json)}
VERSION_CODE=${VERSION_CODE:-$(echo "$VERSION_NAME" | awk -F. '{ print $1 * 10000 + $2 * 100 + $3 }')}
SITE_URL=${SITE_URL:-https://resqlink-demo.idkdontask.workers.dev}
SITE_URL=$(printf '%s' "$SITE_URL" | sed 's:/*$::')

PLATFORM=${PLATFORM:-/usr/lib/android-sdk/platforms/android-23/android.jar}
AAPT2=${AAPT2:-aapt2}
DX=${DX:-dalvik-exchange}

for t in "$AAPT2" "$DX" zipalign apksigner javac keytool zip; do
  command -v "$t" >/dev/null || { echo "missing: $t (install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 zip)"; exit 1; }
done
[ -f "$PLATFORM" ] || { echo "missing: $PLATFORM (apt-get install android-sdk-platform-23)"; exit 1; }

rm -rf build && mkdir -p build

# Escape SITE_URL for Android XML string resources.
ESCAPED_URL=$(printf '%s' "$SITE_URL" | sed \
  -e 's/&/\&amp;/g' \
  -e 's/</\&lt;/g' \
  -e 's/>/\&gt;/g' \
  -e 's/"/\&quot;/g' \
  -e "s/'/\\\\'/g")

# Signing key: use android/signing.keystore + android/signing.pass when present;
# otherwise generate a fresh key inside android/build/ so repo working tree stays clean.
KS_FILE=""
KS_PASS=""
KS_ALIAS=${APK_KEY_ALIAS:-}
if [ -f signing.keystore ] && [ -f signing.pass ]; then
  KS_FILE="signing.keystore"
  KS_PASS="signing.pass"
else
  KS_FILE="build/signing.keystore"
  KS_PASS="build/signing.pass"
  KS_ALIAS="resqlink"
  head -c 18 /dev/urandom | base64 | tr -d '/+=\n' > "$KS_PASS"
  keytool -genkeypair -keystore "$KS_FILE" -storepass "$(cat "$KS_PASS")" -alias "$KS_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=ResQLink Demo" >/dev/null 2>&1
fi

build_apk() {
  APP_DIR="$1"
  PKG_PATH="$2"
  MIN_SDK="$3"
  TARGET_SDK="$4"
  OUT_NAME="$5"
  OUT_DIR="build/$APP_DIR"

  mkdir -p "$OUT_DIR/res_src" "$OUT_DIR/res" "$OUT_DIR/gen" "$OUT_DIR/classes"
  cp -R "$APP_DIR/res/." "$OUT_DIR/res_src/"

  # Inject SITE_URL into the build copy of strings.xml without mutating repo source files.
  awk -v url="$ESCAPED_URL" '
    /name="site_url"/ { printf "    <string name=\"site_url\" translatable=\"false\">%s</string>\n", url; next }
    { print }
  ' "$APP_DIR/res/values/strings.xml" > "$OUT_DIR/res_src/values/strings.xml"

  # Compile resources & link manifest against Android API 23 framework.
  "$AAPT2" compile --dir "$OUT_DIR/res_src" -o "$OUT_DIR/res/compiled.zip"
  "$AAPT2" link -o "$OUT_DIR/base.apk" -I "$PLATFORM" --manifest "$APP_DIR/AndroidManifest.xml" \
    "$OUT_DIR/res/compiled.zip" \
    --min-sdk-version "$MIN_SDK" --target-sdk-version "$TARGET_SDK" \
    --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
    --java "$OUT_DIR/gen" --no-auto-version

  # Compile Java 8 sources against Android API 23 and convert bytecode to DEX.
  javac --release 8 -encoding UTF-8 -nowarn -implicit:none -cp "$PLATFORM" -d "$OUT_DIR/classes" \
    "$APP_DIR/src/$PKG_PATH"/*.java "$OUT_DIR/gen/$PKG_PATH/R.java"
  "$DX" --dex --min-sdk-version="$MIN_SDK" --output="$OUT_DIR/classes.dex" "$OUT_DIR/classes"

  cp "$OUT_DIR/base.apk" "$OUT_DIR/unsigned.apk"
  (cd "$OUT_DIR" && zip -q -j unsigned.apk classes.dex)

  zipalign -f -p 4 "$OUT_DIR/unsigned.apk" "$OUT_DIR/aligned.apk"

  if [ -n "$KS_ALIAS" ]; then
    apksigner sign --ks "$KS_FILE" --ks-key-alias "$KS_ALIAS" --ks-pass "file:$KS_PASS" \
      --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled false \
      --min-sdk-version "$MIN_SDK" --out "../$OUT_NAME" "$OUT_DIR/aligned.apk"
  else
    apksigner sign --ks "$KS_FILE" --ks-pass "file:$KS_PASS" \
      --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled false \
      --min-sdk-version "$MIN_SDK" --out "../$OUT_NAME" "$OUT_DIR/aligned.apk"
  fi

  rm -f "../$OUT_NAME.idsig"
  apksigner verify --min-sdk-version "$MIN_SDK" "../$OUT_NAME"
  zipalign -c -p 4 "../$OUT_NAME"
  echo "Built ../$OUT_NAME v$VERSION_NAME (code $VERSION_CODE, $(wc -c < "../$OUT_NAME") bytes)"
}

build_apk reporter io/resqlink/reporter 23 27 ResQLink-Reporter.apk
build_apk responder io/resqlink/responder 21 27 ResQLink-Responder.apk
