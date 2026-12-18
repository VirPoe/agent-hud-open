#!/usr/bin/env bash
# Builds Agent HUD's Windows NSIS installer on Linux.
#
# The Windows toolchain is MSVC's headers and libraries, fetched by
# `cargo xwin cache xwin`, plus LLVM's clang-cl and lld-link. Linux file names
# are case-sensitive while Windows' are not, so this script also lays out a
# case-tolerant copy of the MSVC include trees under .build/win-inc.
#
# Output: dist/windows/ with the installer, SHA256SUMS and provenance.json.
# Signing is not attempted: no certificate is available, so the installer is
# unsigned (see docs/windows-release.md).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"
target=x86_64-pc-windows-msvc
cache="${CARGO_XWIN_CACHE:-$HOME/.cache/cargo-xwin/xwin}"
inc="$root/.build/win-inc"
out="$root/dist/windows"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing $1. See docs/windows-release.md for the prerequisites." >&2
    exit 1
  }
}
for tool in cargo rustup pnpm node bun; do need "$tool"; done
command -v makensis >/dev/null 2>&1 || need makensis
clang_cl=$(command -v clang-cl || command -v clang-cl-19 || true)
[ -n "$clang_cl" ] || { echo "Missing clang-cl (LLVM 19)." >&2; exit 1; }
need lld-link
need llvm-lib
need llvm-rc
rustup target list --installed | grep -qx "$target" || {
  echo "Installing the Rust $target target..." >&2
  rustup target add "$target"
}

if [ ! -d "$cache/crt/include" ] || [ ! -d "$cache/sdk/include/um" ]; then
  cargo xwin cache xwin --xwin-arch x86_64
fi

# A case-tolerant copy of the four include trees: every file keeps its name
# and gains a lower-case alias, and headers the compiler still cannot find are
# linked from their lower-case source until a probe translation unit compiles.
rm -rf -- "$inc"
for pair in "crt:$cache/crt/include" "ucrt:$cache/sdk/include/ucrt" \
  "um:$cache/sdk/include/um" "shared:$cache/sdk/include/shared" \
  "winrt:$cache/sdk/include/winrt"; do
  name=${pair%%:*}
  src=${pair#*:}
  mkdir -p "$inc/$name"
  (cd "$src" && find . -type f | while read -r f; do
    rel=${f#./}
    mkdir -p "$inc/$name/$(dirname "$rel")"
    ln -sf "$src/$rel" "$inc/$name/$rel"
    low=$(printf '%s' "$rel" | tr 'A-Z' 'a-z')
    if [ "$low" != "$rel" ]; then
      mkdir -p "$inc/$name/$(dirname "$low")"
      ln -sf "$src/$rel" "$inc/$name/$low"
    fi
  done)
done

inc_flags="-imsvc$inc/crt -imsvc$inc/ucrt -imsvc$inc/um -imsvc$inc/shared -imsvc$inc/winrt"
probe=$(mktemp /tmp/agenthud-win-probe-XXXXXX.c)
probe_object=$(mktemp /tmp/agenthud-win-probe-XXXXXX.obj)
trap 'rm -f "$probe" "$probe_object"' EXIT
for header in windows.h shlobj.h commctrl.h tlhelp32.h winternl.h objbase.h \
  shellapi.h wincred.h sddl.h wincrypt.h iphlpapi.h d3d11.h; do
  printf '#include <%s>\n' "$header" >"$probe"
  for _ in $(seq 1 20); do
    if "$clang_cl" --target="$target" $inc_flags -c "$probe" -o "$probe_object" 2>/tmp/agenthud-win-probe.log; then
      break
    fi
    missing=$(sed -n "s/.*fatal error: '\([^']*\)' file not found.*/\1/p" /tmp/agenthud-win-probe.log | head -1)
    [ -n "$missing" ] || break
    low=$(printf '%s' "$missing" | tr 'A-Z' 'a-z')
    for dir in crt ucrt um shared winrt; do
      if [ -e "$inc/$dir/$low" ]; then
        ln -sf "$(readlink -f "$inc/$dir/$low")" "$inc/$dir/$missing"
        break
      fi
    done
  done
done

export CC="$clang_cl" CXX="$clang_cl" AR=llvm-ar RC=llvm-rc
export CFLAGS_x86_64_pc_windows_msvc="$inc_flags"
export CXXFLAGS_x86_64_pc_windows_msvc="$inc_flags"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=lld-link
# lld-link on Linux does not read LIB, so the MSVC library folders go to rustc,
# which passes them on as /LIBPATH.
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="-Lnative=$cache/crt/lib/x86_64 -Lnative=$cache/sdk/lib/um/x86_64 -Lnative=$cache/sdk/lib/ucrt/x86_64"
export TAURI_ENV_TARGET_TRIPLE="$target"

pnpm --filter @agent-hud/desktop exec tauri build --target "$target"

bundle="$root/target/$target/release/bundle/nsis"
mkdir -p "$out"
installer=$(find "$bundle" -maxdepth 1 -name '*-setup.exe' | head -1)
[ -n "$installer" ] || { echo "No NSIS installer in $bundle" >&2; exit 1; }
cp "$installer" "$out/"
version=$(node -p "require('$root/src/apps/desktop/src-tauri/tauri.conf.json').version")
( cd "$out" && sha256sum -- *.exe >SHA256SUMS )
node -e "
const {execSync}=require('node:child_process');
require('node:fs').writeFileSync('$out/provenance.json', JSON.stringify({
  product: 'Agent HUD',
  version: '$version',
  revision: execSync('git rev-parse HEAD',{cwd:'$root'}).toString().trim(),
  builtOn: 'linux-x86_64 cross build',
  signed: false,
  installer: require('node:path').basename('$installer'),
}, null, 2) + '\n');
"
echo "Installer: $out/$(basename "$installer")"
