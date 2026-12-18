import type { CliFilters, Commit, Config, Filters, Repo } from "./types.ts";

// An angle-bracketed address, such as in "Signed-off-by: Name <a@b.c>".
const BRACKETED_EMAIL = /[ \t]*<[^<>\s]*@[^<>\s]*>/g;

const CONTINUATION_LINE = /^[ \t]+\S/;

// A trailer line is "Key: value" with a key of letters, digits and hyphens. A
// line that starts with whitespace continues the line above.
const TRAILER_LINE = /^[A-Za-z][A-Za-z0-9-]*[ \t]*:[ \t]*\S/;

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
}

export function normalizeAuthorFilter(value: Config["defaultAuthor"] | undefined): string | undefined {
  if (typeof value === "string") {
    return value.trim() || undefined;
  }

  if (!Array.isArray(value)) {
    return undefined;
  }

  const authors = value
    .map((author) => (typeof author === "string" ? author.trim() : ""))
    .filter(Boolean)
    .map(escapeRegex);

  return authors.length ? authors.join("|") : undefined;
}

// One --author value is an extended regex. Repeated values are literal.
export function resolveCliAuthor(values: string[] | undefined): string | undefined {
  if (!values?.length) return undefined;
  return normalizeAuthorFilter(values.length === 1 ? values[0] : values);
}

// Reads one boolean setting that has a negatable flag and an alias, such as
// --merges, --no-merges and --include-merges. Returns undefined when unset.
export function resolveCliToggle(
  name: string,
  values: { flag: string; value: boolean | undefined }[],
): boolean | undefined {
  const given = values.filter(({ value }) => value !== undefined);
  const first = given[0];

  if (!first) return undefined;

  const conflict = given.find(({ value }) => value !== first.value);

  if (conflict) {
    throw new Error(`Conflicting options for ${name}: ${first.flag} and ${conflict.flag}`);
  }

  return first.value;
}

// Precedence for every option: CLI flag, repository config, global config,
// built-in default. Pass no repo to get the global filters.
export function resolveFilters(options: { cli: CliFilters; config: Config; repo?: Repo }): Filters {
  const { cli, config, repo } = options;
  const author = cli.author ?? normalizeAuthorFilter(repo?.author) ?? normalizeAuthorFilter(config.defaultAuthor);

  return {
    allBranches: cli.allBranches ?? repo?.allBranches ?? config.allBranches ?? true,
    includeMergeCommits: cli.includeMergeCommits ?? repo?.includeMergeCommits ?? config.includeMergeCommits ?? false,
    ...(author !== undefined ? { author } : {}),
  };
}

// Precedence: CLI flag, config, then the default of the script. --no-emails sets the CLI value to true and --emails sets it to false, so false must count as set.
export function resolveRedactEmails(cli: boolean | undefined, config: Config, defaultValue = false): boolean {
  return cli ?? config.redactEmails ?? defaultValue;
}

// Removes the author email and any bracketed address in the body, such as a
// Signed-off-by or Co-Authored-By trailer. Run it after anything that needs
// the email or the trailers, such as author grouping.
export function redactCommit(commit: Commit): Commit {
  const { authorEmail: _authorEmail, ...rest } = commit;

  return {
    ...rest,
    ...(commit.body !== undefined ? { body: commit.body.replace(BRACKETED_EMAIL, "") } : {}),
  };
}

// The author filter can contain an email, so a redacted report omits it.
export function redactFilters(filters: Filters): Filters {
  const { author: _author, ...rest } = filters;
  return rest;
}

// Compiles an exclude pattern. The match is case insensitive and finds the
// pattern anywhere in the text, like the author filter. Throws on an invalid
// pattern.
export function compileExcludePattern(pattern: string): RegExp {
  return new RegExp(pattern, "i");
}

// Precedence: repository config, then global config. A repository list replaces
// the global one, so an empty list turns the global exclusions off.
export function resolveExclusions(options: { config: Config; repo?: Repo }): {
  authors: string[];
  subjects: string[];
} {
  const { config, repo } = options;

  return {
    authors: repo?.excludeAuthors ?? config.excludeAuthors ?? [],
    subjects: repo?.excludeSubjects ?? config.excludeSubjects ?? [],
  };
}

// Drops the commits whose author or subject matches an exclude pattern. An
// author is matched as "Name <email>", so a pattern can match either part. The
// filter runs in TypeScript, not in Git, so it does not depend on the regex
// flavour of git log. It runs on the commits that Git returned, so --max counts
// the excluded commits too.
export function excludeCommits(
  commits: Commit[],
  exclusions: { authors: string[]; subjects: string[] },
): { commits: Commit[]; excludedCount: number } {
  if (!exclusions.authors.length && !exclusions.subjects.length) {
    return { commits, excludedCount: 0 };
  }

  const authors = exclusions.authors.map(compileExcludePattern);
  const subjects = exclusions.subjects.map(compileExcludePattern);

  const kept = commits.filter((commit) => {
    const author = `${commit.authorName} <${commit.authorEmail ?? ""}>`;
    return (
      !authors.some((pattern) => pattern.test(author)) && !subjects.some((pattern) => pattern.test(commit.subject))
    );
  });

  return { commits: kept, excludedCount: commits.length - kept.length };
}

export function excludedMessage(count: number): string {
  return `${count} ${count === 1 ? "commit" : "commits"} excluded`;
}

// Removes the trailer block, such as Co-Authored-By and Signed-off-by lines.
// Like Git, it reads the last paragraph of the body as the block, and only when
// every line of it is a trailer or a continuation of one. Returns the body
// unchanged when it has no trailer block, and undefined when nothing else is left.
export function stripTrailers(body: string): string | undefined {
  const paragraphs = body.trim().split(/\n[ \t]*\n/);
  const last = paragraphs.at(-1) ?? "";
  const lines = last.split("\n").map((line) => line.trimEnd());

  const isTrailerBlock =
    TRAILER_LINE.test(lines[0] ?? "") && lines.every((line) => TRAILER_LINE.test(line) || CONTINUATION_LINE.test(line));

  if (!isTrailerBlock) return body;
  return paragraphs.slice(0, -1).join("\n\n").trim() || undefined;
}

export function withoutTrailers(commit: Commit): Commit {
  if (commit.body === undefined) return commit;

  const { body: _body, ...rest } = commit;
  const body = stripTrailers(commit.body);

  return { ...rest, ...(body !== undefined ? { body } : {}) };
}
