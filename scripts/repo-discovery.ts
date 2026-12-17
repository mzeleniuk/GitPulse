import { readdir } from "node:fs/promises";
import path from "node:path";

import { getRepoRoot } from "./git.ts";
import { errorMessage, expandPath } from "./utils.ts";
import type { Config, Repo, RepoInput, ScanInput } from "./types.ts";

export const CONFIG_FILE_NAME = "git-pulse.config.json";
export const DEFAULT_SCAN_DEPTH = 2;

export function normalizeRepo(repo: RepoInput): Repo {
  if (typeof repo === "string") {
    const repoPath = expandPath(repo);

    return {
      name: path.basename(repoPath),
      path: repoPath,
    };
  }

  const repoPath = expandPath(repo.path);

  return {
    name: repo.name || path.basename(repoPath),
    path: repoPath,
    ...(repo.author !== undefined ? { author: repo.author } : {}),
    ...(repo.excludeAuthors !== undefined ? { excludeAuthors: repo.excludeAuthors } : {}),
    ...(repo.excludeSubjects !== undefined ? { excludeSubjects: repo.excludeSubjects } : {}),
    ...(repo.includeMergeCommits !== undefined ? { includeMergeCommits: repo.includeMergeCommits } : {}),
    ...(repo.allBranches !== undefined ? { allBranches: repo.allBranches } : {}),
    ...(repo.webUrlTemplate !== undefined ? { webUrlTemplate: repo.webUrlTemplate } : {}),
  };
}

// The lookup order is --config, GIT_PULSE_CONFIG, WEEKLY_GIT_CONFIG, then
// ./git-pulse.config.json. WEEKLY_GIT_CONFIG is deprecated and prints a
// one-line notice to stderr.
export function resolveConfigPath(configArg?: string): string {
  if (configArg) {
    return expandPath(configArg);
  }

  if (process.env.GIT_PULSE_CONFIG) {
    return expandPath(process.env.GIT_PULSE_CONFIG);
  }

  if (process.env.WEEKLY_GIT_CONFIG) {
    console.error("Deprecated: the WEEKLY_GIT_CONFIG environment variable is renamed to GIT_PULSE_CONFIG.");
    return expandPath(process.env.WEEKLY_GIT_CONFIG);
  }

  return expandPath(`./${CONFIG_FILE_NAME}`);
}

export function resolveRequestedRepoSet(reposArg?: string): Set<string> | undefined {
  const requestedRepos = reposArg
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  return requestedRepos?.length ? new Set(requestedRepos) : undefined;
}

export function isScanInput(entry: RepoInput | ScanInput): entry is ScanInput {
  return typeof entry === "object" && "scan" in entry;
}

function isListedRepo(entry: RepoInput | ScanInput): entry is RepoInput {
  return !isScanInput(entry);
}

// A directory is a repository when it has a .git directory or a .git file. A
// worktree or a submodule has the file.
function isRepoDirectory(names: string[]): boolean {
  return names.includes(".git");
}

// Finds the repository directories under scan.scan, up to scan.depth levels
// down. Depth 1 reads the children of the scan directory. The scan directory
// itself counts too. The walk skips node_modules, hidden directories and
// symbolic links, and does not enter a repository, so a submodule or a nested
// clone is not listed. An exclude entry matches the name of a directory or its
// path relative to the scan directory, written with "/". The result is sorted.
export async function discoverRepoPaths(scan: ScanInput): Promise<{ path: string; relativePath: string }[]> {
  const root = expandPath(scan.scan);
  const maxDepth = scan.depth ?? DEFAULT_SCAN_DEPTH;
  const exclude = new Set(scan.exclude ?? []);
  const found: { path: string; relativePath: string }[] = [];

  async function walk(dir: string, relativePath: string, level: number): Promise<void> {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));

    if (isRepoDirectory(entries.map((entry) => entry.name))) {
      found.push({ path: dir, relativePath });
      return;
    }

    if (level >= maxDepth) return;

    for (const entry of entries) {
      const childPath = relativePath ? `${relativePath}/${entry.name}` : entry.name;

      if (
        !entry.isDirectory() ||
        entry.name === "node_modules" ||
        entry.name.startsWith(".") ||
        exclude.has(entry.name) ||
        exclude.has(childPath)
      ) {
        continue;
      }

      await walk(path.join(dir, entry.name), childPath, level + 1);
    }
  }

  try {
    await walk(root, "", 0);
  } catch (error) {
    throw new Error(`Cannot scan ${root} for repositories: ${errorMessage(error)}`, { cause: error });
  }

  return found;
}

// The repositories that the config lists, with each scan entry replaced by the
// repositories it finds, in config order. A discovered repository is dropped
// when an earlier discovery or any listed entry has the same root, so a listed
// entry keeps its own name and options. A discovered repository takes the name
// of its directory. When another repository has that name, it takes its path
// under the scan directory, and then that path with the scan directory name in
// front.
export async function expandRepos(config: Config): Promise<Repo[]> {
  const entries = config.repositories;
  const listed = entries.filter(isListedRepo).map(normalizeRepo);

  if (listed.length === entries.length) return listed;

  const seenRoots = new Set<string>();
  const usedNames = new Set(listed.map((repo) => repo.name));

  for (const repo of listed) {
    try {
      seenRoots.add(await getRepoRoot(repo.path));
    } catch {
      // A listed path that is not a repository fails later with its own error entry.
    }
  }

  const repos: Repo[] = [];

  for (const entry of entries) {
    if (isListedRepo(entry)) {
      repos.push(normalizeRepo(entry));
      continue;
    }

    for (const { path: repoPath, relativePath } of await discoverRepoPaths(entry)) {
      let root: string;

      try {
        root = await getRepoRoot(repoPath);
      } catch {
        // A .git entry that Git does not accept, such as a broken worktree link.
        continue;
      }

      if (seenRoots.has(root)) continue;

      const baseName = path.basename(repoPath);
      const scanName = path.basename(expandPath(entry.scan));

      const name =
        [baseName, relativePath, relativePath && `${scanName}/${relativePath}`].find(
          (candidate) => candidate && !usedNames.has(candidate),
        ) ?? baseName;

      if (usedNames.has(name)) {
        throw new Error(`Two repositories are named "${name}". Set a "name" on one of them to tell them apart.`);
      }

      seenRoots.add(root);
      usedNames.add(name);
      repos.push({ name, path: root });
    }
  }

  return repos;
}

export async function filterRepos(config: Config, requestedRepoSet?: Set<string>): Promise<Repo[]> {
  const repos = (await expandRepos(config)).filter((repo) => !requestedRepoSet || requestedRepoSet.has(repo.name));

  if (!repos.length) {
    if (requestedRepoSet) {
      throw new Error(`No configured repositories matched: ${[...requestedRepoSet].join(", ")}`);
    }

    throw new Error(
      config.repositories.some(isScanInput)
        ? "No repositories found. The scan entries in the config matched no Git repository."
        : "No repositories configured.",
    );
  }

  return repos;
}
