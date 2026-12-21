# Fruit Context: permanent facts

- Product: local MCP server + CLI that shortens big inputs (files, logs, JSON, HTML, diffs) before agents read them. npm package `fruit-context`, MIT, by Fruit Labs.
- Distribution: npm only (users run `npx -y fruit-context`). The website (context.fruitlabs.online, Cloudflare Worker, Fruit Labs account) is static and never runs the MCP server.
- Stack: TypeScript bundled by esbuild into one `dist/cli.js`; tree-sitter WASM grammars in `dist/wasm` (12 languages, no native builds); js-tiktoken o200k for counts; MCP TypeScript SDK; zod 4.
- Layout: `src/core` (engine, no MCP), `src/server/tools.ts` (MCP tools), `src/cli` (CLI, `init` client wiring), `test` (vitest; e2e needs `npm run build` first), `bench` (savings benchmark), `site` (website).
- Rules: never write to a client config that has comments (print a snippet instead); always back up to `~/.fruit-context/backups` before changing a file; the MCP server writes nothing but its own data folder.
- Stdout is the MCP channel: never print to stdout in server mode.
- Copy is plain English for non-technical readers. Token numbers on the site come only from `bench/RESULTS.md`.
- Commits use the ms-vishwanath identity with no Claude attribution (Fruit Labs rule). Don't push, publish or deploy without the user's OK.
- Test matrix: macOS (this Mac), Windows (a test PC over SSH, use `npx.cmd`), Linux (Docker, not on this Mac).
