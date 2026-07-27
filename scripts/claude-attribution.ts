import { ClaudeAttribution, Commit, RepoAttributionStats } from "./types";

const CLAUDE_CO_AUTHORED_BY =
  /^Co-Authored-By:\s*(.+?)\s*<noreply@anthropic\.com>\s*$/im;

function formatAuthor(commit: Commit): string {
  return `${commit.authorName} <${commit.authorEmail}>`;
}

function percent(value: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((value / total) * 1000) / 10;
}

export function parseClaudeAttribution(
  body: string | undefined,
): ClaudeAttribution | null {
  if (!body?.trim()) return null;

  const match = body.match(CLAUDE_CO_AUTHORED_BY);

  if (!match?.[1]) return null;
  return { model: match[1].trim() };
}

export function aggregateRepoAttributionStats(
  commits: Commit[],
): RepoAttributionStats {
  const authorAttributed = new Map<string, number>();
  const authorTotals = new Map<string, number>();
  const modelCounts = new Map<string, number>();
  const totalCommits = commits.length;

  let attributedCommits = 0;

  for (const commit of commits) {
    const author = formatAuthor(commit);
    authorTotals.set(author, (authorTotals.get(author) ?? 0) + 1);

    const attribution = parseClaudeAttribution(commit.body);
    if (!attribution) continue;

    attributedCommits += 1;
    authorAttributed.set(author, (authorAttributed.get(author) ?? 0) + 1);

    modelCounts.set(
      attribution.model,
      (modelCounts.get(attribution.model) ?? 0) + 1,
    );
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
        author,
        attributed,
        total,
        percent: percent(attributed, total),
      };
    })
    .sort((left, right) => {
      if (right.total !== left.total) return right.total - left.total;
      return left.author.localeCompare(right.author);
    });

  return {
    attributedCommits,
    attributionRate: percent(attributedCommits, totalCommits),
    byAuthor,
    byModel,
    totalCommits,
  };
}
