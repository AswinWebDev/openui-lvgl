SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := all

LVGL_VERSION := 9.2.2
LVGL_SHA256 := 129b4e00e06639fa79d7e8a6cab3c1ecce2445b1a246652ccd34f22e7b17ad6f
LVGL ?= vendor/lvgl-$(LVGL_VERSION)
SHA256 := $(shell command -v sha256sum >/dev/null 2>&1 && echo sha256sum || echo "shasum -a 256")

CC ?= cc
OPT ?= -O2
BUILD ?= build
SAN ?=
LVGL_CPPFLAGS := -DLV_CONF_INCLUDE_SIMPLE -Iconfig -I$(LVGL)
LVGL_CFLAGS := $(OPT) -g $(SAN) -w
OUI_CFLAGS := $(OPT) -g $(SAN) -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra -Wshadow -Wno-unused-parameter
OUI_CPPFLAGS := $(LVGL_CPPFLAGS) -Iinclude
LDLIBS := -lm

LVGL_SRC := $(shell test ! -d "$(LVGL)/src" || find "$(LVGL)/src" -name '*.c' | sort)
LVGL_OBJ := $(patsubst $(LVGL)/%.c,$(BUILD)/lvgl/%.o,$(LVGL_SRC))
OUI_SRC := src/openui_lvgl.c src/oui_widgets.c
OUI_HDR := include/openui_lvgl.h src/oui_internal.h config/lv_conf.h

.PHONY: all deps check-deps sim test test-c test-js conformance bench asan fuzz size proof check clean help web web-serve cmake-check esp32 esp32-qemu

all: $(BUILD)/oui-sim $(BUILD)/test-device ## Build the simulator and the C tests

help:
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/' | column -t -s $$'\t'

deps: ## Download the pinned LVGL release and the locked npm packages
	mkdir -p vendor
	test -f vendor/lvgl.tgz || curl -fsSL https://codeload.github.com/lvgl/lvgl/tar.gz/refs/tags/v$(LVGL_VERSION) -o vendor/lvgl.tgz
	echo '$(LVGL_SHA256)  vendor/lvgl.tgz' | $(SHA256) -c -
	tar -xzf vendor/lvgl.tgz -C vendor lvgl-$(LVGL_VERSION)/src lvgl-$(LVGL_VERSION)/lvgl.h lvgl-$(LVGL_VERSION)/lv_version.h
	npm ci --ignore-scripts --no-audit --no-fund

check-deps:
	@test -f "$(LVGL)/lvgl.h" || { echo 'LVGL missing: run make deps'; exit 1; }
	@test -d node_modules/@openuidev/lang-core || { echo 'npm packages missing: run make deps'; exit 1; }

$(BUILD)/lvgl/%.o: $(LVGL)/%.c config/lv_conf.h
	@mkdir -p $(@D)
	@$(CC) $(LVGL_CPPFLAGS) $(LVGL_CFLAGS) -c $< -o $@

$(BUILD)/liblvgl.a: $(LVGL_OBJ)
	@test -n "$(LVGL_OBJ)" || { echo 'LVGL missing: run make deps'; exit 1; }
	@rm -f $@
	@$(AR) rcs $@ $^

$(BUILD)/oui/%.o: src/%.c $(OUI_HDR)
	@mkdir -p $(@D)
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -c $< -o $@

$(BUILD)/liboui.a: $(patsubst src/%.c,$(BUILD)/oui/%.o,$(OUI_SRC))
	@rm -f $@
	$(AR) rcs $@ $^

$(BUILD)/oui-sim: sim/oui_sim.c examples/device_host.c examples/device_host.h $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -D_DARWIN_C_SOURCE sim/oui_sim.c examples/device_host.c \
		$(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

$(BUILD)/test-device: test/c/test_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -Isrc test/c/test_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

$(BUILD)/fuzz-device: test/c/fuzz_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -Isrc test/c/fuzz_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

sim: check-deps $(BUILD)/oui-sim ## Start the interactive simulator at http://localhost:8080
	node bin/openui-lvgl.mjs sim

# The browser demo: the same device code compiled with Emscripten (emcc on the PATH).
EMCC ?= emcc
EMAR ?= emar
WEB_FLAGS := -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createDevice -sENVIRONMENT=web,node \
	-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sSTACK_SIZE=262144 \
	-sEXPORTED_FUNCTIONS=_main,_sim_start,_sim_input,_sim_step,_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8

web: check-deps ## Build the browser demo into build-web/site (needs Emscripten): device as WebAssembly, gateway in the page
	@command -v $(EMCC) >/dev/null || { echo 'emcc not found: install Emscripten (brew install emscripten)'; exit 1; }
	$(MAKE) BUILD=build-web CC=$(EMCC) AR=$(EMAR) OPT=-O2 build-web/liblvgl.a build-web/liboui.a
	$(EMCC) $(OUI_CPPFLAGS) -O2 -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra -Wno-unused-parameter \
		sim/oui_sim.c examples/device_host.c build-web/liboui.a build-web/liblvgl.a $(WEB_FLAGS) -o build-web/oui-sim.mjs
	node tools/build-web.mjs

web-serve: ## Serve the built browser demo at http://localhost:8090, as a static host would
	node tools/serve-static.mjs build-web/site --port 8090

cmake-check: check-deps ## Build a CMake firmware project that uses this repository as a library, and run it
	@command -v cmake >/dev/null || { echo 'cmake not found'; exit 1; }
	cmake -S tools/cmake-consumer -B build/cmake-consumer -DCMAKE_BUILD_TYPE=Release >/dev/null
	cmake --build build/cmake-consumer -j4 >/dev/null
	build/cmake-consumer/firmware | grep -q '^ACK 1$$' && echo 'PASS: CMake consumer built, handshake and batch acknowledged'

check: test conformance asan ## Everything a reviewer should run: tests, conformance, sanitizer build

test: check-deps test-c test-js ## Run every test (C device tests, JS gateway and native integration tests)

test-c: $(BUILD)/test-device
	$(BUILD)/test-device

test-js: $(BUILD)/oui-sim
	node --test --test-reporter=spec test/*.test.mjs

conformance: check-deps $(BUILD)/oui-sim ## Run the OpenUI 1.0 conformance suite (program + native interaction levels)
	node conformance/run.mjs

bench: check-deps $(BUILD)/oui-sim ## Measure streaming: first usable widget, ops, bytes, heap
	node bench/stream-bench.mjs

asan: ## Build with AddressSanitizer + UBSan and run the C tests and the protocol fuzzer
	$(MAKE) BUILD=build-asan OPT=-O1 SAN="-fsanitize=address,undefined -fno-omit-frame-pointer" \
		build-asan/test-device build-asan/fuzz-device build-asan/oui-sim
	build-asan/test-device
	build-asan/fuzz-device 20000

fuzz: $(BUILD)/fuzz-device ## Run the protocol fuzzer (without sanitizers)
	$(BUILD)/fuzz-device 50000

ESP32 := examples/esp32s3-qemu
esp32: ## Build the ESP32-S3 firmware and its QEMU flash image (needs ESP-IDF 5.3+: . $$IDF_PATH/export.sh)
	cd $(ESP32) && idf.py build && idf.py size --format json2 --output-file build/size.json >/dev/null \
		&& idf.py size-components --format json2 --output-file build/size-components.json >/dev/null
	cd $(ESP32)/build && python -m esptool --chip=esp32s3 merge_bin --output=qemu_flash.bin --fill-flash-size=4MB @flash_args

esp32-qemu: ## Stream the studio light to the ESP32-S3 firmware in Espressif's QEMU (a window); report in reports/
	node tools/esp32-qemu.mjs examples/studio-light/program.oui --mode char --cps 110 \
		--keys "42%:right*4,46%:right*4,50%:right*4,54%:right*4" --report reports/esp32s3-qemu.json $(ARGS)

size: ## Cross-compile the renderer for Cortex-M4 and report its code size
	bash tools/size-report.sh

PROOF_OBJ := $(patsubst $(LVGL)/%.c,build/proof/lvgl/%.o,$(LVGL_SRC))
build/proof/lvgl/%.o: $(LVGL)/%.c
	@mkdir -p $(@D)
	@$(CC) -DLV_CONF_SKIP -I$(LVGL) -O1 -w -c $< -o $@
build/proof/panel: proof/panel.c $(PROOF_OBJ)
	$(CC) -DLV_CONF_SKIP -I$(LVGL) -O1 proof/panel.c $(PROOF_OBJ) -lm -o $@
proof: build/proof/panel ## Re-run the original flat-stack proof (40 -> 41 before the late label)
	cd build/proof && node ../../proof/stream.mjs --test | ./panel
	test -s build/proof/before.ppm && test -s build/proof/after.ppm && ! cmp -s build/proof/before.ppm build/proof/after.ppm

clean:
	rm -rf build build-asan
