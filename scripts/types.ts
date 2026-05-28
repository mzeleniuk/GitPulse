export type Commit = {
  authorEmail: string;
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
  repositories: RepoInput[];
};

export type Payload = {
  filters: { allBranches: boolean; author?: string; includeMergeCommits: boolean;};
  generatedAt: string;
  range: { days?: number; since: string; until: string };
  repositories: RepoResult[];
  totals: { commits: number; repositories: number };
};

export type Repo = {
  allBranches?: boolean;
  author?: string;
  includeMergeCommits?: boolean;
  name: string;
  path: string;
};

export type RepoInput =
  | string
  | {
      allBranches?: boolean;
      author?: string;
      includeMergeCommits?: boolean;
      name?: string;
      path: string;
    };

export type RepoResult = {
  commitCount: number;
  commits: Commit[];
  error?: string;
  name: string;
  path: string;
  remoteUrl?: string;
};
