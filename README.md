# GitPulse

GitPulse is a small TypeScript CLI that summarizes recent Git activity across multiple local repositories. It reads a JSON config, collects commits with `git log`, and prints either Markdown or JSON output.

## Setup

Create `weekly-git-agent-setup.json` in the project root. You can copy the example file and list the repositories you want to scan.

```json
{
  "repositories": [
    "~/code/my-frontend-app",
    {
      "name": "shared-components",
      "path": "~/work/shared-components"
    }
  ],
  "defaultDays": 7,
  "includeMergeCommits": false,
  "allBranches": true
}
```

## Run

```bash
npm run weekly -- --days 7
```

Useful options: `--author`, `--repos`, `--since`, `--until`, `--json`, `--fetch`, `--max`, `--bodies`, `--no-emails`, `--merges`, `--no-merges`, `--all-branches`, and `--no-all-branches`. `--include-merges` is an alias for `--merges`, and `--current-branch` is an alias for `--no-all-branches`.

## Omit author emails

The JSON output contains each author's email, and the monthly report prints `Name <email>` for each author. Pass `--no-emails` or set `"redactEmails": true` in the config to omit them before you share a report or send it to an LLM. The CLI flag wins over the config, so `--emails` turns a config setting off.

With redaction on:

- The JSON commits have no `authorEmail`.
- The monthly `By author` list prints names only. Authors are still grouped by name and email, so two people with the same name appear on separate lines.
- Bracketed addresses in commit bodies, such as `Signed-off-by` and `Co-Authored-By` trailers, are removed.
- The author filter is not echoed in the JSON `filters` or the Markdown header.

The author filter still matches on emails. Subjects and unbracketed text in bodies are not scanned for addresses.

## Exit codes

| Code | Meaning                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------- |
| 0    | The command finished and every repository was processed.                                             |
| 1    | A fatal error stopped the command, for example a missing or invalid config.                          |
| 2    | The command printed the full report, but at least one repository failed, for example a missing path. |

## Option precedence

Each filter resolves in this order, and the first value that is set wins. A value of `false` counts as set.

| Priority | Source                         | `allBranches`                                             | `includeMergeCommits`                         | Author           |
| -------- | ------------------------------ | --------------------------------------------------------- | --------------------------------------------- | ---------------- |
| 1        | CLI flag                       | `--all-branches`, `--no-all-branches`, `--current-branch` | `--merges`, `--no-merges`, `--include-merges` | `--author`       |
| 2        | Repository entry in the config | `allBranches`                                             | `includeMergeCommits`                         | `author`         |
| 3        | Global config                  | `allBranches`                                             | `includeMergeCommits`                         | `defaultAuthor`  |
| 4        | Built-in default               | `true`                                                    | `false`                                       | No author filter |

The JSON output lists the filters of each repository under `repositories[].filters`. The Markdown output prints a `Filters:` line for a repository only when its filters differ from the global ones.

## Author filter

`--author` is a case insensitive POSIX extended regular expression, so `--author "me@example.com|My Name"` matches either author. Repeat the option to match literal names or emails without escaping: `--author "me+git@example.com" --author "My Name (Work)"`.

Entries in the `defaultAuthor` array are always literal. A `defaultAuthor` string and a repository `author` string are regular expressions. A repository `author` accepts a string or an array, like `defaultAuthor`.

## Tests

```bash
npm test
```

The suite uses the built-in `node:test` runner and needs no dependency beyond `npm ci`. Run one file with `node --import tsx --test test/cli.test.ts`.

Tests that need Git create a temporary repository with fixed authors and dates, and delete it when the run ends. They ignore your Git config and never read `weekly-git-agent-setup.json`. The CLI tests start both scripts with an explicit `--config` pointing at a temporary file.

Run the typecheck with `npx tsc --noEmit -p .`.
