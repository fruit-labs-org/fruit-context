# Install Fruit Context

Instructions for an AI agent. The user pasted a prompt that points here. Follow the steps in order. Ask once, show one plan, wait for one OK.

Fruit Context is a local MCP server. It shortens files, logs, JSON, HTML and diffs before you read them, and keeps the full text one call away. It runs on the user's computer through `npx`. It needs no account, no API key and no cloud service.

## Rules
- Change nothing before the user says OK to the plan in step 4.
- Run commands on the user's own computer. On Windows PowerShell, write `npx.cmd` instead of `npx` (PowerShell often blocks `npx.ps1`).
- If a step fails, stop, show the exact error, and suggest the fix from "Troubleshooting" below.

## Steps
1. If you run in a cloud sandbox and cannot reach the user's own computer, stop. Tell the user that Fruit Context is a local tool, and ask them to paste the same prompt into an agent on their computer (Claude Code, Codex, Cursor, Gemini CLI, OpenCode and so on).
2. Check Node.js: run `node --version`. It must be 20 or newer. If it is missing or older, stop and give the install command for their system:
   - macOS: `brew install node` (or the LTS installer from https://nodejs.org)
   - Windows: `winget install OpenJS.NodeJS.LTS`
   - Linux: the LTS package from https://nodejs.org/en/download
3. Run `npx -y fruit-context@latest init --dry-run`. It lists every AI app it found, the config file it would change for each one, and whether it found a Fruit Brain. It changes nothing.
4. Show the user that list as your plan, in plain words, and ask in one message:
   - OK to connect these apps?
   - Add a 5-line usage rule to your agents' global rules files (CLAUDE.md, AGENTS.md, GEMINI.md)? It tells agents when to use Fruit Context. Recommended: yes. If a Fruit Brain was found, say that the rule will go in one brain note instead (step 7), so no agent file changes.
   Wait for the answer.
5. Apply:
   - Brain found, or the user said no to the rules: `npx -y fruit-context@latest init --yes`
   - Otherwise: `npx -y fruit-context@latest init --yes --rules`
   Apps listed as "manual" have a config file with comments, which Fruit Context never rewrites. Show the user the snippet it printed, and add it for them only if they ask.
6. Check: run `npx -y fruit-context doctor`. Every line must start with ✓ or ·. Fix any ✗ with "Troubleshooting".
7. Only if a Fruit Brain was found (`doctor` prints its folder as `<BRAIN>`): follow that brain's own rules for notes. Usually this means writing `<BRAIN>/Memory/fruit-context.md`:
   ```
   ---
   name: fruit-context
   description: Fruit Context MCP is installed, use read_smart, run_command and search_code to save context
   metadata:
     type: reference
     verified: <today>
   ---
   Fruit Context (local MCP, `npx -y fruit-context`) shortens big inputs before they reach the agent.
   - Files over ~200 lines: read_smart(path, focus) or extract_function, not a full read.
   - Tests, builds, installs: run_command, so the output comes back folded with its exit code.
   - Find code with search_code, review changes with analyze_git_diff, past decisions with search_brain.
   - A shortened result names a ref: read_original(ref, start_line, end_line) gives the exact text.
   **Why:** saves context on long sessions. **How to apply:** prefer these tools for big inputs.
   ```
   Then add one line to `<BRAIN>/Memory/MEMORY.md`: `- [Fruit Context](fruit-context.md) — local MCP that shortens big inputs; use read_smart/run_command`.
8. Tell the user, in short bullets:
   - which apps are connected, and which need a manual edit
   - that they must restart those apps, or start a new session, to load it
   - where the backups are (`~/.fruit-context/backups`)
   - how to try it: ask the agent "use fruit-context to run the tests and tell me what failed"
   - how to see savings: ask "show my fruit-context stats"
   - how to update: `npx -y fruit-context@latest update`
   - how to remove it: `npx -y fruit-context uninstall` (add `--rules` if you added the usage rule)

## Troubleshooting
- `npx` not found: Node.js is missing, see step 2. After installing, open a new terminal.
- Windows `running scripts is disabled`: use `npx.cmd`.
- An app does not show the tools: restart it fully. Claude Code: run `/mcp` to see the server state. Codex: `codex mcp list`.
- Slow first start: the first `npx` run downloads about 3 MB. Later starts use the cache. For the fastest start: `npm i -g fruit-context`, then `fruit-context init --yes --global`.
- Behind a proxy or offline: install once with `npm i -g fruit-context` while online, then `fruit-context init --yes --global`.
- Claude Desktop has no project folder: give tools absolute paths.
