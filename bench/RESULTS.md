# Benchmark results

Measured with `npm run bench` on 2026-12-21, darwin arm64, Node 24.16.0. Tokens are counted with o200k_base. Each case also checks that the facts an agent needs are still in the shortened result (✓).

Inputs are real files and outputs (logs from real runs, live API responses, public web pages, the largest hand-written source files from a developer's working folder, one per project) except the NestJS log, which is generated to match a real outage pattern.

**Median saving per case: 93%.** Total: 869,602 → 27,407 tokens (−97%) over 19 cases (one 9.4k-line log is a large share of that total).

- logs: 301,071 → 3,172 tokens (−99%)
- json: 131,028 → 2,141 tokens (−98%)
- html: 281,250 → 6,221 tokens (−98%)
- code: 130,645 → 12,573 tokens (−90%)
- diff: 9,686 → 2,469 tokens (−75%)
- search: 15,922 → 831 tokens (−95%)

| Kind | Case | Tokens before | After | Saved | Time | Facts kept |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| logs | NestJS server log, 9.4k lines (DB + Redis outage) | 295,057 | 863 | 100% | 38 ms | ✓ |
| logs | npm install --verbose (real) | 4,271 | 1,490 | 65% | 33 ms | ✓ |
| logs | vitest run with 3 failing tests (real) | 1,743 | 819 | 53% | 1 ms | ✓ |
| json | GitHub API: 50 issues (real) | 90,299 | 1,332 | 99% | 11 ms | ✓ |
| json | package-lock.json, 204 packages (real) | 40,729 | 809 | 98% | 11 ms | ✓ |
| html | web page: fruitlabs.online (real) | 19,519 | 1,337 | 93% | 5 ms | ✓ |
| html | web page: news.ycombinator.com (real) | 10,964 | 1,489 | 86% | 4 ms | ✓ |
| html | web page: github.com.trending (real) | 174,520 | 1,514 | 99% | 20 ms | ✓ |
| html | web page: en.wikipedia.org/wiki/Model.Context.Protocol (real) | 76,247 | 1,881 | 98% | 38 ms | ✓ |
| code | read_smart: TypeScript file, 3,323 lines, focus on one function | 35,358 | 1,939 | 95% | 36 ms | ✓ |
| code | read_smart: TypeScript file, 1,397 lines, focus on one function | 12,975 | 1,867 | 86% | 15 ms | ✓ |
| code | read_smart: TypeScript file, 1,376 lines, focus on one function | 12,511 | 1,866 | 85% | 28 ms | ✓ |
| code | read_smart: TSX file, 1,376 lines, focus on one function | 12,550 | 1,816 | 86% | 75 ms | ✓ |
| code | read_smart: TypeScript file, 1,354 lines, focus on one function | 11,894 | 531 | 96% | 21 ms | ✓ |
| code | read_smart: TSX file, 1,196 lines, focus on one function | 9,255 | 1,861 | 80% | 24 ms | ✓ |
| code | read_smart: Python file, 1,076 lines, focus on one function | 18,551 | 883 | 95% | 34 ms | ✓ |
| code | read_smart: TypeScript file, 899 lines, focus on one function | 17,551 | 1,810 | 90% | 20 ms | ✓ |
| diff | git diff HEAD~5 in Fruit Draw (real) | 9,686 | 2,469 | 75% | 82 ms | ✓ |
| search | search "board export" vs grep -rn (Fruit Draw) | 15,922 | 831 | 95% | 8 ms | ✓ |

Notes
- "Time" is one warm call inside the server process. A cold CLI start adds about 0.2 s, and the tokenizer loads once (about 0.4 s) per server.
- read_smart returns small files whole, so savings are only possible on big files. Agents should still read code they will edit in full.
- These numbers measure input size, not task success. Run your own tasks with and without Fruit Context before quoting them.
