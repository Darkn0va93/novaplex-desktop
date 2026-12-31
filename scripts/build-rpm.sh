#!/usr/bin/env bash
# Build an RPM for N0VAPlex Desktop directly with rpmbuild.
#
# Why not electron-builder's rpm target? It shells out to its bundled
# fpm-1.9.3, whose Ruby needs libcrypt.so.1 (gone from Fedora >= 38) and
# whose spec relies on a buildroot location rpm >= 6 no longer honors.
# This script packages dist/linux-unpacked with the system rpmbuild instead.
#
# Usage: scripts/build-rpm.sh
# Output: dist/N0VAPlex-Desktop-<version>.<arch>.rpm
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION=$(node -p "require('./package.json').version")
ARCH=$(uname -m)
UNPACKED="$ROOT/dist/linux-unpacked"
OUT="$ROOT/dist/N0VAPlex-Desktop-${VERSION}.${ARCH}.rpm"

bash scripts/fetch-mpv.sh

if [ ! -x "$UNPACKED/novaplex-desktop" ]; then
  echo "==> dist/linux-unpacked missing; building dir target"
  npx electron-builder --linux dir
fi

SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/nvdx-rpm-XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT
TOP="$SCRATCH/rpm"
mkdir -p "$TOP"/{BUILD,BUILDROOT,RPMS,SRPMS,SPECS,SOURCES}

STAGE="$SCRATCH/stage"
mkdir -p "$STAGE"
cp -a "$UNPACKED" "$STAGE/novaplex-desktop"

# --- .desktop entry -------------------------------------------------------
mkdir -p "$STAGE/usr/share/applications" "$STAGE/usr/share/icons/hicolor/512x512/apps" "$STAGE/usr/bin"
cat > "$STAGE/usr/share/applications/novaplex-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=N0VAPlex Desktop
Comment=Offline media client for N0VAPlex
Exec=/usr/bin/novaplex-desktop
Icon=novaplex-desktop
Terminal=false
Categories=AudioVideo;Video;Network;
StartupWMClass=novaplex-desktop
EOF
if [ ! -f "$ROOT/build/icon.png" ]; then
  echo "!! build/icon.png missing (needed for the RPM)" >&2
  exit 1
fi
cp "$ROOT/build/icon.png" "$STAGE/usr/share/icons/hicolor/512x512/apps/novaplex-desktop.png"
ln -s /opt/novaplex-desktop/novaplex-desktop "$STAGE/usr/bin/novaplex-desktop"

# --- spec ------------------------------------------------------------------
cat > "$TOP/SPECS/novaplex-desktop.spec" <<EOF
Name:           novaplex-desktop
Version:        $VERSION
Release:        1
Summary:        Desktop client for the N0VAPlex media server
License:        MIT
URL:            https://git.example.com/novaplex-desktop
Vendor:         N0VAPlex
Packager:       Hermes <hermes@example.com>
AutoReqProv:    no
# Electron runtime deps (upstream Electron binary dependency list)
Requires:       gtk3 nss libX11 libXcomposite libXdamage libXext libXfixes
Requires:       libXrandr libxkbcommon libdrm mesa-libgbm alsa-lib
Requires:       at-spi2-atk atk cups-libs pango

%description
N0VAPlex Desktop wraps the N0VAPlex web UI in a native window with
local media caching and downloads for offline playback.

%install
mkdir -p %{buildroot}/opt
cp -a $STAGE/novaplex-desktop %{buildroot}/opt/novaplex-desktop
mkdir -p %{buildroot}/usr/share/applications
mkdir -p %{buildroot}/usr/share/icons/hicolor/512x512/apps
mkdir -p %{buildroot}/usr/bin
cp -a $STAGE/usr/share/applications/novaplex-desktop.desktop %{buildroot}/usr/share/applications/
cp -a $STAGE/usr/share/icons/hicolor/512x512/apps/novaplex-desktop.png \\
    %{buildroot}/usr/share/icons/hicolor/512x512/apps/
cp -a $STAGE/usr/bin/novaplex-desktop %{buildroot}/usr/bin/novaplex-desktop

%post
# Electron's chrome-sandbox must be setuid-root for the sandbox to work.
chmod 4755 /opt/novaplex-desktop/chrome-sandbox 2>/dev/null || true
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q %{_datadir}/applications || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t %{_datadir}/icons/hicolor || true

%postun
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q %{_datadir}/applications || true

%files
/opt/novaplex-desktop
/usr/share/applications/novaplex-desktop.desktop
/usr/bin/novaplex-desktop
/usr/share/icons/hicolor/512x512/apps/novaplex-desktop.png

%changelog
* $(date '+%a %b %d %Y') Hermes <hermes@example.com> - $VERSION-1
- Initial RPM release
EOF

# --- build -----------------------------------------------------------------
# The upstream mpv bundle (JJenkx/mpv-atmos-patched v0.1.8) ships
# lib/ossl-modules/legacy.so with a CORRUPTED RUNPATH: 'RIGIN/../lib' —
# the bundle's own build ate the '$O' of an unquoted '$ORIGIN' in a
# patchelf call. The module still loads in practice (libcrypto.so.4 is
# already in the process link-map via the other bundle libs' $ORIGIN
# runpaths), and the AppImage ships the same bytes, so ignore rpmbuild's
# "invalid RPATH" QA class (bit 0x0002) rather than diverging the RPM
# from the AppImage. Repair properly if upstream ever fixes the tarball.
export QA_RPATHS=$(( ${QA_RPATHS:-0} | 0x0002 ))
rpmbuild -bb \
  --target "${ARCH}-linux" \
  --define "_topdir $TOP" \
  --define "_sourcedir $TOP/SOURCES" \
  --define "_rpmdir $TOP/RPMS" \
  --define "_tmppath $SCRATCH" \
  "$TOP/SPECS/novaplex-desktop.spec"

RPM_PATH=$(find "$TOP/RPMS" -name "*.rpm" | head -1)
if [ -z "$RPM_PATH" ]; then
  echo "!! rpmbuild produced no rpm" >&2
  exit 1
fi
mkdir -p "$ROOT/dist"
cp "$RPM_PATH" "$OUT"
echo "==> built: $OUT"
ls -la "$OUT"