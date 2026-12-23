# Changelog

## 0.1.1 (2026-12-23)
- Passing tests whose name contains a word like "fail" or "error" are no longer listed as errors in a folded test run.
- A line like "3 failed" is now listed as an error even when the same line with "0 failed" came earlier, and "Failures: 2, Errors: 0" counts as an error.
- `compress_logs` with `format: "json"` now says how many errors and warnings there are, also when the list is cut to fit.

## Website 2026-12-23
- The page fits phones again: the "What your agent reads" card no longer runs off the edge of the screen.
- The live demo handles pasted text better: logs that start with `[` and pieces of HTML are recognised, broken JSON gets a clear message instead of a false saving, and very long text is cut to the first million characters or 20,000 lines, so the page stays usable.
- The live demo keeps what you pasted when you switch tabs, never shows the wrong sample after a slow load, and says so when a sample or the demo itself cannot be loaded.
- The sample tabs work with the arrow keys, and the savings are never rounded up to 100%.
- Corrected facts: there are 14 tools (`estimate_tokens` was missing), one of the 19 measured inputs is a generated log, very large logs can have more errors than fit the budget, and `uninstall` needs `--rules --hooks` to remove the optional rule and hook.
- Added a help answer for the link that `fruit-context doctor` prints, a changelog page, a preview image for shared links and a proper "page not found" page.
- Easier to read: stronger colours on the log card and the token count, and the chart key no longer breaks apart on phones.

## 0.1.0 (2026-12-21)
- First version: 14 MCP tools, CLI, `init`/`doctor`/`update`/`uninstall` for 12 AI apps, Fruit Brain search.
