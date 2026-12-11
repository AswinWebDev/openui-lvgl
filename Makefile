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

.PHONY: all deps check-deps sim test test-c test-js conformance bench asan fuzz size proof check clean help

all: $(BUILD)/oui-sim $(BUILD)/test-device ## Build the simulator and the C tests

help:
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/' | column -t -s $$'\t'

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
	@ar rcs $@ $^

$(BUILD)/oui/%.o: src/%.c $(OUI_HDR)
	@mkdir -p $(@D)
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -c $< -o $@

$(BUILD)/liboui.a: $(patsubst src/%.c,$(BUILD)/oui/%.o,$(OUI_SRC))
	@rm -f $@
	ar rcs $@ $^

$(BUILD)/oui-sim: sim/oui_sim.c examples/device_host.c examples/device_host.h $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -D_DARWIN_C_SOURCE sim/oui_sim.c examples/device_host.c \
		$(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

$(BUILD)/test-device: test/c/test_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -Isrc test/c/test_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

$(BUILD)/fuzz-device: test/c/fuzz_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a
	$(CC) $(OUI_CPPFLAGS) $(OUI_CFLAGS) -Isrc test/c/fuzz_device.c $(BUILD)/liboui.a $(BUILD)/liblvgl.a $(LDLIBS) -o $@

sim: check-deps $(BUILD)/oui-sim ## Start the interactive simulator at http://localhost:8080
	node bin/openui-lvgl.mjs sim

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
