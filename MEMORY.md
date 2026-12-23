# Project memory
_Last updated: 2026-12-23 by Claude_

## Current goal
Fruit Context v0.1.0: local MCP server + CLI on npm (`fruit-context`), static site at context.fruitlabs.online, then a launch video. Plan: ~/.claude/plans/b41a3d00-1e3e-4584-8cdd-7eb545f3013b-drafts/plan-for-review.md

## In progress
- Waiting for the user's review of the numbers and positioning (plan gate 3) before the website and video.

## Next steps
1. User reviews bench/RESULTS.md and the agent A/B finding (below), and picks positioning.
2. Website in `site/` (Fruit Brain site parts), local demo, user OK.
3. User runs `npm login`; then `npm publish`, GitHub repo fruit-labs-org/fruit-context, site deploy (wrangler whoami = Fruit Labs account).
4. Video (Remotion), after site approval.
5. Before publishing: re-run the Windows and Linux tarball checks; changes since the last run were small.

## Decisions
- 2026-12-21: TypeScript + esbuild single bundle; tree-sitter WASM (12 grammars) for no native builds on any OS; no SQLite (in-memory BM25 and a JS file scan were fast enough); originals kept 7 days in ~/.fruit-context/originals.
- 2026-12-21: Client configs launch `npx -y fruit-context` (Windows: `cmd /c npx -y fruit-context`). npx reuses its cache, so `fruit-context update` deletes cached copies.
- 2026-12-21: Configs with comments are never rewritten (manual snippet instead); backups always.
- 2026-12-21: Fruit Brain: auto-detected (env, config, ~/fruit-brain, or the folder agent rule files link to); adds `search_brain`. install.md writes a brain note instead of rules blocks when a brain exists.
- 2026-12-21: Public bench results use anonymous file labels (no private project names); fixtures scrubbed of home paths.

## Log
- 2026-12-23: npm 0.1.1 published (log error detection); clean registry install checked on macOS. Site redeployed so the changelog shows it (Worker version bad3ccf9).
- 2026-12-23: Website fix pass (demo, phone layout, corrected claims). src/core/logs.ts fixes need npm 0.1.1; the site demo already uses them. Added `/changelog/` and `/changelog.json`, both built from CHANGELOG.md. Commit cf2a6e0, pushed and deployed (Worker version ce8e1941), checked live.
- 2026-12-21: Engine, server (13-14 tools), CLI, init/doctor/update/uninstall for 12 clients written. 62 tests pass. Tarball 3.3 MB.
- 2026-12-21: Tested from the packed tarball: macOS; Windows 11 (doctor, raw client-style launch via cmd /c npx, init/uninstall in a fake profile); Linux node:20 and node:24-slim (no git) containers.
- 2026-12-21: Bench (bench/RESULTS.md): 19 real cases, median −93%, all facts kept.
- 2026-12-21: A/B in Claude Code headless (sonnet): same answers, similar tokens. Unprompted, Claude Code does not call fruit-context; it trims output itself (`| tail -80`, `grep -v INFO`), so the Bash fold hook rarely fires. Measured agent-level savings in Claude Code: none proven.
- 2026-12-21: When asked to use it, Claude Code, Codex 0.179, OpenCode and Cursor agent all call it and answer correctly (log task: 295k → ~0.6-0.9k tokens).
- 2026-12-21: Added: Claude Code PostToolUse hook (`init --hooks`, opt-in) that folds only repetitive Bash output and never exact-content commands; `_meta anthropic/alwaysLoad` on 6 core tools; `update` and `original` commands; tool definitions trimmed 2.1k → 1.6k tokens. 64 tests pass.

- 2026-12-21: site built in `site/` (build.mjs reads bench/RESULTS.md; live demo bundles the real logs/json/html engine with an estimated tokenizer). Preview: `node site/build.mjs && node site/serve.mjs` → http://127.0.0.1:4340. Waiting for the user's OK before any deploy or publish. Also fixed: log LAST LINES no longer reaches back to the start when the log ends in repeats (65 tests pass).
- 2026-12-21: Public repo fruit-labs-org/fruit-context pushed; site live at context.fruitlabs.online (version 367be650); fruitlabs.online lists Fruit Context (version 401cabe4). Budget picker is a Fruit Design select. Fixes: trailing newline no longer counted as a log line, plural wording. npm publish of 0.1.0 waits on the user's one-time password (run npm publish --access public here).
- 2026-12-21: npm fruit-context@0.1.0 is live (new package went through npm's staged review, about 15 min). Clean install checked on macOS (doctor, init --dry-run) and Windows (npx.cmd --version). Site tab fix deployed (cfafbc9d). Trailer storyboard v1 in ~/Movies/Motion/fruit-context-trailer.
