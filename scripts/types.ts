import type { DATE_FIELD_VALUES, PERIODS, WEEK_START_DAYS } from "./dates.ts";

export type Attribution = {
  model: string;
  tool: string;
};

export type AttributionConfig = {
  detectors?: AttributionDetectorConfig[];
  modelAliases?: Record<string, string>;
};

export type AttributionDetector = {
  emailPattern: RegExp;
  modelPattern?: RegExp;
  name: string;
};

export type AttributionDetectorConfig = {
  emailPattern: string;
  modelPattern?: string;
  name: string;
};

export type AttributionPayload = {
  filters: Filters;
  generatedAt: string;
  range: { since: string; until: string };
  repositories: RepoAttributionResult[];
  totals: RepoAttributionStats;
};

export type AttributionRules = {
  detectors: AttributionDetector[];
  modelAliases: Map<string, string>;
};

export type AuthorAttributionStat = {
  attributed: number;
  author: string;
  percent: number;
  total: number;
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
  deletions?: number;
  filesChanged?: number;
  hash: string;
  insertions?: number;
  shortHash: string;
  subject: string;
  url?: string;
};

export type Config = {
  allBranches?: boolean;
  attribution?: AttributionConfig;
  concurrency?: number;
  dateField?: DateField;
  defaultAuthor?: string | string[];
  defaultDays?: number;
  excludeAuthors?: string[];
  excludeSubjects?: string[];
  includeMergeCommits?: boolean;
  prompt?: string;
  redactEmails?: boolean;
  repositories: (RepoInput | ScanInput)[];
  summaryModel?: string;
  weekStartsOn?: WeekStart;
};

export type DateField = (typeof DATE_FIELD_VALUES)[number];

export type DiffStats = {
  deletions: number;
  filesChanged: number;
  insertions: number;
};

export type Filters = {
  allBranches: boolean;
  author?: string;
  includeMergeCommits: boolean;
};

export type GroupBy = "author" | "day" | "repo";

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
  totals: { commits: number; repositories: number; stats?: DiffStats };
};

export type Period = (typeof PERIODS)[number];

export type Repo = RepoOptions & {
  name: string;
  path: string;
  webUrlTemplate?: string;
};

export type RepoAttributionResult =
  | { error: string; name: string }
  | {
      excludedCount?: number;
      filters?: Filters;
      name: string;
      stats: RepoAttributionStats;
      truncated?: boolean;
      warnings?: string[];
    };

export type RepoAttributionStats = {
  attributedCommits: number;
  attributionRate: number;
  byAuthor: AuthorAttributionStat[];
  byModel: ModelAttributionStat[];
  byTool: ToolAttributionStat[];
  totalCommits: number;
};

export type RepoCommits =
  | { error: string; name: string; path: string }
  | {
      commits: Commit[];
      excludedCount: number;
      filters: Filters;
      name: string;
      path: string;
      remoteUrl?: string;
      truncated: boolean;
      warnings: string[];
    };

export type RepoInput =
  | string
  | (RepoOptions & {
      name?: string;
      path: string;
      webUrlTemplate?: string;
    });

export type RepoOptions = {
  allBranches?: boolean;
  author?: string | string[];
  excludeAuthors?: string[];
  excludeSubjects?: string[];
  includeMergeCommits?: boolean;
};

export type RepoResult =
  | { commitCount: 0; commits: []; error: string; name: string; path: string }
  | {
      commitCount: number;
      commits: Commit[];
      excludedCount?: number;
      filters?: Filters;
      name: string;
      path: string;
      remoteUrl?: string;
      stats?: DiffStats;
      truncated?: boolean;
      warnings?: string[];
    };

export type RunOptions = {
  cli: CliFilters;
  concurrency: number;
  config: Config;
  dateField: DateField;
  days?: number;
  fetch: boolean;
  filters: Filters;
  maxCommits: number;
  redactEmails: boolean;
  requestedRepoSet?: Set<string>;
  since: Date;
  until: Date;
};

export type ScanInput = {
  depth?: number;
  exclude?: string[];
  scan: string;
};

export type ToolAttributionStat = {
  count: number;
  percentOfTotal: number;
  tool: string;
};

export type WeekStart = keyof typeof WEEK_START_DAYS;
