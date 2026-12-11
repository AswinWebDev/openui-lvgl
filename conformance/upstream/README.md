# Pinned OpenUI specification and fixtures

Copied unchanged from [thesysdev/openui](https://github.com/thesysdev/openui) under its MIT licence (LICENSE in this folder).

| Item | Value |
| --- | --- |
| Repository | https://github.com/thesysdev/openui |
| Commit | `1d57534909714a1006ad5614444a6bfb3532dc1d` (2026-12-10) |
| Files | `spec/language.md` (heading "1.1"), `spec/fixtures/1.0/` |
| Package at that commit | `@openuidev/lang-core` 1.3.0, the version `package-lock.json` pins |

`conformance/run.mjs` reads `fixtures-1.0/`. To test against a newer fixture set, set `OPENUI_FIXTURES=/path/to/spec/fixtures/1.0`.
