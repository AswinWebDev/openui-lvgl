#!/usr/bin/env bash
# Cross-compile the device renderer for an ARM Cortex-M4F and report its code
# size and the RAM oui_create() reserves. Uses clang (any recent LLVM, including
# Apple's) or arm-none-eabi-gcc. Compile-only: nothing is linked or run.
set -euo pipefail
cd "$(dirname "$0")/.."
LVGL=${LVGL:-vendor/lvgl-9.2.2}
OUT=build/cm4
mkdir -p "$OUT"
if command -v arm-none-eabi-gcc >/dev/null 2>&1; then
  CC=(arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16)
  SIZE=arm-none-eabi-size
  DUMP=(arm-none-eabi-objdump)
else
  CC=(clang --target=thumbv7em-none-eabihf -mcpu=cortex-m4 -mfloat-abi=hard -mthumb)
  SIZE=$(xcrun --find llvm-size 2>/dev/null || command -v llvm-size)
  DUMP=($(xcrun --find llvm-objdump 2>/dev/null || command -v llvm-objdump))
fi
FLAGS=(-Os -ffunction-sections -fdata-sections -ffreestanding -nostdlibinc -DLV_CONF_INCLUDE_SIMPLE -Iconfig -I"$LVGL" -Iinclude -Isrc -Itools/cm4-stubs -w)
echo "compiler: ${CC[*]}"
for f in src/openui_lvgl.c src/oui_widgets.c tools/cm4-sizes.c; do
  "${CC[@]}" "${FLAGS[@]}" -c "$f" -o "$OUT/$(basename "$f" .c).o"
done
echo
echo "Renderer code and data on Cortex-M4F (-Os), per object:"
"$SIZE" "$OUT/openui_lvgl.o" "$OUT/oui_widgets.o"
text=$("$SIZE" "$OUT/openui_lvgl.o" "$OUT/oui_widgets.o" | awk 'NR>1 {t+=$1; d+=$2; b+=$3} END {print t, d, b}')
read -r T D B <<<"$text"
hex=$("${DUMP[@]}" -s -j .rodata.oui_target_sizes "$OUT/cm4-sizes.o" | awk '/^ 0000/ {print $2 $3 $4 $5}')
le() { echo $((16#${1:6:2}${1:4:2}${1:2:2}${1:0:2})); }
UI=$(le "${hex:0:8}"); NODE=$(le "${hex:8:8}"); TOK=$(le "${hex:16:8}"); PTR=$(le "${hex:24:8}")
# oui_create() with the default config: 128 nodes, 24 options, 1024-byte lines, 256-byte strings.
NODES=128 OPTS=24 LINE=1024 TEXT=256
OUTBUF=$((64 + 4 * TEXT)); [ $OUTBUF -lt $LINE ] && OUTBUF=$LINE
RAM=$((UI + NODES * NODE + (8 + 2 * OPTS) * TOK + 2 * (LINE + 1) + OUTBUF + (NODES + OPTS) * PTR))
echo
echo "Renderer total: .text $T bytes, .data $D, .bss $B"
echo "sizeof on target: oui_ui $UI, oui_node_t $NODE, token $TOK, pointer $PTR"
echo "RAM reserved by oui_create() with the defaults (128 nodes, 1024-byte lines): $RAM bytes, from the LVGL heap"
printf '{"text":%d,"data":%d,"bss":%d,"sizeof_ui":%d,"sizeof_node":%d,"create_ram_default":%d}\n' "$T" "$D" "$B" "$UI" "$NODE" "$RAM" > "$OUT/size.json"
