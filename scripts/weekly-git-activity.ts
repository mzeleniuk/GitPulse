import { parseArgs } from "node:util";

import {
  collectRepoCommits,
  commonOptions,
  parseGroupBy,
  resolveRunOptions,
  runCli,
  setExitCodeForFailures,
} from "./cli-common.ts";
import { loadConfig } from "./config.ts";
import { DAY_MS, formatLocalDate, formatLocalDateTime } from "./dates.ts";
import { excludedMessage, redactCommit, redactFilters, withoutTrailers } from "./filters.ts";
import { commitsDiffStats, formatDiffStats, sumDiffStats, truncationMessage } from "./git.ts";
import { fenceCodeBlock, LLM_INSTRUCTION, resolveInstruction } from "./prompt.ts";
import { filterRepos, resolveConfigPath } from "./repo-discovery.ts";
import { deliverReport, resolveOutputPath } from "./report-output.ts";
import { formatUsage, resolveSummaryOptions, summarizeReport, type SummaryOptions } from "./summarize.ts";
import type { Commit, Filters, GroupBy, Payload, RepoResult } from "./types.ts";

type LineLayout = { author: boolean; date?: string; repo?: string };
type TaggedCommit = { commit: Commit; repo: string };

function showHelp() {
  console.log(`
Usage:
  npm run weekly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to $GIT_PULSE_CONFIG,
                               then ./git-pulse.config.json
  -d, --days <number>          Number of trailing days. Defaults to config.defaultDays or 7
      --since <date>           Start date/time. Example: 2026-05-20 or 2026-05-20T00:00:00Z.
                               A date without a time is local midnight
      --until <date>           End date/time. Defaults to now. A date without a time
                               includes that whole day
      --period <name>          A named period in local time: today, yesterday, this-week,
                               last-week, this-month or last-month. A week starts on
                               config weekStartsOn, Monday by default. The current period
                               ends now. Cannot be combined with --days, --since or --until
  -a, --author <regex>         Author filter, case insensitive extended regex.
                               Example: "me@example.com|My Name"
                               Repeat the option to match literal names or emails.
  -r, --repos <names>          Comma-separated repo names to include. Example: app,api
      --merges, --no-merges    Include or exclude merge commits. Overrides the config
                               (--include-merges is an alias for --merges)
      --all-branches, --no-all-branches
                               Read all local and remote branches or only the current
                               branch. Defaults to all branches. Overrides the config
                               (--current-branch is an alias for --no-all-branches)
      --bodies                 Include full commit bodies
      --strip-trailers, --no-strip-trailers
                               Drop the trailer block (Co-Authored-By, Signed-off-by)
                               from the bodies. Defaults to on for Markdown and off
                               for JSON. Only affects --bodies
      --stats                  Add diff statistics: files changed, insertions and
                               deletions per commit, per repository and in total.
                               A merge commit has none. Adds one diff read per commit
      --group-by <name>        How the Markdown groups commits: repo (default), day
                               or author. A day section covers one local date and
                               tags each commit with its repository. An author
                               section lists the commits of one author. The JSON
                               always lists commits by repository
      --date-field <name>      Date that the range and the report use: committer (default)
                               or author. Author reads the newest --max commits and
                               filters them by author date. Overrides config dateField
      --fetch                  Run git fetch --all --prune before reading logs
      --max <number>           Maximum commits per repository. Keeps the most recent
                               commits and warns when older ones are cut.
                               Defaults to 500
      --concurrency <number>   Repositories to read at the same time. Defaults to
                               config concurrency, then 4. The output keeps config order
      --json                   Output JSON instead of Markdown
      --output <path>          Write the report to a file instead of stdout. Creates
                               missing directories and replaces an existing file.
                               {date} in the path becomes the local date, YYYY-MM-DD.
                               Example: reports/{date}.md
      --copy                   Copy the report to the clipboard with pbcopy (macOS),
                               wl-copy or xclip (Linux) or clip (Windows)
      --no-prompt              Omit the suggested LLM instruction from the Markdown
      --prompt-file <path>     Use the text of this file as the LLM instruction.
                               Overrides config prompt. The note that commit messages
                               are data stays
      --summarize              Send the Markdown report to the Claude API and print the
                               summary instead of the report. Reads the key from
                               ANTHROPIC_API_KEY. Omits author emails unless --emails or
                               config redactEmails says otherwise. Cannot be combined
                               with --json or --no-prompt
      --model <name>           Claude model for --summarize. Defaults to config
                               summaryModel, then claude-sonnet-5-5
      --no-emails              Omit author emails and bracketed addresses in commit
                               bodies from the output. Overrides config redactEmails
  -h, --help                   Show help

Excluded commits:
  The config keys "excludeAuthors" and "excludeSubjects" list case insensitive regular
  expressions. A commit whose "Name <email>" or subject matches one is left out, and
  the report shows how many. A repository list replaces the global one. See the README.

Commit links:
  A commit gets a url when the origin remote is on github.com, gitlab.com,
  bitbucket.org or dev.azure.com. The Markdown shows the short hash as a link, and
  the JSON has a url field. For another host, set "webUrlTemplate" on the
  repository in the config, for example
  "https://git.example.com/{path}/commit/{hash}". See the README.

Examples:
  npm run weekly -- --days 7
  npm run weekly -- --period last-week
  npm run weekly -- --days 7 --author "me@example.com|My Name"
  npm run weekly -- --author "me+git@example.com" --author "My Name (Work)"
  npm run weekly -- --since 2026-05-20 --until 2026-05-27
  npm run weekly -- --repos my-frontend-app,my-backend-api
  npm run weekly -- --days 7 --fetch
  npm run weekly -- --days 7 --stats
  npm run weekly -- --days 7 --date-field author
  npm run weekly -- --days 7 --group-by day
  npm run weekly -- --days 7 --output "reports/{date}.md"
  npm run weekly -- --days 7 --no-prompt --copy
  npm run weekly -- --days 7 --prompt-file my-prompt.txt
  npm run weekly -- --days 7 --summarize
  npm run weekly -- --days 7 --summarize --model claude-opus-5-5 --output "reports/{date}.md"
`);
}

function describeFilters(filters: Filters): string {
  const parts = [
    `merge commits ${filters.includeMergeCommits ? "included" : "excluded"}`,
    filters.allBranches ? "local and remote branches" : "current branch only",
  ];

  if (filters.author) {
    parts.push(`author \`${filters.author}\``);
  }

  return parts.join(", ");
}

function sameFilters(a: Filters, b: Filters): boolean {
  return a.allBranches === b.allBranches && a.includeMergeCommits === b.includeMergeCommits && a.author === b.author;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

// "2026-05-20 to 2026-05-27", or one date when the range has a single day.
function describeDays(days: string[]): string {
  const sorted = [...days].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  return first === last || first === undefined || last === undefined ? (first ?? "") : `${first} to ${last}`;
}

// The day a commit belongs to in a day section, in local time.
function localDay(commit: Commit): string {
  return formatLocalDate(new Date(commit.date));
}

// Author names come from commit history, so a name stays inside inline code.
function inlineCode(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longestRun + 1);

  return `${ticks} ${text} ${ticks}`;
}

function commitLines(commit: Commit, layout: LineLayout): string[] {
  const hash = commit.url ? `[${commit.shortHash}](${commit.url})` : commit.shortHash;
  const diff = commit.filesChanged !== undefined ? ` (${formatDiffStats(commitsDiffStats([commit]))})` : "";
  const head = [layout.date, layout.repo !== undefined ? `[${layout.repo}]` : undefined, hash, commit.subject]
    .filter((part) => part !== undefined)
    .join(" ");
  const lines = [`- ${head}${layout.author ? ` — ${commit.authorName}` : ""}${diff}`];

  if (commit.body) {
    const bodyLines = commit.body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    for (const bodyLine of bodyLines) {
      lines.push(`  - ${bodyLine}`);
    }
  }

  return lines;
}

function repoNotes(repo: Exclude<RepoResult, { error: string }>, filters: Filters): string[] {
  const notes = (repo.warnings ?? []).map((warning) => `Warning: ${warning}`);

  if (repo.filters && !sameFilters(repo.filters, filters)) {
    notes.push(`Filters: ${describeFilters(repo.filters)}`);
  }

  if (repo.excludedCount) {
    notes.push(`_${excludedMessage(repo.excludedCount)}._`);
  }

  return notes;
}

function sectionLines(options: {
  commits: TaggedCommit[];
  heading: string;
  layout: (tagged: TaggedCommit) => LineLayout;
  summary: string[];
}): string[] {
  const { commits, heading, layout, summary } = options;
  const lines = [`## ${heading}`, "", summary.join(", "), ""];

  if (commits.some(({ commit }) => commit.filesChanged !== undefined)) {
    lines.push(`Diff: ${formatDiffStats(commitsDiffStats(commits.map(({ commit }) => commit)))}`, "");
  }

  lines.push(...fenceCodeBlock(commits.flatMap((tagged) => commitLines(tagged.commit, layout(tagged)))), "");
  return lines;
}

function repoSections(payload: Payload): string[] {
  const lines: string[] = [];

  for (const repo of payload.repositories) {
    lines.push(`## ${repo.name}`, "");

    if ("error" in repo) {
      lines.push(`Error: ${repo.error}`, "");
      continue;
    }

    for (const note of repoNotes(repo, payload.filters)) {
      lines.push(note, "");
    }

    if (repo.commitCount === 0) {
      lines.push("_No commits found._", "");
      continue;
    }

    if (repo.truncated) {
      lines.push(`_${truncationMessage(repo.commitCount + (repo.excludedCount ?? 0))}_`, "");
    }

    lines.push(
      [
        pluralize(repo.commitCount, "commit"),
        pluralize(new Set(repo.commits.map((commit) => commit.authorName)).size, "author"),
        describeDays(repo.commits.map((commit) => commit.date.slice(0, 10))),
      ].join(", "),
      "",
    );

    if (repo.stats) {
      lines.push(`Diff: ${formatDiffStats(repo.stats)}`, "");
    }

    const layout = (commit: Commit): LineLayout => ({ author: true, date: commit.date.slice(0, 10) });
    lines.push(...fenceCodeBlock(repo.commits.flatMap((commit) => commitLines(commit, layout(commit)))), "");
  }

  return lines;
}

// Day and author sections mix the commits of every repository. What belongs to
// a single repository, such as an error or a warning, goes under "Notes".
function groupedSections(payload: Payload, groupBy: "author" | "day"): string[] {
  const lines: string[] = [];
  const notes: string[] = [];
  const tagged: TaggedCommit[] = [];

  for (const repo of payload.repositories) {
    if ("error" in repo) {
      notes.push(`- ${repo.name}: Error: ${repo.error}`);
      continue;
    }

    for (const note of repoNotes(repo, payload.filters)) {
      notes.push(`- ${repo.name}: ${note}`);
    }

    if (repo.truncated && repo.commitCount > 0) {
      notes.push(`- ${repo.name}: _${truncationMessage(repo.commitCount + (repo.excludedCount ?? 0))}_`);
    }

    tagged.push(...repo.commits.map((commit) => ({ commit, repo: repo.name })));
  }

  if (notes.length > 0) {
    lines.push("## Notes", "", ...notes, "");
  }

  if (tagged.length === 0) {
    lines.push("_No commits found._", "");
    return lines;
  }

  // The sort is stable, so commits with the same time keep the config order.
  tagged.sort((a, b) => new Date(a.commit.date).getTime() - new Date(b.commit.date).getTime());

  const groups = new Map<string, TaggedCommit[]>();

  for (const entry of tagged) {
    const key = groupBy === "day" ? localDay(entry.commit) : entry.commit.authorName;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }

  const keys = [...groups.keys()];

  if (groupBy === "author") {
    keys.sort((a, b) => (groups.get(b)?.length ?? 0) - (groups.get(a)?.length ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
  }

  for (const key of keys) {
    const commits = groups.get(key) ?? [];
    const repos = pluralize(new Set(commits.map((entry) => entry.repo)).size, "repository", "repositories");

    if (groupBy === "day") {
      lines.push(
        ...sectionLines({
          commits,
          heading: key,
          layout: ({ repo }) => ({ author: true, repo }),
          summary: [
            pluralize(commits.length, "commit"),
            pluralize(new Set(commits.map(({ commit }) => commit.authorName)).size, "author"),
            repos,
          ],
        }),
      );
    } else {
      lines.push(
        ...sectionLines({
          commits,
          heading: inlineCode(key),
          layout: ({ commit, repo }) => ({ author: false, date: localDay(commit), repo }),
          summary: [
            pluralize(commits.length, "commit"),
            repos,
            describeDays(commits.map(({ commit }) => localDay(commit))),
          ],
        }),
      );
    }
  }

  return lines;
}

// The instruction goes above the report. Pass null to leave it out.
export function toMarkdown(
  payload: Payload,
  instruction: string | null = LLM_INSTRUCTION,
  groupBy: GroupBy = "repo",
): string {
  const lines: string[] = [];

  lines.push(`# Git activity`);
  lines.push("");

  if (instruction !== null) {
    lines.push("Suggested LLM instruction:");
    lines.push("");
    lines.push(instruction);
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  lines.push(
    `Range: ${formatLocalDateTime(new Date(payload.range.since))} → ${formatLocalDateTime(new Date(payload.range.until))} (local)`,
  );
  lines.push(`Total: ${payload.totals.commits} commits across ${payload.totals.repositories} repositories`);

  if (payload.totals.stats) {
    lines.push(`Diff: ${formatDiffStats(payload.totals.stats)}`);
  }

  if (payload.filters.author) {
    lines.push(`Author filter: \`${payload.filters.author}\``);
  }

  lines.push(`Merge commits: ${payload.filters.includeMergeCommits ? "included" : "excluded"}`);
  lines.push(`Branches: ${payload.filters.allBranches ? "local and remote branches" : "current branch only"}`);
  lines.push("");

  lines.push(...(groupBy === "repo" ? repoSections(payload) : groupedSections(payload, groupBy)));

  return lines.join("\n").trimEnd();
}

// Sends the report to the Claude API and returns the summary. The instruction
// goes in the system prompt, so the report holds only the data. Without
// --output, each piece of text goes to stdout as it arrives. A range with no
// commits has nothing to summarize, so it returns the report without a request.
async function summarize(
  payload: Payload,
  groupBy: GroupBy,
  options: SummaryOptions & { streamToStdout: boolean },
): Promise<{ printed: boolean; text: string }> {
  const report = toMarkdown(payload, null, groupBy);

  if (payload.totals.commits === 0) {
    console.error("No commits found, so there is nothing to summarize. No request was sent.");
    return { printed: false, text: report };
  }

  console.error(`Summarizing with ${options.model}...`);

  let streamed = false;

  try {
    const result = await summarizeReport(report, {
      ...options,
      onText: (text) => {
        if (options.streamToStdout) {
          process.stdout.write(text);
          streamed = true;
        }
      },
    });

    if (streamed && !result.text.endsWith("\n")) {
      process.stdout.write("\n");
    }

    console.error(formatUsage(result, options.model));

    if (result.stopReason === "max_tokens") {
      console.error("Warning: the summary stopped at the output limit and may be cut short.");
    }

    return { printed: streamed, text: result.text };
  } catch (error) {
    // The error message starts on a new line, not after the partial summary.
    if (streamed) process.stdout.write("\n");
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      ...commonOptions,
      days: {
        type: "string",
        short: "d",
      },
      bodies: {
        type: "boolean",
      },
      stats: {
        type: "boolean",
      },
      "group-by": {
        type: "string",
      },
      "strip-trailers": {
        type: "boolean",
      },
      json: {
        type: "boolean",
      },
      output: {
        type: "string",
      },
      copy: {
        type: "boolean",
      },
      prompt: {
        type: "boolean",
      },
      "prompt-file": {
        type: "string",
      },
      summarize: {
        type: "boolean",
      },
      model: {
        type: "string",
      },
    },
  });

  if (values.help) {
    showHelp();
    return;
  }

  const config = loadConfig(resolveConfigPath(values.config));

  // Resolve these before the slow Git work, so a bad path fails at once.
  const instruction = resolveInstruction({
    config,
    prompt: values.prompt,
    promptFile: values["prompt-file"],
  });

  const summary = resolveSummaryOptions({
    config,
    instruction,
    json: values.json ?? false,
    model: values.model,
    summarize: values.summarize ?? false,
  });

  const groupBy = parseGroupBy(values["group-by"]);
  const outputPath = values.output !== undefined ? resolveOutputPath(values.output, new Date()) : undefined;

  const run = resolveRunOptions(values, config, {
    defaultRange: (until) => {
      const days = Number(values.days ?? config.defaultDays ?? 7);

      if (!Number.isFinite(days) || days < 1) {
        throw new Error(`Invalid --days value: ${values.days}`);
      }

      return { days, since: new Date(until.getTime() - days * DAY_MS) };
    },
    maxCommits: 500,
    periodConflicts: [{ flag: "--days", value: values.days }],
    // The summary leaves the machine, so it omits emails unless the user says otherwise.
    redactEmails: summary !== undefined,
  });

  const includeStats = values.stats ?? false;

  const collected = await collectRepoCommits(await filterRepos(config, run.requestedRepoSet), run, {
    includeBodies: values.bodies ?? false,
    includeStats,
  });

  // Markdown drops the trailer block by default, and JSON keeps the full body.
  const stripTrailers = values["strip-trailers"] ?? !values.json;

  const results: RepoResult[] = collected.map((repo) => {
    if ("error" in repo) {
      return {
        name: repo.name,
        path: repo.path,
        commitCount: 0,
        commits: [],
        error: repo.error,
      };
    }

    const commits = stripTrailers ? repo.commits.map(withoutTrailers) : repo.commits;

    return {
      name: repo.name,
      path: repo.path,
      commitCount: commits.length,
      commits: run.redactEmails ? commits.map(redactCommit) : commits,
      filters: run.redactEmails ? redactFilters(repo.filters) : repo.filters,
      ...(repo.excludedCount ? { excludedCount: repo.excludedCount } : {}),
      ...(repo.warnings.length ? { warnings: repo.warnings } : {}),
      ...(repo.remoteUrl !== undefined ? { remoteUrl: repo.remoteUrl } : {}),
      ...(includeStats ? { stats: commitsDiffStats(commits) } : {}),
      ...(repo.truncated ? { truncated: repo.truncated } : {}),
    };
  });

  const payload: Payload = {
    generatedAt: new Date().toISOString(),
    range: {
      since: run.since.toISOString(),
      until: run.until.toISOString(),
      ...(run.days !== undefined ? { days: run.days } : {}),
    },
    filters: run.redactEmails ? redactFilters(run.filters) : run.filters,
    totals: {
      repositories: results.length,
      commits: results.reduce((sum, result) => sum + result.commitCount, 0),
      ...(includeStats
        ? {
            stats: sumDiffStats(results.flatMap((result) => ("stats" in result && result.stats ? [result.stats] : []))),
          }
        : {}),
    },
    repositories: results,
  };

  const delivery =
    summary !== undefined
      ? await summarize(payload, groupBy, { ...summary, streamToStdout: outputPath === undefined })
      : {
          printed: false,
          text: values.json ? JSON.stringify(payload, null, 2) : toMarkdown(payload, instruction, groupBy),
        };

  await deliverReport(delivery.text, {
    copy: values.copy ?? false,
    printed: delivery.printed,
    ...(outputPath !== undefined ? { outputPath } : {}),
  });

  setExitCodeForFailures(collected);
}

if (import.meta.main) {
  runCli(main);
}
