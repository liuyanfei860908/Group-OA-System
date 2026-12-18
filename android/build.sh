#!/usr/bin/env bash
set -euo pipefail

project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
source_dir="$project/android/app/src/main"
: "${ANDROID_HOME:?请设置 ANDROID_HOME}"
: "${JAVA_HOME:?请设置 JAVA_HOME}"
tools="$ANDROID_HOME/build-tools/36.0.0"
platform="$ANDROID_HOME/platforms/android-36/android.jar"
keystore="${ANDROID_KEYSTORE:-$project/.android-signing/moumou-release.p12}"
password_file="${ANDROID_SIGNING_PASSWORD_FILE:-$project/.android-signing/store.pass}"
version_code="${ANDROID_VERSION_CODE:-1}"
version_name="${ANDROID_VERSION_NAME:-1.0.0}"
output="${1:-$project/android/build/moumou.apk}"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/generated" "$work/classes" "$work/dex" "$(dirname -- "$output")"
export PATH="$JAVA_HOME/bin:$PATH"

"$tools/aapt2" compile --dir "$source_dir/res" -o "$work/resources.zip"
"$tools/aapt2" link -o "$work/unsigned.apk" -I "$platform" --manifest "$source_dir/AndroidManifest.xml" \
    --java "$work/generated" --min-sdk-version 29 --target-sdk-version 36 \
    --version-code "$version_code" --version-name "$version_name" "$work/resources.zip"
javac --release 8 -encoding UTF-8 -classpath "$platform" -d "$work/classes" \
    "$source_dir/java/net/moumou/platform/MainActivity.java" "$work/generated/net/moumou/platform/R.java"
jar cf "$work/classes.jar" -C "$work/classes" .
"$tools/d8" --lib "$platform" --min-api 29 --output "$work/dex" "$work/classes.jar"
zip -q -j "$work/unsigned.apk" "$work/dex/classes.dex"
"$tools/zipalign" -P 16 -f 4 "$work/unsigned.apk" "$work/aligned.apk"
"$tools/apksigner" sign --ks "$keystore" --ks-key-alias moumou --ks-pass "file:$password_file" \
    --out "$work/signed.apk" "$work/aligned.apk"
"$tools/apksigner" verify --print-certs "$work/signed.apk"
cp -- "$work/signed.apk" "$output"
printf '已生成 %s\n' "$output"
