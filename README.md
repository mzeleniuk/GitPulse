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

Useful options: `--author`, `--repos`, `--since`, `--until`, `--json`, `--fetch`, `--max`, `--bodies`, `--merges`, `--no-merges`, `--all-branches`, and `--no-all-branches`. `--include-merges` is an alias for `--merges`, and `--current-branch` is an alias for `--no-all-branches`.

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
