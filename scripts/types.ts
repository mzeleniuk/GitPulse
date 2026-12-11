export type AuthorAttributionStat = {
  attributed: number;
  author: string;
  percent: number;
  total: number;
};

export type ClaudeAttribution = {
  model: string;
};

export type CliFilters = {
  allBranches: boolean | undefined;
  author: string | undefined;
  includeMergeCommits: boolean | undefined;
};

export type Commit = {
  authorEmail?: string;
  authorName: string;
  body?: string;
  date: string;
  hash: string;
  shortHash: string;
  subject: string;
};

export type Config = {
  allBranches?: boolean;
  defaultAuthor?: string | string[];
  defaultDays?: number;
  includeMergeCommits?: boolean;
  redactEmails?: boolean;
  repositories: RepoInput[];
};

export type Filters = {
  allBranches: boolean;
  author?: string;
  includeMergeCommits: boolean;
};

export type ModelAttributionStat = {
  count: number;
  model: string;
  percentOfTotal: number;
};

export type Payload = {
  filters: Filters;
  generatedAt: string;
  range: { days?: number; since: string; until: string };
  repositories: RepoResult[];
  totals: { commits: number; repositories: number };
};

export type Repo = {
  allBranches?: boolean;
  author?: string | string[];
  includeMergeCommits?: boolean;
  name: string;
  path: string;
};

export type RepoAttributionStats = {
  attributedCommits: number;
  attributionRate: number;
  byAuthor: AuthorAttributionStat[];
  byModel: ModelAttributionStat[];
  totalCommits: number;
};

export type RepoCommits =
  | { error: string; name: string; path: string }
  | {
      commits: Commit[];
      filters: Filters;
      name: string;
      path: string;
      remoteUrl?: string;
      truncated: boolean;
      warnings: string[];
    };

export type RepoInput =
  | string
  | {
      allBranches?: boolean;
      author?: string | string[];
      includeMergeCommits?: boolean;
      name?: string;
      path: string;
    };

export type RepoResult = {
  commitCount: number;
  commits: Commit[];
  error?: string;
  filters?: Filters;
  name: string;
  path: string;
  remoteUrl?: string;
  truncated?: boolean;
  warnings?: string[];
};

export type RunOptions = {
  cli: CliFilters;
  config: Config;
  days?: number;
  fetch: boolean;
  filters: Filters;
  maxCommits: number;
  redactEmails: boolean;
  requestedRepoSet?: Set<string>;
  since: Date;
  until: Date;
};
