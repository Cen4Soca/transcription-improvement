#!/usr/bin/env bash
#
# Download a pinned static ffmpeg / ffprobe (linux arm64) and lay it out as a Lambda layer:
#
#   infra/assets/ffmpeg-layer/bin/ffmpeg
#   infra/assets/ffmpeg-layer/bin/ffprobe        (a layer's bin/ appears at /opt/bin in Lambda)
#
# The on-screen text pipeline (ScreenTextPipeline) packages this directory as a layer for the
# extract-frames Lambda (arm64). Run it once before `cdk synth` / `cdk deploy`:
#
#   ./infra/scripts/fetch-ffmpeg-layer.sh
#
# The binaries are NOT committed (the directory is git-ignored). The archive is verified against
# a pinned SHA-256, so the layer content is reproducible.
#
# License: the johnvansickle.com static builds are GPL builds. They are only executed inside this
# project's own Lambda function and are not redistributed, which does not trigger the GPL's
# distribution obligations. Review that with your legal contact before changing how they are used.
# The pipeline only needs decoding, the `select`/`metadata` filters and the mjpeg encoder, so an
# LGPL build would also work: to switch, change VERSION/URL/SHA256 below.

set -euo pipefail

VERSION="6.0.1"
URL="https://johnvansickle.com/ffmpeg/old-releases/ffmpeg-${VERSION}-arm64-static.tar.xz"
SHA256="7dbd8e2f47bd83de591b9d6ea70e67d32d9aa97e7d47ae402b60c2fe3fd4d0ab"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAYER_DIR="${SCRIPT_DIR}/../assets/ffmpeg-layer"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

if [[ -x "${LAYER_DIR}/bin/ffmpeg" && -x "${LAYER_DIR}/bin/ffprobe" && "${1:-}" != "--force" ]]; then
  echo "ffmpeg layer already present at ${LAYER_DIR} (use --force to re-download)."
  exit 0
fi

ARCHIVE="${WORK_DIR}/ffmpeg.tar.xz"
echo "Downloading ${URL}"
curl --fail --silent --show-error --location --max-time 600 --output "${ARCHIVE}" "${URL}"

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${ARCHIVE}" | awk '{print $1}')"
else
  ACTUAL="$(shasum -a 256 "${ARCHIVE}" | awk '{print $1}')"
fi
if [[ "${ACTUAL}" != "${SHA256}" ]]; then
  echo "SHA-256 mismatch for ${URL}" >&2
  echo "  expected: ${SHA256}" >&2
  echo "  actual:   ${ACTUAL}" >&2
  exit 1
fi

tar -xJf "${ARCHIVE}" -C "${WORK_DIR}"
EXTRACTED="$(find "${WORK_DIR}" -maxdepth 1 -type d -name 'ffmpeg-*-static' | head -n 1)"
if [[ -z "${EXTRACTED}" || ! -f "${EXTRACTED}/ffmpeg" || ! -f "${EXTRACTED}/ffprobe" ]]; then
  echo "Unexpected archive layout: ffmpeg / ffprobe not found" >&2
  exit 1
fi

rm -rf "${LAYER_DIR}"
mkdir -p "${LAYER_DIR}/bin"
cp "${EXTRACTED}/ffmpeg" "${EXTRACTED}/ffprobe" "${LAYER_DIR}/bin/"
chmod 755 "${LAYER_DIR}/bin/ffmpeg" "${LAYER_DIR}/bin/ffprobe"

echo "ffmpeg layer ready at ${LAYER_DIR} (ffmpeg ${VERSION}, linux arm64)."
