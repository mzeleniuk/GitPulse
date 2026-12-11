# GitPulse

GitPulse is a small TypeScript CLI that summarizes recent Git activity across multiple local repositories. It reads a JSON config, collects commits with `git log`, and prints either Markdown or JSON output.

## Setup

Copy `git-pulse.config.example.json` to `git-pulse.config.json` in the project root and list the repositories you want to scan. Git ignores `git-pulse.config.json`, so your repository list stays private.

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

## Config file location

Both scripts look for the config in this order and use the first match:

1. The `--config <path>` option.
2. The `GIT_PULSE_CONFIG` environment variable.
3. The `WEEKLY_GIT_CONFIG` environment variable. It is deprecated.
4. `./git-pulse.config.json` in the working directory.

`WEEKLY_GIT_CONFIG` still works. When a script uses it, the script prints a one-line notice to stderr. To migrate, rename `WEEKLY_GIT_CONFIG` to `GIT_PULSE_CONFIG`.

## Config validation

Both scripts check the config before they run. If anything is wrong, the command exits with code 1 and one error that names the config file and lists every problem with its JSON path:

```
Invalid config file /home/me/git-pulse/git-pulse.config.json
  - defaultDays must be a number of 1 or more, got "seven"
  - repositories[2].path must be a non-empty string
```

The check covers these rules:

- The file must contain valid JSON. A syntax error names the file.
- The root must be an object with a `repositories` array.
- Each repository is a non-empty path string, or an object with a non-empty `path` and an optional non-empty `name`.
- `allBranches`, `includeMergeCommits` and `redactEmails` must be `true` or `false`, globally and per repository.
- `defaultAuthor` and a repository `author` must be a string or an array of strings.
- `defaultDays` must be a number that is 1 or more. A string such as `"7"` is an error.
- Two repositories cannot have the same name, because `--repos` selects by name. The name is `name` or the last segment of `path`. Set `name` on one of them to tell them apart.

An unknown key, such as `allBranch` instead of `allBranches`, does not stop the run. The command ignores the key and prints a warning to stderr that names the file and the key.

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

Tests that need Git create a temporary repository with fixed authors and dates, and delete it when the run ends. They ignore your Git config and never read your `git-pulse.config.json`. The CLI tests start both scripts with an explicit `--config` pointing at a temporary file.

## Code style

```bash
npm run typecheck
npm run lint
npm run format:check
```

`npm run format` rewrites the files with Prettier. Prettier wraps lines at 120 characters and otherwise uses its defaults. `.editorconfig` sets the same indentation and line length for editors. `npm run lint` runs ESLint with the `typescript-eslint` recommended type-checked rules.
