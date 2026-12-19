#!/bin/sh
# Builds the native launcher stub for every Windows architecture with zig (https://ziglang.org).
# Usage: ZIG=/path/to/zig.exe sh stub/build-stubs.sh
set -e
ZIG="${ZIG:-zig}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../resources/stubs"
mkdir -p "$OUT"
cd "$HERE"
for arch in x86_64:x64 x86:x86 aarch64:arm64; do
  t="${arch%%:*}"; name="${arch##*:}"
  "$ZIG" cc -target "$t-windows-gnu" -Os -s -municode -Wl,--subsystem,windows \
    -DMINIZ_NO_STDIO -DMINIZ_NO_TIME -DMINIZ_NO_ARCHIVE_WRITING_APIS -DMINIZ_NO_ZLIB_COMPATIBLE_NAMES \
    -fno-sanitize=undefined \
    stub.c vendor/miniz.c stub.rc -lcomctl32 -lshell32 -luser32 -lgdi32 -lkernel32 \
    -o "$OUT/stub-$name.exe"
  rm -f "$OUT/stub-$name.pdb"
  echo "built stub-$name.exe"
done
