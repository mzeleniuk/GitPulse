import { existsSync, readFileSync } from "node:fs";

import { compileEmailPattern, compileModelPattern } from "./claude-attribution.ts";
import { DATE_FIELD_VALUES, isDateField, WEEK_START_DAYS } from "./dates.ts";
import { compileExcludePattern } from "./filters.ts";
import { isScanInput, normalizeRepo } from "./repo-discovery.ts";
import { errorMessage } from "./utils.ts";
import type {
  AttributionConfig,
  AttributionDetectorConfig,
  Config,
  DateField,
  RepoInput,
  ScanInput,
  WeekStart,
} from "./types.ts";

type Report = { problems: string[]; warnings: string[] };

const CONFIG_KEYS: readonly (keyof Config)[] = [
  "allBranches",
  "attribution",
  "concurrency",
  "dateField",
  "defaultAuthor",
  "defaultDays",
  "excludeAuthors",
  "excludeSubjects",
  "includeMergeCommits",
  "prompt",
  "redactEmails",
  "repositories",
  "summaryModel",
  "weekStartsOn",
];

const ATTRIBUTION_KEYS = ["detectors", "modelAliases"];
const DETECTOR_KEYS = ["emailPattern", "modelPattern", "name"];
const SCAN_KEYS = ["depth", "exclude", "scan"];

const REPO_KEYS = [
  "allBranches",
  "author",
  "excludeAuthors",
  "excludeSubjects",
  "includeMergeCommits",
  "name",
  "path",
  "webUrlTemplate",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

// A short form of the bad value for error messages.
function describe(value: unknown): string {
  if (Array.isArray(value)) return "an array";
  if (isRecord(value)) return "an object";

  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

function mustBe(at: string, expected: string, value: unknown): string {
  return `${at} must be ${expected}${value === undefined ? "" : `, got ${describe(value)}`}`;
}

function warnUnknownKeys(
  source: Record<string, unknown>,
  known: readonly string[],
  prefix: string,
  report: Report,
): void {
  for (const key of Object.keys(source)) {
    if (!known.includes(key)) {
      report.warnings.push(`unknown key "${prefix}${key}" is ignored`);
    }
  }
}

function readBoolean(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  report: Report,
): boolean | undefined {
  const value = source[key];

  if (value === undefined) return undefined;

  if (typeof value !== "boolean") {
    report.problems.push(mustBe(`${prefix}${key}`, "true or false", value));
    return undefined;
  }

  return value;
}

function readAuthor(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  report: Report,
): string | string[] | undefined {
  const value = source[key];
  const at = `${prefix}${key}`;

  if (value === undefined || typeof value === "string") return value;

  if (!Array.isArray(value)) {
    report.problems.push(mustBe(at, "a string or an array of strings", value));
    return undefined;
  }

  const authors: string[] = [];

  value.forEach((author: unknown, index) => {
    if (typeof author === "string") {
      authors.push(author);
    } else {
      report.problems.push(mustBe(`${at}[${index}]`, "a string", author));
    }
  });

  return authors;
}

// Reads a list of regular expressions for excludeAuthors or excludeSubjects. A
// pattern that does not compile is a problem, so the command stops before it
// reads any commit.
function readExcludeList(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  report: Report,
): string[] | undefined {
  const value = source[key];
  const at = `${prefix}${key}`;

  if (value === undefined) return undefined;

  if (!Array.isArray(value)) {
    report.problems.push(mustBe(at, "an array of regular expressions", value));
    return undefined;
  }

  const patterns: string[] = [];

  value.forEach((pattern: unknown, index) => {
    if (!isNonEmptyString(pattern)) {
      report.problems.push(mustBe(`${at}[${index}]`, "a non-empty regular expression", pattern));
      return;
    }

    try {
      compileExcludePattern(pattern);
      patterns.push(pattern);
    } catch (error) {
      report.problems.push(`${at}[${index}] is not a valid pattern: ${errorMessage(error)}`);
    }
  });

  return patterns;
}

// Reads a regular expression written as a string. A pattern that does not
// compile is a problem, so the command stops before it reads any commit.
function readPattern(
  source: Record<string, unknown>,
  key: string,
  at: string,
  compile: (pattern: string) => RegExp,
  report: Report,
): string | undefined {
  const value = source[key];

  if (!isNonEmptyString(value)) {
    report.problems.push(mustBe(`${at}.${key}`, "a non-empty regular expression", value));
    return undefined;
  }

  try {
    compile(value);
    return value;
  } catch (error) {
    report.problems.push(`${at}.${key} is not a valid pattern: ${errorMessage(error)}`);
    return undefined;
  }
}

function readDetector(entry: unknown, at: string, report: Report): AttributionDetectorConfig | undefined {
  if (!isRecord(entry)) {
    report.problems.push(mustBe(at, 'an object with "name" and "emailPattern"', entry));
    return undefined;
  }

  const problemsBefore = report.problems.length;
  const { name } = entry;

  warnUnknownKeys(entry, DETECTOR_KEYS, `${at}.`, report);

  if (!isNonEmptyString(name)) {
    report.problems.push(mustBe(`${at}.name`, "a non-empty string", name));
  }

  const emailPattern = readPattern(entry, "emailPattern", at, compileEmailPattern, report);
  const modelPattern =
    entry.modelPattern === undefined ? undefined : readPattern(entry, "modelPattern", at, compileModelPattern, report);

  if (!isNonEmptyString(name) || emailPattern === undefined || report.problems.length > problemsBefore) {
    return undefined;
  }

  return {
    emailPattern,
    name,
    ...(modelPattern !== undefined ? { modelPattern } : {}),
  };
}

function readModelAliases(value: unknown, at: string, report: Report): Record<string, string> | undefined {
  if (value === undefined) return undefined;

  if (!isRecord(value)) {
    report.problems.push(mustBe(at, "an object that maps a model name to the name to count it under", value));
    return undefined;
  }

  const aliases: [string, string][] = [];

  for (const [model, alias] of Object.entries(value)) {
    if (isNonEmptyString(alias)) {
      aliases.push([model, alias]);
    } else {
      report.problems.push(mustBe(`${at}[${JSON.stringify(model)}]`, "a non-empty string", alias));
    }
  }

  return Object.fromEntries(aliases);
}

function readAttribution(value: unknown, report: Report): AttributionConfig | undefined {
  if (value === undefined) return undefined;

  if (!isRecord(value)) {
    report.problems.push(mustBe("attribution", "an object", value));
    return undefined;
  }

  warnUnknownKeys(value, ATTRIBUTION_KEYS, "attribution.", report);

  let detectors: AttributionDetectorConfig[] | undefined;

  if (value.detectors !== undefined) {
    if (Array.isArray(value.detectors)) {
      detectors = value.detectors
        .map((entry: unknown, index) => readDetector(entry, `attribution.detectors[${index}]`, report))
        .filter((detector) => detector !== undefined);
    } else {
      report.problems.push(mustBe("attribution.detectors", "an array of detectors", value.detectors));
    }
  }

  const modelAliases = readModelAliases(value.modelAliases, "attribution.modelAliases", report);

  return {
    ...(detectors !== undefined ? { detectors } : {}),
    ...(modelAliases !== undefined ? { modelAliases } : {}),
  };
}

// A commit URL template needs {hash}, or every commit would link to the same
// page. {path} is the only other placeholder. A placeholder with another name
// would reach the report as text.
function readWebUrlTemplate(source: Record<string, unknown>, at: string, report: Report): string | undefined {
  const value = source.webUrlTemplate;
  const key = `${at}.webUrlTemplate`;

  if (value === undefined) return undefined;

  if (!isNonEmptyString(value)) {
    report.problems.push(mustBe(key, "a non-empty string", value));
    return undefined;
  }

  const problemsBefore = report.problems.length;

  if (!/^https?:\/\//i.test(value)) {
    report.problems.push(`${key} must start with http:// or https://, got ${describe(value)}`);
  }

  if (!value.includes("{hash}")) {
    report.problems.push(`${key} must contain {hash}, got ${describe(value)}`);
  }

  const unknown = new Set(
    [...value.matchAll(/\{([^{}]*)\}/g)]
      .map((match) => match[1] ?? "")
      .filter((name) => name !== "hash" && name !== "path"),
  );

  for (const name of unknown) {
    report.problems.push(`${key} has the unknown placeholder {${name}}. Use {hash} or {path}`);
  }

  return report.problems.length === problemsBefore ? value : undefined;
}

function readScanEntry(entry: Record<string, unknown>, at: string, report: Report): ScanInput | undefined {
  const problemsBefore = report.problems.length;
  const { depth, exclude, scan } = entry;

  warnUnknownKeys(entry, SCAN_KEYS, `${at}.`, report);

  if (!isNonEmptyString(scan)) {
    report.problems.push(mustBe(`${at}.scan`, "a non-empty string", scan));
  }

  if (depth !== undefined && (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1)) {
    report.problems.push(mustBe(`${at}.depth`, "a whole number of 1 or more", depth));
  }

  const names: string[] = [];

  if (exclude !== undefined) {
    if (Array.isArray(exclude)) {
      exclude.forEach((name: unknown, index) => {
        if (isNonEmptyString(name)) {
          names.push(name);
        } else {
          report.problems.push(mustBe(`${at}.exclude[${index}]`, "a non-empty string", name));
        }
      });
    } else {
      report.problems.push(mustBe(`${at}.exclude`, "an array of directory names", exclude));
    }
  }

  if (!isNonEmptyString(scan) || report.problems.length > problemsBefore) {
    return undefined;
  }

  return {
    scan,
    ...(typeof depth === "number" ? { depth } : {}),
    ...(exclude !== undefined ? { exclude: names } : {}),
  };
}

function readRepoEntry(entry: unknown, index: number, report: Report): RepoInput | ScanInput | undefined {
  const at = `repositories[${index}]`;

  if (typeof entry === "string") {
    if (isNonEmptyString(entry)) return entry;

    report.problems.push(mustBe(at, "a non-empty string", entry));
    return undefined;
  }

  if (!isRecord(entry)) {
    report.problems.push(mustBe(at, 'a path string, or an object with a "path" or a "scan" key', entry));
    return undefined;
  }

  if ("scan" in entry) {
    return readScanEntry(entry, at, report);
  }

  const prefix = `${at}.`;
  const problemsBefore = report.problems.length;
  const { name, path } = entry;

  warnUnknownKeys(entry, REPO_KEYS, prefix, report);

  if (!isNonEmptyString(path)) {
    report.problems.push(mustBe(`${at}.path`, "a non-empty string", path));
  }

  if (name !== undefined && !isNonEmptyString(name)) {
    report.problems.push(mustBe(`${at}.name`, "a non-empty string", name));
  }

  const allBranches = readBoolean(entry, "allBranches", prefix, report);
  const author = readAuthor(entry, "author", prefix, report);
  const excludeAuthors = readExcludeList(entry, "excludeAuthors", prefix, report);
  const excludeSubjects = readExcludeList(entry, "excludeSubjects", prefix, report);
  const includeMergeCommits = readBoolean(entry, "includeMergeCommits", prefix, report);
  const webUrlTemplate = readWebUrlTemplate(entry, at, report);

  if (!isNonEmptyString(path) || report.problems.length > problemsBefore) {
    return undefined;
  }

  return {
    path,
    ...(typeof name === "string" ? { name } : {}),
    ...(allBranches !== undefined ? { allBranches } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(excludeAuthors !== undefined ? { excludeAuthors } : {}),
    ...(excludeSubjects !== undefined ? { excludeSubjects } : {}),
    ...(includeMergeCommits !== undefined ? { includeMergeCommits } : {}),
    ...(webUrlTemplate !== undefined ? { webUrlTemplate } : {}),
  };
}

// --repos matches a repository by name, so two repositories with the same name cannot be told apart.
// A scan entry has no name until it runs, so only the listed repositories are checked here.
function reportDuplicateNames(entries: (RepoInput | ScanInput | undefined)[], report: Report): void {
  const firstIndexByName = new Map<string, number>();

  entries.forEach((entry, index) => {
    if (entry === undefined || isScanInput(entry)) return;

    const { name } = normalizeRepo(entry);
    const first = firstIndexByName.get(name);

    if (first === undefined) {
      firstIndexByName.set(name, index);
      return;
    }

    report.problems.push(
      `repositories[${index}] and repositories[${first}] are both named "${name}". Set a unique "name" on one of them.`,
    );
  });
}

function readWeekStart(value: unknown, report: Report): WeekStart | undefined {
  if (value === undefined) return undefined;

  const days = (Object.keys(WEEK_START_DAYS) as WeekStart[]).sort();
  const day = days.find((candidate) => candidate === value);

  if (day === undefined) {
    report.problems.push(mustBe("weekStartsOn", `one of ${days.join(", ")}`, value));
  }

  return day;
}

function readDateField(value: unknown, report: Report): DateField | undefined {
  if (value === undefined) return undefined;

  if (!isDateField(value)) {
    report.problems.push(mustBe("dateField", `one of ${DATE_FIELD_VALUES.join(", ")}`, value));
    return undefined;
  }

  return value;
}

function readConfig(raw: unknown, report: Report): Config | undefined {
  if (!isRecord(raw)) {
    report.problems.push(mustBe("the config root", "a JSON object", raw));
    return undefined;
  }

  warnUnknownKeys(raw, CONFIG_KEYS, "", report);

  const allBranches = readBoolean(raw, "allBranches", "", report);
  const attribution = readAttribution(raw.attribution, report);
  const dateField = readDateField(raw.dateField, report);
  const defaultAuthor = readAuthor(raw, "defaultAuthor", "", report);
  const excludeAuthors = readExcludeList(raw, "excludeAuthors", "", report);
  const excludeSubjects = readExcludeList(raw, "excludeSubjects", "", report);
  const includeMergeCommits = readBoolean(raw, "includeMergeCommits", "", report);
  const redactEmails = readBoolean(raw, "redactEmails", "", report);
  const { concurrency, defaultDays, prompt, summaryModel } = raw;
  const weekStartsOn = readWeekStart(raw.weekStartsOn, report);

  if (prompt !== undefined && !isNonEmptyString(prompt)) {
    report.problems.push(mustBe("prompt", "a non-empty string", prompt));
  }

  if (summaryModel !== undefined && !isNonEmptyString(summaryModel)) {
    report.problems.push(mustBe("summaryModel", "a non-empty model name", summaryModel));
  }

  if (
    concurrency !== undefined &&
    (typeof concurrency !== "number" || !Number.isInteger(concurrency) || concurrency < 1)
  ) {
    report.problems.push(mustBe("concurrency", "a whole number of 1 or more", concurrency));
  }

  if (
    defaultDays !== undefined &&
    (typeof defaultDays !== "number" || !Number.isFinite(defaultDays) || defaultDays < 1)
  ) {
    report.problems.push(mustBe("defaultDays", "a number of 1 or more", defaultDays));
  }

  let repositories: (RepoInput | ScanInput)[] = [];

  if (!Array.isArray(raw.repositories)) {
    report.problems.push(mustBe("repositories", "an array of repositories", raw.repositories));
  } else {
    const entries = raw.repositories.map((entry: unknown, index) => readRepoEntry(entry, index, report));

    reportDuplicateNames(entries, report);
    repositories = entries.filter((entry) => entry !== undefined);
  }

  return {
    repositories,
    ...(allBranches !== undefined ? { allBranches } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
    ...(typeof concurrency === "number" ? { concurrency } : {}),
    ...(dateField !== undefined ? { dateField } : {}),
    ...(defaultAuthor !== undefined ? { defaultAuthor } : {}),
    ...(typeof defaultDays === "number" ? { defaultDays } : {}),
    ...(excludeAuthors !== undefined ? { excludeAuthors } : {}),
    ...(excludeSubjects !== undefined ? { excludeSubjects } : {}),
    ...(includeMergeCommits !== undefined ? { includeMergeCommits } : {}),
    ...(isNonEmptyString(prompt) ? { prompt } : {}),
    ...(redactEmails !== undefined ? { redactEmails } : {}),
    ...(isNonEmptyString(summaryModel) ? { summaryModel: summaryModel.trim() } : {}),
    ...(weekStartsOn !== undefined ? { weekStartsOn } : {}),
  };
}

// Checks the parsed config and returns it without unknown keys. Throws one
// error that lists every problem with its JSON path. Unknown keys come back as
// warnings.
export function validateConfig(raw: unknown, configPath: string): { config: Config; warnings: string[] } {
  const report: Report = { problems: [], warnings: [] };
  const config = readConfig(raw, report);

  if (report.problems.length || config === undefined) {
    throw new Error(
      `Invalid config file ${configPath}\n${report.problems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
  }

  return {
    config,
    warnings: report.warnings.map((warning) => `Warning: config file ${configPath}: ${warning}`),
  };
}

export function loadConfig(configPath: string): Config {
  if (!existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  let text: string;

  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    throw new Error(`Cannot read config file ${configPath}: ${errorMessage(error)}`, { cause: error });
  }

  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in config file ${configPath}: ${errorMessage(error)}`, { cause: error });
  }

  const { config, warnings } = validateConfig(raw, configPath);

  for (const warning of warnings) {
    console.error(warning);
  }

  return config;
}
