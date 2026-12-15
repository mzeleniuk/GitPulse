import type {
  Attribution,
  AttributionConfig,
  AttributionDetectorConfig,
  Commit,
  RepoAttributionStats,
} from "./types.ts";

export type AttributionDetector = {
  emailPattern: RegExp;
  modelPattern?: RegExp;
  name: string;
};

export type AttributionRules = {
  detectors: AttributionDetector[];
  modelAliases: Map<string, string>;
};

// Claude Code adds this trailer. Add the detector of another tool only after you
// check that tool's documentation. Users add them in the config instead.
const DEFAULT_DETECTORS: AttributionDetectorConfig[] = [{ name: "Claude", emailPattern: "noreply@anthropic\\.com" }];

// A line that starts with the Co-Authored-By key, in any case. Every line of the
// message counts, not only the last paragraph that Git reads as trailers. A
// squash merge can add text such as "Related work items:" after the trailer, and
// then Git no longer sees the trailer.
const CO_AUTHORED_BY_LINE = /^co-authored-by:[ \t]*(.*?)[ \t]*$/gim;

// "Name <email>", the value of a Co-Authored-By line.
const CO_AUTHOR = /^(.*?)\s*<([^<>]*)>$/;

function percent(value: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((value / total) * 1000) / 10;
}

// The pattern has to match the whole email address, so noreply@anthropic.com
// does not match noreply@anthropic.com.example. Throws on an invalid pattern.
export function compileEmailPattern(pattern: string): RegExp {
  const { source } = new RegExp(pattern, "i");
  return new RegExp(`^(?:${source})$`, "i");
}

// The first capture group of the pattern is the model. Throws on an invalid
// pattern or a pattern without a capture group.
export function compileModelPattern(pattern: string): RegExp {
  const regex = new RegExp(pattern, "i");
  // The empty alternative always matches, so the match array shows the group count.
  const groups = (new RegExp(`${regex.source}|`).exec("") ?? []).length - 1;

  if (groups < 1) {
    throw new Error("it has no capture group. Put the model name in a group, for example Claude (.+)");
  }

  return regex;
}

// Detectors from the config come first, so a configured detector can replace the
// model rule of the built-in one. The patterns are valid because loadConfig
// checks them.
export function buildAttributionRules(config: AttributionConfig = {}): AttributionRules {
  const detectors = [...(config.detectors ?? []), ...DEFAULT_DETECTORS].map(
    ({ emailPattern, modelPattern, name }): AttributionDetector => ({
      name,
      emailPattern: compileEmailPattern(emailPattern),
      ...(modelPattern !== undefined ? { modelPattern: compileModelPattern(modelPattern) } : {}),
    }),
  );

  return { detectors, modelAliases: new Map(Object.entries(config.modelAliases ?? {})) };
}

const DEFAULT_RULES = buildAttributionRules();

// The model is the first capture group of the detector's model pattern, or the
// whole display name without a pattern. A line without a name has no model, so
// the tool name stands in.
function extractModel(detector: AttributionDetector, displayName: string): string {
  return detector.modelPattern?.exec(displayName)?.[1]?.trim() || displayName || detector.name;
}

// Reads the Co-Authored-By lines of a commit body. The first line that a detector
// matches decides, so a commit is attributed to one tool and one model.
export function parseAttribution(
  body: string | undefined,
  rules: AttributionRules = DEFAULT_RULES,
): Attribution | null {
  if (!body?.trim()) return null;

  for (const [, value = ""] of body.matchAll(CO_AUTHORED_BY_LINE)) {
    const match = CO_AUTHOR.exec(value);
    const email = match?.[2]?.trim();

    if (email === undefined) continue;

    const detector = rules.detectors.find(({ emailPattern }) => emailPattern.test(email));
    if (!detector) continue;

    const model = extractModel(detector, match?.[1]?.trim() ?? "");
    return { model: rules.modelAliases.get(model) ?? model, tool: detector.name };
  }

  return null;
}

// Counts sorted by count, highest first, then by name.
function sortedCounts(counts: Map<string, number>): [string, number][] {
  return [...counts.entries()].sort(
    ([leftName, leftCount], [rightName, rightCount]) => rightCount - leftCount || leftName.localeCompare(rightName),
  );
}

// Authors are grouped by name and email, so two people with the same name stay
// separate. With redactEmails the output has the name only.
export function aggregateRepoAttributionStats(
  commits: Commit[],
  options: { redactEmails?: boolean; rules?: AttributionRules } = {},
): RepoAttributionStats {
  const authorAttributed = new Map<string, number>();
  const authorNames = new Map<string, string>();
  const authorTotals = new Map<string, number>();
  const modelCounts = new Map<string, number>();
  const toolCounts = new Map<string, number>();
  const totalCommits = commits.length;

  let attributedCommits = 0;

  for (const commit of commits) {
    const email = commit.authorEmail || "";
    const author = `${commit.authorName} <${email}>`;

    authorNames.set(author, commit.authorName);
    authorTotals.set(author, (authorTotals.get(author) ?? 0) + 1);

    const attribution = parseAttribution(commit.body, options.rules);
    if (!attribution) continue;

    attributedCommits += 1;
    authorAttributed.set(author, (authorAttributed.get(author) ?? 0) + 1);
    modelCounts.set(attribution.model, (modelCounts.get(attribution.model) ?? 0) + 1);
    toolCounts.set(attribution.tool, (toolCounts.get(attribution.tool) ?? 0) + 1);
  }

  const byModel = sortedCounts(modelCounts).map(([model, count]) => ({
    model,
    count,
    percentOfTotal: percent(count, totalCommits),
  }));

  const byTool = sortedCounts(toolCounts).map(([tool, count]) => ({
    tool,
    count,
    percentOfTotal: percent(count, totalCommits),
  }));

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
    byTool,
    totalCommits,
  };
}

// Totals across repositories. One commit can be read twice, for example when
// two configured paths point at the same repository, so each hash counts once.
export function aggregateTotalAttributionStats(
  commitsPerRepo: Commit[][],
  options: { redactEmails?: boolean; rules?: AttributionRules } = {},
): RepoAttributionStats {
  const byHash = new Map<string, Commit>();

  for (const commit of commitsPerRepo.flat()) {
    if (!byHash.has(commit.hash)) byHash.set(commit.hash, commit);
  }

  return aggregateRepoAttributionStats([...byHash.values()], options);
}
