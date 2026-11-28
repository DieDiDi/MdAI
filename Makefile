CLT_COMPATIBLE_SDK := /Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk
SDK_PATH ?= $(if $(wildcard $(CLT_COMPATIBLE_SDK)),$(CLT_COMPATIBLE_SDK),$(shell xcrun --sdk macosx --show-sdk-path))
SWIFT_FLAGS ?= --build-system native
SWIFT_TEST_FLAGS ?=
export SDKROOT := $(SDK_PATH)
export CLANG_MODULE_CACHE_PATH := $(CURDIR)/.build/clang-module-cache

.PHONY: build test run package package-mac notes-runtime notes-plugins clean

build:
	swift build $(SWIFT_FLAGS) --product MdAI

test:
	swift test $(SWIFT_TEST_FLAGS)
	npm test
	node --test Sources/NotesContentFeature/CodexPlugin/test/*.test.mjs
	cd Plugins/NotesAgent && npm test

notes-runtime:
	node scripts/build_notes_window.mjs

notes-plugins:
	npm --prefix Plugins/NotesAgent run build

package: notes-runtime notes-plugins
	swift build $(SWIFT_FLAGS) -c release --product MdAI
	./scripts/package_app.sh "$$(swift build $(SWIFT_FLAGS) -c release --show-bin-path)"

package-mac: package
	ditto -c -k --norsrc --keepParent build/MdAI.app "build/MdAI-macOS-$$(uname -m).zip"

run: package
	open build/MdAI.app

clean:
	swift package clean
