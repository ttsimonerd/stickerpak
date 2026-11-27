#!/usr/bin/env bash
#
# Create the Android signing key once, and upload it as the four repository
# secrets the release workflow already reads.
#
#   android/setup-signing.sh                     prompt, then create and upload
#   android/setup-signing.sh --yes               no prompt (scripts, non-TTY)
#   android/setup-signing.sh --repo you/name     target another repository
#   android/setup-signing.sh --force             replace an existing key
#
# Android installs a new APK over an installed app only when both are signed
# with the same certificate. The workflow's fallback is the debug key, which
# GitHub generates fresh on every run, so a debug-signed release can never
# install over an earlier one. One shared key fixes that: every later release
# updates in place and keeps the imported packs.
#
# The key is the app's identity. Back up release.keystore and
# release-signing.txt somewhere safe; both are git-ignored.
set -u

SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
cd "$(dirname "$SELF")" || exit 1

KEYSTORE=release.keystore
CREDS=release-signing.txt
ALIAS=stickerpak
REPO=''
FORCE=0
ASSUME_YES=0

die() {
  printf 'error: %s\n' "$1" >&2
  shift
  for line in "$@"; do printf '  %s\n' "$line" >&2; done
  exit 1
}

usage() { sed -n '2,10p' "$SELF" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y)  ASSUME_YES=1 ;;
    --force)   FORCE=1 ;;
    --repo)
      [ $# -ge 2 ] || die "--repo needs owner/name"
      REPO=$2; shift ;;
    --repo=*)  REPO=${1#*=} ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" "Try: $0 --help" ;;
  esac
  shift
done

# ------------------------------------------------------------------ keytool

KEYTOOL=''
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/keytool" ]; then
  KEYTOOL=$JAVA_HOME/bin/keytool
elif command -v keytool >/dev/null 2>&1; then
  KEYTOOL=$(command -v keytool)
fi
[ -n "$KEYTOOL" ] || die "keytool not found" \
  "It ships with any JDK 17-21. Install one, or set JAVA_HOME to it."

# --------------------------------------------------------------------- repo

if [ -z "$REPO" ]; then
  REPO=$(git config --get remote.origin.url 2>/dev/null |
    sed -e 's#^git@github.com:##' -e 's#^https://github.com/##' -e 's#\.git$##')
fi
[ -n "$REPO" ] || die "no GitHub repository known" \
  "Pass one: $0 --repo owner/name"
case "$REPO" in
  */*) ;;
  *) die "--repo must look like owner/name (got: $REPO)" ;;
esac

# --------------------------------------------------------------- existing key

if [ -f "$KEYSTORE" ] && [ "$FORCE" != 1 ]; then
  printf '%s already exists, so the key is already set up.\n' "$KEYSTORE"
  printf 'Replacing it would break updates on every installed phone.\n'
  printf 'Reuse it, or rerun with --force if you really mean to start a new identity.\n'
  exit 0
fi

if [ "$ASSUME_YES" != 1 ]; then
  printf 'This creates a signing key for %s and uploads it as repository secrets.\n' "$REPO"
  printf 'It becomes the app identity: every future update must carry it.\n'
  printf 'Continue? [y/N] '
  read -r answer || answer=''
  case "$answer" in
    y|Y|yes|YES) ;;
    *) printf 'Cancelled. Nothing was written.\n'; exit 1 ;;
  esac
fi

# ---------------------------------------------------------------- make a key

rand_pass() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 16
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' | cut -c1-32
  fi
}

PASS=$(rand_pass)
[ "${#PASS}" -ge 12 ] || die "could not generate a password"

printf 'Creating %s (RSA 2048, valid 10000 days)…\n' "$KEYSTORE"
"$KEYTOOL" -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 -alias "$ALIAS" \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=StickerPak, O=stickerpak" \
  -storepass "$PASS" -keypass "$PASS" >/dev/null 2>&1 ||
  die "keytool failed" "Nothing was written. Is $KEYSTORE writable?"
chmod 600 "$KEYSTORE"

FPR=$("$KEYTOOL" -list -v -keystore "$KEYSTORE" -storepass "$PASS" 2>/dev/null |
  awk -F': ' '/SHA256:/ {print $2; exit}' | tr -d ' ')
[ -n "$FPR" ] || die "could not read the new certificate back"

umask 077
{
  printf 'stickerpak Android signing key\n'
  printf 'keystore: %s\n' "$KEYSTORE"
  printf 'alias:    %s\n' "$ALIAS"
  printf 'password: %s\n' "$PASS"
  printf 'sha256:   %s\n' "$FPR"
  printf '\nGitHub secrets: KEYSTORE_BASE64, KEYSTORE_PASSWORD, KEY_ALIAS, KEY_PASSWORD\n'
} > "$CREDS"

# ------------------------------------------------------------------- secrets

SECRETS_SET=0
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  printf 'Uploading secrets to %s…\n' "$REPO"
  if base64 < "$KEYSTORE" | tr -d '\n' |
       gh secret set KEYSTORE_BASE64 --repo "$REPO" >/dev/null 2>&1 &&
     gh secret set KEYSTORE_PASSWORD --repo "$REPO" --body "$PASS" >/dev/null 2>&1 &&
     gh secret set KEY_ALIAS --repo "$REPO" --body "$ALIAS" >/dev/null 2>&1 &&
     gh secret set KEY_PASSWORD --repo "$REPO" --body "$PASS" >/dev/null 2>&1; then
    SECRETS_SET=1
  else
    printf 'warning: could not upload the secrets (no permission on %s?)\n' "$REPO" >&2
  fi
else
  printf 'warning: gh is missing or not signed in, so the secrets were not uploaded\n' >&2
fi

# ------------------------------------------------------------------- summary

printf '\n'
printf '  key        %s/%s (alias %s)\n' "$(pwd)" "$KEYSTORE" "$ALIAS"
printf '  password   %s/%s\n' "$(pwd)" "$CREDS"
printf '  SHA-256    %s\n' "$FPR"
printf '\n'

if [ "$SECRETS_SET" = 1 ]; then
  printf 'Done. The next tagged release is signed with this key; install it once\n'
  printf 'over the current debug build with an uninstall first, and updates after\n'
  printf 'that install in place.\n'
else
  cat <<EOF
Set these four secrets at
  https://github.com/$REPO/settings/secrets/actions
  KEYSTORE_BASE64     $(base64 < "$KEYSTORE" | tr -d '\n' | wc -c | tr -d ' ') characters: base64 of $KEYSTORE
  KEYSTORE_PASSWORD   the password in $CREDS
  KEY_ALIAS           $ALIAS
  KEY_PASSWORD        the password in $CREDS
EOF
fi

printf '\nBack up %s and %s somewhere safe. Losing the key means no\n' "$KEYSTORE" "$CREDS"
printf 'installed copy can be updated again.\n'
printf 'Fingerprint for Obtainium ("Expected signing certificate hashes"):\n'
printf '  %s\n\n' "$(printf '%s' "$FPR" | tr 'A-F' 'a-f' | tr -d ':')"
