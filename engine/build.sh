#!/usr/bin/env bash
# Compiles OpenMM (Reference + CPU platforms, XML serialization) and our C wrapper
# to WebAssembly with Emscripten. Output: public/engine/openmm.{js,wasm}
#
# Sources and toolchain are pinned and fetched into a cache directory
# (PM_CACHE, default .cache/ in the repo). The compiled output is committed,
# so this only needs to run when the wrapper or the pinned versions change.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${PM_CACHE:-$ROOT/.cache}"
OPENMM_TAG="8.6.1"
EMSDK_VERSION="7.0.5"
THREAD_POOL="${PM_ENGINE_THREAD_POOL:-10}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN)}"

EMSDK="$CACHE/emsdk"
OMM="$CACHE/openmm"
OBJ="$CACHE/openmm-wasm-obj"
OUT="$ROOT/public/engine"
mkdir -p "$CACHE" "$OBJ" "$OUT"

if [ ! -d "$EMSDK" ]; then
  git clone --quiet --depth 1 https://github.com/emscripten-core/emsdk.git "$EMSDK"
fi
if [ ! -d "$EMSDK/upstream/emscripten" ]; then
  "$EMSDK/emsdk" install "$EMSDK_VERSION"
  "$EMSDK/emsdk" activate "$EMSDK_VERSION"
fi
# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1

if [ ! -d "$OMM" ]; then
  git clone --quiet --depth 1 --branch "$OPENMM_TAG" https://github.com/openmm/openmm.git "$OMM"
fi

INCLUDES=(-I"$ROOT/engine/overrides")
for d in openmmapi olla libraries/jama libraries/quern libraries/lepton libraries/sfmt libraries/lbfgs \
         libraries/hilbert libraries/csha1 libraries/pocketfft libraries/vkfft libraries/irrxml \
         platforms/reference serialization platforms/cpu; do
  INCLUDES+=(-I"$OMM/$d/include" -I"$OMM/$d/include/openmm" -I"$OMM/$d/include/openmm/internal" -I"$OMM/$d/src")
done
INCLUDES+=(-I"$OMM/platforms/reference/src/SimTKReference" -I"$OMM/platforms/reference/src/SimTKUtilities" -I"$OMM/src")

CXXFLAGS=(-O3 -DNDEBUG -std=gnu++17 -pthread -msimd128 -fwasm-exceptions -Wno-everything
  -DOPENMM_LIBRARY_NAME=OpenMM -DOPENMM_MAJOR_VERSION=8 -DOPENMM_MINOR_VERSION=6 -DOPENMM_BUILD_VERSION=1
  -DOPENMM_USE_STATIC_LIBRARIES -DOPENMM_BUILDING_STATIC_LIBRARY
  -DLEPTON_USE_STATIC_LIBRARIES -DLEPTON_BUILDING_STATIC_LIBRARY
  -DOPENMM_CPU_BUILDING_STATIC_LIBRARY -DIEEE_8087)

SOURCES=()
while IFS= read -r f; do SOURCES+=("$f"); done < <(
  find "$OMM/openmmapi/src" "$OMM/olla/src" "$OMM/libraries/quern/src" "$OMM/libraries/lepton/src" \
       "$OMM/libraries/sfmt/src" "$OMM/libraries/lbfgs/src" "$OMM/libraries/hilbert/src" \
       "$OMM/libraries/csha1/src" "$OMM/libraries/irrxml/src" "$OMM/platforms/reference/src" \
       "$OMM/serialization/src" "$OMM/platforms/cpu/src" -name '*.cpp' | sort)
SOURCES+=("$ROOT/engine/src/pm_openmm.cpp")

FLAGS_FILE="$OBJ/flags.txt"
printf '%s\n' "${CXXFLAGS[@]}" "${INCLUDES[@]}" > "$FLAGS_FILE.new"
if ! cmp -s "$FLAGS_FILE.new" "$FLAGS_FILE" 2>/dev/null; then
  rm -f "$OBJ"/*.o
  mv "$FLAGS_FILE.new" "$FLAGS_FILE"
fi

compile_one() {
  local src="$1" obj
  obj="$OBJ/$(printf '%s' "$src" | shasum | cut -c1-16).o"
  if [ ! -f "$obj" ] || [ "$src" -nt "$obj" ]; then
    em++ @"$FLAGS_FILE" -c "$src" -o "$obj" || { echo "FAILED: $src" >&2; exit 255; }
  fi
  printf '%s\n' "$obj"
}
export -f compile_one
export OBJ FLAGS_FILE

echo "Compiling ${#SOURCES[@]} files with $JOBS jobs…"
printf '%s\n' "${SOURCES[@]}" | xargs -P "$JOBS" -I{} bash -c 'compile_one "$1"' _ {} > "$OBJ/objects.txt"

EXPORTED_RUNTIME='["ccall","cwrap","HEAPF32","HEAPF64","HEAP32","stringToUTF8","lengthBytesUTF8","UTF8ToString"]'
em++ -O3 -pthread -msimd128 -fwasm-exceptions @"$OBJ/objects.txt" -o "$OUT/openmm.js" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createOpenMM \
  -sENVIRONMENT=web,worker,node \
  -sPTHREAD_POOL_SIZE="$THREAD_POOL" \
  -sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=0 \
  -sEXPORTED_FUNCTIONS='["_malloc","_free"]' \
  -sEXPORTED_RUNTIME_METHODS="$EXPORTED_RUNTIME"

ls -la "$OUT"
