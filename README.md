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
  "allBranches": false
}
```

## Run

```bash
npm run weekly -- --days 7
```

Useful options: `--author`, `--repos`, `--since`, `--until`, `--json`, `--fetch`, and `--bodies`.

## Author filter

`--author` is a case insensitive POSIX extended regular expression, so `--author "me@example.com|My Name"` matches either author. Repeat the option to match literal names or emails without escaping: `--author "me+git@example.com" --author "My Name (Work)"`.

Entries in the `defaultAuthor` array are always literal. A `defaultAuthor` string and a repository `author` string are regular expressions.
