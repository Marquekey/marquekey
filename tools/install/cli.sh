#!/bin/sh
set -eu

REPOSITORY=marquekey/marquekey
ISSUER=https://token.actions.githubusercontent.com
IDENTITY='^https://github\.com/marquekey/marquekey/\.github/workflows/cli-release\.yml@refs/tags/cli/v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
COSIGN_IMAGE=ghcr.io/sigstore/cosign/cosign:v2.6.1@sha256:68839b7f13dac5a6744a5d8818e984dd39183374e37855c19e14d623d9bc9037

VERSION=""
DIR="${HOME:-.}/.local/bin"
TEMP_DIR=""

say() {
  printf '%s\n' "$*" >&2
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

usage() {
  say "usage: cli.sh [--version X.Y.Z] [--dir DIR] [--repository OWNER/NAME]"
  say "Installs the Marquekey CLI after verifying that the release workflow of Marquekey signed it."
  say "Before the public launch the release is private: sign in with 'gh auth login' or export GH_TOKEN."
}

cleanup() {
  if [ -n "$TEMP_DIR" ]; then
    rm -rf "$TEMP_DIR"
  fi
}
trap cleanup EXIT INT TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) [ "$#" -ge 2 ] || fail "--version needs a value"; VERSION=$2; shift 2 ;;
    --dir) [ "$#" -ge 2 ] || fail "--dir needs a value"; DIR=$2; shift 2 ;;
    --repository) [ "$#" -ge 2 ] || fail "--repository needs a value"; REPOSITORY=$2; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) usage; fail "unknown option $1" ;;
  esac
done

case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) fail "unsupported OS $(uname -s); the CLI ships for linux/amd64, linux/arm64 and darwin/arm64" ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) ARCH=amd64 ;;
  arm64 | aarch64) ARCH=arm64 ;;
  *) fail "unsupported architecture $(uname -m); the CLI ships for linux/amd64, linux/arm64 and darwin/arm64" ;;
esac

[ "$OS/$ARCH" != darwin/amd64 ] || fail "unsupported platform darwin/amd64; the CLI ships for linux/amd64, linux/arm64 and darwin/arm64"

case "$VERSION" in
  '' | [0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "the version must look like 1.2.3" ;;
esac

command -v gh >/dev/null 2>&1 || fail "gh is required to download from the private releases of $REPOSITORY"

if [ -z "$VERSION" ]; then
  tag=$(gh release list --repo "$REPOSITORY" --limit 100 --json tagName --jq '[.[] | select(.tagName | startswith("cli/v"))][0].tagName') ||
    fail "could not list the releases of $REPOSITORY; sign in with gh auth login"
  [ -n "$tag" ] || fail "$REPOSITORY has no CLI release"
  VERSION=${tag#cli/v}
fi

TAG="cli/v$VERSION"
ASSET="marquekey_${VERSION}_${OS}_${ARCH}"
TEMP_DIR=$(mktemp -d)

say "==> Downloading $ASSET from $REPOSITORY"
gh release download "$TAG" --repo "$REPOSITORY" --dir "$TEMP_DIR" --pattern "$ASSET" --pattern "$ASSET.sigstore.json" ||
  fail "could not download $TAG; check the version and your access to $REPOSITORY"

verify() {
  if command -v cosign >/dev/null 2>&1; then
    cosign verify-blob --bundle "$TEMP_DIR/$ASSET.sigstore.json" --certificate-identity-regexp "$IDENTITY" \
      --certificate-oidc-issuer "$ISSUER" "$TEMP_DIR/$ASSET" >/dev/null 2>&1
  elif command -v docker >/dev/null 2>&1; then
    docker run --rm -v "$TEMP_DIR:/blob:ro" "$COSIGN_IMAGE" verify-blob --bundle "/blob/$ASSET.sigstore.json" \
      --certificate-identity-regexp "$IDENTITY" --certificate-oidc-issuer "$ISSUER" "/blob/$ASSET" >/dev/null 2>&1
  else
    fail "cosign or docker is required to verify the signature; nothing was installed"
  fi
}

say "==> Verifying the signature"
verify || fail "$ASSET is not signed by the release workflow of Marquekey; nothing was installed"

mkdir -p "$DIR"
chmod 755 "$TEMP_DIR/$ASSET"
mv "$TEMP_DIR/$ASSET" "$DIR/marquekey"
say "==> Installed marquekey $VERSION at $DIR/marquekey"
case ":$PATH:" in
  *":$DIR:"*) ;;
  *) say "Add $DIR to your PATH to run it." ;;
esac
