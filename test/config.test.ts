import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";

import { loadConfig, validateConfig } from "../scripts/config";
import { createTempDir } from "./helpers/git-repo";

const CONFIG_PATH = "/etc/gitpulse.json";

function writeConfigFile(content: string): string {
  const configPath = path.join(createTempDir(), "config.json");

  writeFileSync(configPath, content);
  return configPath;
}

// Returns the error message of a config that must fail validation.
function failure(raw: unknown): string {
  try {
    validateConfig(raw, CONFIG_PATH);
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }

  assert.fail("validateConfig did not throw");
}

test("loadConfig reads a config file", () => {
  const config = { defaultDays: 3, repositories: ["/srv/app"] };
  const configPath = writeConfigFile(JSON.stringify(config));

  assert.deepEqual(loadConfig(configPath), config);
});

test("loadConfig fails for a missing file and names the path", () => {
  const configPath = path.join(createTempDir(), "missing.json");

  assert.throws(() => loadConfig(configPath), {
    message: `Config file not found: ${configPath}`,
  });
});

test("loadConfig names the file when the JSON is invalid", () => {
  const configPath = writeConfigFile("{ not json");

  assert.throws(
    () => loadConfig(configPath),
    (error) => {
      assert.ok(error instanceof Error);
      assert.ok(
        error.message.startsWith(`Invalid JSON in config file ${configPath}: `),
      );
      assert.ok(error.cause instanceof SyntaxError);
      return true;
    },
  );
});

test("loadConfig names the file when the config is invalid", () => {
  const configPath = writeConfigFile(`{"repositories": [123]}`);

  assert.throws(() => loadConfig(configPath), {
    message: `Invalid config file ${configPath}\n  - repositories[0] must be a path string or an object with a "path" key, got 123`,
  });
});

test("loadConfig prints a warning to stderr for an unknown key", () => {
  const configPath = writeConfigFile(
    `{"allBranch": false, "repositories": ["/srv/app"]}`,
  );

  const error = mock.method(console, "error", () => {});

  try {
    assert.deepEqual(loadConfig(configPath), { repositories: ["/srv/app"] });

    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [
        [
          `Warning: config file ${configPath}: unknown key "allBranch" is ignored`,
        ],
      ],
    );
  } finally {
    error.mock.restore();
  }
});

test("validateConfig accepts every documented key", () => {
  const raw = {
    allBranches: false,
    defaultAuthor: ["Ann <ann@example.com>", "Bob"],
    defaultDays: 14,
    includeMergeCommits: true,
    redactEmails: true,
    repositories: [
      "~/code/app",
      {
        allBranches: true,
        author: "ann@example.com",
        includeMergeCommits: false,
        name: "shared",
        path: "~/work/components",
      },
      { author: ["Ann", "Bob"], path: "/srv/api" },
    ],
  };

  assert.deepEqual(validateConfig(raw, CONFIG_PATH), {
    config: raw,
    warnings: [],
  });
});

test("validateConfig accepts the example config without warnings", () => {
  const raw: unknown = JSON.parse(
    readFileSync(
      path.resolve(__dirname, "..", "weekly-git-agent-setup.example.json"),
      "utf8",
    ),
  );

  assert.deepEqual(validateConfig(raw, CONFIG_PATH).warnings, []);
});

test("validateConfig rejects a root that is not an object", () => {
  for (const [raw, got] of [
    [[], "an array"],
    [null, "null"],
    ["app", `"app"`],
    [7, "7"],
  ] as const) {
    assert.equal(
      failure(raw),
      `Invalid config file ${CONFIG_PATH}\n  - the config root must be a JSON object, got ${got}`,
    );
  }
});

test("validateConfig requires a repositories array", () => {
  assert.equal(
    failure({}),
    `Invalid config file ${CONFIG_PATH}\n  - repositories must be an array of repositories`,
  );

  assert.match(
    failure({ repositories: "app" }),
    /\n {2}- repositories must be an array of repositories, got "app"/,
  );
});

test("validateConfig names a repository entry that is not a string or object", () => {
  const message = failure({ repositories: ["/srv/app", 123, null, ["x"]] });

  assert.match(message, /- repositories\[1\] must be .*, got 123/);
  assert.match(message, /- repositories\[2\] must be .*, got null/);
  assert.match(message, /- repositories\[3\] must be .*, got an array/);
  assert.doesNotMatch(message, /repositories\[0\]/);
});

test("validateConfig requires a non-empty path in an object entry", () => {
  const message = failure({
    repositories: [
      "/srv/app",
      { path: "/srv/api" },
      { name: "x" },
      { path: 5 },
    ],
  });

  assert.ok(
    message.includes("\n  - repositories[2].path must be a non-empty string\n"),
  );

  assert.ok(
    message.includes(
      "\n  - repositories[3].path must be a non-empty string, got 5",
    ),
  );
});

test("validateConfig rejects an empty repository path or name", () => {
  const message = failure({
    repositories: ["", "  ", { name: "", path: "/srv/app" }, { path: "" }],
  });

  assert.match(message, /- repositories\[0\] must be a non-empty string/);
  assert.match(message, /- repositories\[1\] must be a non-empty string/);
  assert.match(message, /- repositories\[2\]\.name must be a non-empty string/);
  assert.match(message, /- repositories\[3\]\.path must be a non-empty string/);
});

test("validateConfig names defaultDays when it is not a number of 1 or more", () => {
  for (const [value, got] of [
    ["7", `"7"`],
    ["seven", `"seven"`],
    [0, "0"],
    [-3, "-3"],
    [true, "true"],
    [null, "null"],
  ] as const) {
    assert.equal(
      failure({ defaultDays: value, repositories: ["/srv/app"] }),
      `Invalid config file ${CONFIG_PATH}\n  - defaultDays must be a number of 1 or more, got ${got}`,
    );
  }
});

test("validateConfig accepts a fractional defaultDays above 1", () => {
  const { config } = validateConfig(
    { defaultDays: 1.5, repositories: ["/srv/app"] },
    CONFIG_PATH,
  );

  assert.equal(config.defaultDays, 1.5);
});

test("validateConfig rejects options of the wrong type", () => {
  const message = failure({
    allBranches: "false",
    defaultAuthor: ["Ann", 7],
    includeMergeCommits: 1,
    redactEmails: null,
    repositories: [
      { author: 3, path: "/srv/a" },
      { allBranches: "no", path: "/srv/b" },
      { includeMergeCommits: "yes", path: "/srv/c" },
      { author: ["Bob", false], path: "/srv/d" },
    ],
  });

  for (const expected of [
    `allBranches must be true or false, got "false"`,
    "defaultAuthor[1] must be a string, got 7",
    "includeMergeCommits must be true or false, got 1",
    "redactEmails must be true or false, got null",
    "repositories[0].author must be a string or an array of strings, got 3",
    `repositories[1].allBranches must be true or false, got "no"`,
    `repositories[2].includeMergeCommits must be true or false, got "yes"`,
    "repositories[3].author[1] must be a string, got false",
  ]) {
    assert.ok(message.includes(`\n  - ${expected}`), expected);
  }
});

test("validateConfig lists every problem in one error", () => {
  const message = failure({
    defaultDays: "seven",
    repositories: [123, { name: "x" }],
  });

  assert.equal(message.split("\n").length, 4);
  assert.ok(message.startsWith(`Invalid config file ${CONFIG_PATH}\n`));
});

test("validateConfig warns about unknown keys and drops them", () => {
  const { config, warnings } = validateConfig(
    {
      allBranch: false,
      repositories: [
        "/srv/app",
        { allBranch: true, path: "/srv/api", nmae: "api" },
      ],
    },
    CONFIG_PATH,
  );

  assert.deepEqual(warnings, [
    `Warning: config file ${CONFIG_PATH}: unknown key "allBranch" is ignored`,
    `Warning: config file ${CONFIG_PATH}: unknown key "repositories[1].allBranch" is ignored`,
    `Warning: config file ${CONFIG_PATH}: unknown key "repositories[1].nmae" is ignored`,
  ]);

  assert.deepEqual(config, {
    repositories: ["/srv/app", { path: "/srv/api" }],
  });
});

test("validateConfig fails for repositories with the same name", () => {
  assert.equal(
    failure({
      repositories: ["/work/app", "/srv/api", "/home/me/app"],
    }),
    `Invalid config file ${CONFIG_PATH}\n  - repositories[2] and repositories[0] are both named "app". Set a unique "name" on one of them.`,
  );
});

test("validateConfig compares explicit names and directory names", () => {
  assert.match(
    failure({
      repositories: ["/srv/api", { name: "api", path: "/work/backend" }],
    }),
    /repositories\[1\] and repositories\[0\] are both named "api"/,
  );
});

test("validateConfig accepts an explicit name that tells two paths apart", () => {
  const { config } = validateConfig(
    {
      repositories: [
        "/work/app",
        { name: "app-personal", path: "/home/me/app" },
      ],
    },
    CONFIG_PATH,
  );

  assert.equal(config.repositories.length, 2);
});
