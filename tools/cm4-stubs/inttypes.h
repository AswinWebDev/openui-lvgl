/* Freestanding shim for the size report: LVGL only needs the integer types. */
#ifndef OUI_CM4_STUB_INTTYPES_H
#define OUI_CM4_STUB_INTTYPES_H
#include <stdint.h>
#define PRId32 "ld"
#define PRIu32 "lu"
#define PRIx32 "lx"
#define PRIX32 "lX"
#define PRId64 "lld"
#define PRIu64 "llu"
#define PRIx64 "llx"
#endif
