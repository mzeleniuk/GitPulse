import type { ClaudeAttribution, Commit, RepoAttributionStats } from "./types.ts";

const CLAUDE_CO_AUTHORED_BY = /^Co-Authored-By:\s*(.+?)\s*<noreply@anthropic\.com>\s*$/im;

function percent(value: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((value / total) * 1000) / 10;
}

export function parseClaudeAttribution(body: string | undefined): ClaudeAttribution | null {
  if (!body?.trim()) return null;

  const match = body.match(CLAUDE_CO_AUTHORED_BY);

  if (!match?.[1]) return null;
  return { model: match[1].trim() };
}

// Authors are grouped by name and email, so two people with the same name stay
// separate. With redactEmails the output has the name only.
export function aggregateRepoAttributionStats(
  commits: Commit[],
  options: { redactEmails?: boolean } = {},
): RepoAttributionStats {
  const authorAttributed = new Map<string, number>();
  const authorNames = new Map<string, string>();
  const authorTotals = new Map<string, number>();
  const modelCounts = new Map<string, number>();
  const totalCommits = commits.length;

  let attributedCommits = 0;

  for (const commit of commits) {
    const email = commit.authorEmail || "";
    const author = `${commit.authorName} <${email}>`;

    authorNames.set(author, commit.authorName);
    authorTotals.set(author, (authorTotals.get(author) ?? 0) + 1);

    const attribution = parseClaudeAttribution(commit.body);
    if (!attribution) continue;

    attributedCommits += 1;
    authorAttributed.set(author, (authorAttributed.get(author) ?? 0) + 1);
    modelCounts.set(attribution.model, (modelCounts.get(attribution.model) ?? 0) + 1);
  }

  const byModel = [...modelCounts.entries()]
    .map(([model, count]) => ({
      model,
      count,
      percentOfTotal: percent(count, totalCommits),
    }))
    .sort((left, right) => {
      if (right.count !== left.count) return right.count - left.count;
      return left.model.localeCompare(right.model);
    });

  const byAuthor = [...authorTotals.entries()]
    .map(([author, total]) => {
      const attributed = authorAttributed.get(author) ?? 0;

      return {
        author: options.redactEmails ? (authorNames.get(author) ?? "") : author,
        key: author,
        attributed,
        total,
        percent: percent(attributed, total),
      };
    })
    .sort((left, right) => {
      if (right.total !== left.total) return right.total - left.total;
      return left.key.localeCompare(right.key);
    })
    .map(({ key: _key, ...stat }) => stat);

  return {
    attributedCommits,
    attributionRate: percent(attributedCommits, totalCommits),
    byAuthor,
    byModel,
    totalCommits,
  };
}

// Totals across repositories. One commit can be read twice, for example when
// two configured paths point at the same repository, so each hash counts once.
export function aggregateTotalAttributionStats(
  commitsPerRepo: Commit[][],
  options: { redactEmails?: boolean } = {},
): RepoAttributionStats {
  const byHash = new Map<string, Commit>();

  for (const commit of commitsPerRepo.flat()) {
    if (!byHash.has(commit.hash)) byHash.set(commit.hash, commit);
  }

  return aggregateRepoAttributionStats([...byHash.values()], options);
}
