# Fruit Context

**Give AI exactly what it needs. Nothing more.**

Fruit Context is a local MCP server for AI coding agents. It shortens big inputs before your agent reads them: whole files, test output, logs, JSON, web pages and git diffs. The full text stays one call away.

- Local and open source (MIT). No account, no API key, no cloud. Nothing leaves your computer.
- Works with Claude Code, Codex, Cursor, Gemini CLI, Antigravity, Windsurf, VS Code, Cline, Claude Desktop, OpenCode, Zed and LM Studio.
- macOS, Windows and Linux. Node.js 20 or newer.

## Install

Paste this into your AI agent:

```
Install Fruit Context on this computer.
Read https://context.fruitlabs.online/install.md and follow it exactly.
```

Your agent shows you which apps it will connect and waits for your OK.

Or do it yourself:

```
npx -y fruit-context@latest init     # finds your AI apps, shows the plan, asks first
npx -y fruit-context doctor          # checks everything
```

Restart your AI apps afterwards.

## What it does

| Tool | What your agent gets |
| --- | --- |
| `read_smart` | Small files whole. Big files as an outline plus the functions or sections that match `focus`. |
| `extract_function` | One function, method or class by name, with its doc comment. |
| `extract_dependencies` | What a file imports (resolved to paths and versions), what it exports, who imports it. |
| `search_code` | Ranked matches across the project, each with the function it sits in. |
| `run_command` | Runs tests, builds or installs and folds the output: repeats counted, errors and last lines kept, exit code kept. |
| `compress_logs` | The same folding for logs you already have. |
| `compress_json` | Schema, tables for lists of records with column stats, sampled arrays, zoom by path. |
| `compress_html` | A page as a readable outline: headings, text, links, buttons, inputs. Scripts, styles and menus removed. From text, a file or a URL. |
| `analyze_git_diff` | Changed hunks labelled with the function they touch; lockfiles as one line. |
| `search_docs` | The best-matching sections of your Markdown docs (and dependency READMEs). |
| `search_brain` | The best-matching notes in your [Fruit Brain](https://brain.fruitlabs.online), when you have one. |
| `read_original` | The exact original text behind any shortened result, by line range. |
| `estimate_tokens`, `get_context_stats` | Token counts and savings. |

A shortened file, log, JSON or page names a ref, like `read_original("fc_3f9a1c2b7d4e")`. Originals are kept for 7 days in `~/.fruit-context/originals`. When the same result would be sent twice in one session, the agent gets a one-line "unchanged" instead.

## Measured savings

From `npm run bench` on real files: see [bench/RESULTS.md](bench/RESULTS.md). Results depend on your task. Errors come first, and when a log has more distinct errors than fit the budget, the answer says how many there are. The original stays available.

## Use it without MCP

Every tool is also a command, so any agent with a terminal can use it:

```
fruit-context run -- npm test          # run and fold the output, keep the exit code
docker logs api | fruit-context logs
fruit-context json response.json --path data.items
fruit-context html https://example.com --selector main
fruit-context read src/server.ts --focus "session refresh"
fruit-context search "refresh token"
fruit-context diff main
fruit-context original fc_3f9a1c2b7d4e --lines 120-180
```

## An honest limit

An MCP server cannot intercept the agent's own file reads or shell commands. The agent has to choose Fruit Context's tools. The server tells agents when to use them, and `init --rules` adds a five-line rule to your agents' global rules files.

Strong agents already trim output themselves (for example `npm test | tail -80`). Fruit Context helps most when the useful part is in the middle of a big input, or the input is JSON, HTML or a large file, where `tail` and `grep` do not work well.

For Claude Code there is also an optional hook, `init --hooks`. It folds big, repetitive Bash output (test runs, builds, server logs) before the model sees it. It never touches commands whose exact output matters (`cat`, `git diff`, `grep` and so on), and `FC_RAW=1 <command>` skips it.

## Update and remove

```
npx -y fruit-context@latest update     # your AI apps start the newest version next time
npx -y fruit-context uninstall         # removes it from every app (backups in ~/.fruit-context/backups)
                                       # add --rules --hooks if you installed those
```

## Settings

- `FRUIT_CONTEXT_ROOT`: project folder, if your client starts servers elsewhere.
- `FRUIT_BRAIN_DIR`, or `fruit-context brain-dir <path|off>`: where your Fruit Brain is.
- `FRUIT_CONTEXT_HOME`: data folder (default `~/.fruit-context`).
- `FRUIT_CONTEXT_NO_UPDATE_CHECK=1`: skip the daily version check (it only reads the npm registry).

## Develop

```
npm install
npm run build && npm test
npm run bench
```

Made by [Fruit Labs](https://fruitlabs.online): the tools AI needs to talk with humans.
