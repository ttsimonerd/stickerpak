#!/usr/bin/env bash
#
# Build the StickerPak Android app in one step.
#
#   android/build-apk.sh                    debug APK
#   android/build-apk.sh --release          release APK (needs a signing config)
#   android/build-apk.sh --install          build, then adb install -r
#   android/build-apk.sh --clean            gradle clean first
#   android/build-apk.sh --java-home PATH   use a specific JDK
#
# Everything the build needs is checked before Gradle runs — JDK 17–21 with
# javac, Android SDK platform 34, build-tools, the wrapper — so a missing piece
# produces one readable line instead of a stack trace.
set -u

SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
cd "$(dirname "$SELF")" || exit 1

if [ -t 1 ]; then
  GREEN=$(printf '\033[32m')
  RED=$(printf '\033[31m')
  YELLOW=$(printf '\033[33m')
  DIM=$(printf '\033[90m')
  OFF=$(printf '\033[0m')
else
  GREEN='' RED='' YELLOW='' DIM='' OFF=''
fi

ok()    { printf '  %s✓%s %s\n' "$GREEN" "$OFF" "$*"; }
warn()  { printf '  %s!%s %s\n' "$YELLOW" "$OFF" "$*"; }
fail()  { printf '  %s✗%s %s\n' "$RED" "$OFF" "$*"; }
step()  { printf '\n%s%s%s\n' "$DIM" "$*" "$OFF"; }
die()   { fail "$1"; shift; for line in "$@"; do [ -n "$line" ] && printf '    %s\n' "$line"; done; exit 2; }

TASK=assembleDebug
DO_INSTALL=0
DO_CLEAN=0
JAVA_HOME_ARG=''
APK_SUBDIR=debug
APK_GLOB='app-debug.apk'

while [ $# -gt 0 ]; do
  case "$1" in
    --release)  TASK=assembleRelease; APK_SUBDIR=release; APK_GLOB='*.apk' ;;
    --install)  DO_INSTALL=1 ;;
    --clean)    DO_CLEAN=1 ;;
    --java-home)
      [ $# -ge 2 ] || die "--java-home needs a path" "Try: $0 --java-home /usr/lib/jvm/java-21-openjdk-amd64"
      JAVA_HOME_ARG=$2; shift ;;
    --java-home=*) JAVA_HOME_ARG=${1#*=} ;;
    -h|--help)
      sed -n '2,13p' "$SELF" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *)
      die "Unknown option: $1" "Run $0 --help" ;;
  esac
  shift
done

printf '\n%sStickerPak · Android build%s\n' "$DIM" "$OFF"

# --------------------------------------------------------------------- JDK

java_major() {
  "$1" -version 2>&1 | awk -F'"' '/version/ {print $2; exit}' |
    awk -F. '{ if ($1 == "1") print $2; else print $1 }'
}

describe_java() {
  "$1/bin/java" -version 2>&1 | head -1 | tr -d '"'
}

candidates=()
add_candidate() { [ -n "${1:-}" ] && [ -d "$1" ] && candidates+=("$1"); }

add_candidate "$JAVA_HOME_ARG"
add_candidate "${JAVA_HOME:-}"
if command -v java >/dev/null 2>&1; then
  java_bin=$(command -v java)
  [ -L "$java_bin" ] && java_bin=$(readlink -f "$java_bin" 2>/dev/null || printf '%s' "$java_bin")
  add_candidate "$(dirname "$(dirname "$java_bin")")"
fi
for dir in /usr/lib/jvm/*21* /usr/lib/jvm/*17* /usr/lib/jvm/*20* /usr/lib/jvm/*19* /usr/lib/jvm/*18* \
           "$HOME/.sdkman/candidates/java/"*21* "$HOME/.sdkman/candidates/java/"*17* \
           /Library/Java/JavaVirtualMachines/*21*/Contents/Home \
           /Library/Java/JavaVirtualMachines/*17*/Contents/Home; do
  add_candidate "$dir"
done

SELECTED_JAVA=''
SELECTED_MAJOR=''
REJECTED=''
for home in "${candidates[@]}"; do
  [ -x "$home/bin/java" ] || continue
  [ -x "$home/bin/javac" ] || { REJECTED="${REJECTED}${REJECTED:+, }$home (no javac, JRE only)"; continue; }
  major=$(java_major "$home/bin/java")
  [ -n "$major" ] || continue
  if [ "$major" -ge 17 ] && [ "$major" -le 21 ]; then
    SELECTED_JAVA=$home
    SELECTED_MAJOR=$major
    break
  fi
  REJECTED="${REJECTED}${REJECTED:+, }$home (JDK $major)"
done

if [ -z "$SELECTED_JAVA" ]; then
  fail "No usable JDK found (need 17–21 with javac)"
  [ -n "$REJECTED" ] && printf '    rejected: %s\n' "$REJECTED"
  printf '    AGP 8.7.3 refuses JDK 22+; JDK 21 is the safest choice.\n'
  printf '    Install one:  sudo apt install openjdk-21-jdk   (or: brew install openjdk@21)\n'
  printf '    Then:         %s --java-home /path/to/jdk-21\n' "$0"
  exit 2
fi
ok "java $SELECTED_JAVA ${DIM}($(describe_java "$SELECTED_JAVA"))$OFF"

# --------------------------------------------------------------------- SDK

sdk_from_properties() {
  [ -f local.properties ] || return 0
  sed -n 's/^sdk\.dir=//p' local.properties | tail -1 |
    sed 's/\\\\/\\/g; s/\\:/:/g; s/\\ / /g'
}

SDK=''
for candidate in "$(sdk_from_properties)" "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
                 "$HOME/Android/Sdk" "$HOME/Library/Android/sdk" /usr/lib/android-sdk; do
  if [ -n "$candidate" ] && [ -d "$candidate/platforms/android-34" ]; then
    SDK=$candidate
    break
  fi
done

if [ -z "$SDK" ]; then
  # Distinguish "no SDK at all" from "SDK without platform 34".
  PARTIAL=''
  for candidate in "$(sdk_from_properties)" "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
                   "$HOME/Android/Sdk" "$HOME/Library/Android/sdk" /usr/lib/android-sdk; do
    [ -n "$candidate" ] && [ -d "$candidate" ] && PARTIAL=$candidate && break
  done
  if [ -n "$PARTIAL" ]; then
    fail "Android SDK platform 34 is missing in $PARTIAL"
    printf '    Install it:  %s/cmdline-tools/latest/bin/sdkmanager "platforms;android-34" "build-tools;34.0.0"\n' "$PARTIAL"
  else
    fail "Android SDK not found"
    printf '    Set ANDROID_HOME, or write your SDK path to android/local.properties:\n'
    printf '      echo "sdk.dir=$HOME/Android/Sdk" > local.properties\n'
    printf '    No SDK yet? Install the command-line tools, then:\n'
    printf '      sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"\n'
  fi
  exit 2
fi

BUILD_TOOLS=$(ls -1 "$SDK/build-tools" 2>/dev/null | sort -V | tail -1)
if [ -z "$BUILD_TOOLS" ]; then
  fail "No build-tools installed in $SDK/build-tools"
  printf '    Install them:  %s/cmdline-tools/latest/bin/sdkmanager "build-tools;34.0.0"\n' "$SDK"
  exit 2
fi
ok "sdk  $SDK ${DIM}(platform 34, build-tools $BUILD_TOOLS)$OFF"

# Keep the SDK path where Gradle will find it next time too.
if [ "$(sdk_from_properties)" != "$SDK" ]; then
  printf 'sdk.dir=%s\n' "$SDK" > local.properties
  printf '  %s·%s wrote local.properties\n' "$DIM" "$OFF"
fi

if [ ! -f ./gradlew ]; then
  die "gradlew is missing from $(pwd)" "Expected the Gradle wrapper next to this script."
fi
[ -x ./gradlew ] || chmod +x ./gradlew

# ------------------------------------------------------------------- build

if [ "$DO_CLEAN" = 1 ]; then
  step "gradle clean"
  JAVA_HOME="$SELECTED_JAVA" ANDROID_HOME="$SDK" ./gradlew clean || exit 1
fi

step "gradle $TASK"
if ! JAVA_HOME="$SELECTED_JAVA" ANDROID_HOME="$SDK" ./gradlew "$TASK"; then
  fail "Gradle failed — see its output above"
  exit 1
fi

APK=$(ls -1t app/build/outputs/apk/"$APK_SUBDIR"/$APK_GLOB 2>/dev/null | head -1)
if [ -z "$APK" ]; then
  die "Gradle finished but produced no APK" "Looked in app/build/outputs/apk/$APK_SUBDIR/"
fi

BYTES=$(wc -c < "$APK" | tr -d ' ')
if [ "$BYTES" -ge 1048576 ]; then
  SIZE="$((BYTES / 1048576)).$(((BYTES % 1048576) * 10 / 1048576)) MB"
else
  SIZE="$((BYTES / 1024)) KB"
fi

printf '\n'
ok "built ${DIM}$(pwd)/$APK${OFF} ($SIZE)"

if [ "$DO_INSTALL" = 1 ]; then
  ADB=''
  if command -v adb >/dev/null 2>&1; then
    ADB=$(command -v adb)
  elif [ -x "$SDK/platform-tools/adb" ]; then
    ADB="$SDK/platform-tools/adb"
  fi
  if [ -z "$ADB" ]; then
    fail "adb not found — install platform-tools: sdkmanager \"platform-tools\""
    exit 1
  fi
  step "adb install -r $APK"
  "$ADB" install -r "$APK" || exit 1
  ok "installed on the connected device"
else
  printf '    install: adb install -r "%s/%s"\n' "$(pwd)" "$APK"
fi

printf '\n    next: stickerpak build <pack> → push the .stickerpak → Import → Add to WhatsApp\n\n'
exit 0
