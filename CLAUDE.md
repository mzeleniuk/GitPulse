# GitPulse

GitPulse is a TypeScript CLI. It reads a JSON config that lists local Git repositories or directories to scan for them, runs `git log` in each one, and prints a report. The weekly report lists commits as Markdown or JSON, and `--summarize` sends the Markdown to the Claude API for a summary. The monthly report counts commits whose message has a `Co-Authored-By` line that matches an AI tool detector, as text or JSON, per repository and in total. Claude is built in and the config adds other tools.

## File map

| File                             | Contents                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `scripts/weekly-git-activity.ts` | `npm run weekly`. Commits per repository as Markdown or JSON, plus an LLM prompt.            |
| `scripts/claude-monthly.ts`      | `npm run claude-monthly`. AI attribution counts as text or JSON, with totals.                |
| `scripts/cli-common.ts`          | Shared options, option parsing and resolution, and the per-repository loop.                  |
| `scripts/git.ts`                 | The `git()` wrapper, `readCommits()`, `parseGitLog()`, diff statistics, the truncation note. |
| `scripts/filters.ts`             | Author filters, exclusions, email redaction and trailer removal.                             |
| `scripts/dates.ts`               | Date, month and period parsing, local date formats, the `--date-field` value.                |
| `scripts/repo-discovery.ts`      | Config path lookup, repository normalization and `scan` entries.                             |
| `scripts/prompt.ts`              | The LLM instruction, `--prompt-file` and the code fence for commit text.                     |
| `scripts/summarize.ts`           | `--summarize`. Model and key resolution and the streamed Claude API request.                 |
| `scripts/utils.ts`               | `errorMessage()` and `expandPath()`.                                                         |
| `scripts/report-output.ts`       | `--output` path and file, `--copy` clipboard tools. Weekly report only.                      |
| `scripts/config.ts`              | Config loading and validation.                                                               |
| `scripts/init.ts`                | `npm run init`. Prompts for scan directories and writes the config.                          |
| `scripts/claude-attribution.ts`  | `parseAttribution()`, the detectors and the two `aggregate...AttributionStats()` functions.  |
| `scripts/remote-url.ts`          | Credential removal from remote URLs and commit links.                                        |
| `scripts/types.ts`               | Shared types. Keys are sorted alphabetically.                                                |
| `scripts/install-hooks.ts`       | `npm run hooks:install`. Sets `core.hooksPath` to `.githooks`. `npm ci` runs it.             |
| `.githooks/`                     | Native Git hooks. `pre-commit` checks staged files. `pre-push` runs the four CI checks.      |
| `test/`                          | `node:test` suites. `test/helpers/` builds temporary Git repositories and a fake Claude API. |

## Commands

```bash
npm ci
npm run typecheck
npm run lint
npm run format:check   # npm run format fixes it
npm test               # one file: node --test test/cli.test.ts
npm run weekly -- --help
npm run claude-monthly -- --help
npm run init -- --help
```

Run all four checks before you finish. CI runs the same four. The `pre-push` hook runs them too, and `pre-commit` runs Prettier, ESLint and `tsc` on the staged files. Do not skip a hook with `--no-verify` unless the user asks.

## Conventions

- Node comes from `.nvmrc`. Node runs the `.ts` files directly, so there is no build step and no TypeScript runner.
- Relative imports end in `.ts`. Use `import type` for type-only imports. The code is ESM.
- `tsconfig.json` is strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Add an optional field with `...(x !== undefined ? { x } : {})`.
- Prettier wraps at 120 columns. ESLint uses the type-checked `typescript-eslint` rules. Type `catch` variables as `unknown`. Do not use `any` or `!` assertions.
- Call Git through `execFile` with an argument array, never through a shell.
- Parse CLI options with `node:util` `parseArgs`.
- Dependencies are pinned to exact versions. The only runtime dependency is `@anthropic-ai/sdk`. Commit `package-lock.json`.
- The Claude API key comes from `ANTHROPIC_API_KEY` only, never from the config. Tests use `test/helpers/fake-claude.ts` and never call the real API.
- Each option resolves in this order: CLI flag, repository config, global config, built-in default. Use `??`, so `false` counts as a value.

## Private config

`git-pulse.config.json` holds the user's private repository list. Git ignores it. Never commit it, never print its contents, and never read it in tests. Use `git-pulse.config.example.json` for examples. Tests pass an explicit `--config` that points at a temporary file.

## New options and keys

Every new CLI option or config key needs all of these:

1. Help text in both scripts that accept it.
2. A README entry in the config tables or the options tables.
3. Tests in `test/`.
4. A check in `scripts/config.ts` for a config key.

Update this file when a change moves, adds or renames a file in the map above.
