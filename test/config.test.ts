import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, mock, test } from "node:test";

import { loadConfig, validateConfig } from "../scripts/config.ts";
import { createTempDir } from "./helpers/git-repo.ts";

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
      assert.ok(error.message.startsWith(`Invalid JSON in config file ${configPath}: `));
      assert.ok(error.cause instanceof SyntaxError);
      return true;
    },
  );
});

test("loadConfig names the file when the config is invalid", () => {
  const configPath = writeConfigFile(`{"repositories": [123]}`);

  assert.throws(() => loadConfig(configPath), {
    message: `Invalid config file ${configPath}\n  - repositories[0] must be a path string, or an object with a "path" or a "scan" key, got 123`,
  });
});

test("loadConfig prints a warning to stderr for an unknown key", () => {
  const configPath = writeConfigFile(`{"allBranch": false, "repositories": ["/srv/app"]}`);
  const error = mock.method(console, "error", () => {});

  try {
    assert.deepEqual(loadConfig(configPath), { repositories: ["/srv/app"] });

    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [[`Warning: config file ${configPath}: unknown key "allBranch" is ignored`]],
    );
  } finally {
    error.mock.restore();
  }
});

test("validateConfig accepts every documented key", () => {
  const raw = {
    allBranches: false,
    concurrency: 2,
    defaultAuthor: ["Ann <ann@example.com>", "Bob"],
    defaultDays: 14,
    includeMergeCommits: true,
    prompt: "Write a short status update.",
    redactEmails: true,
    summaryModel: "claude-opus-5-5",
    repositories: [
      "~/code/app",
      {
        allBranches: true,
        author: "ann@example.com",
        includeMergeCommits: false,
        name: "shared",
        path: "~/work/components",
        webUrlTemplate: "https://git.example.com/{path}/commit/{hash}",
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
    readFileSync(path.resolve(import.meta.dirname, "..", "git-pulse.config.example.json"), "utf8"),
  );

  assert.deepEqual(validateConfig(raw, CONFIG_PATH).warnings, []);
});

test("validateConfig rejects a concurrency that is not a whole number of 1 or more", () => {
  for (const [concurrency, got] of [
    [0, "0"],
    [1.5, "1.5"],
    ["4", `"4"`],
  ] as const) {
    assert.match(
      failure({ concurrency, repositories: ["/srv/app"] }),
      new RegExp(`concurrency must be a whole number of 1 or more, got ${got}`),
    );
  }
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
  assert.equal(failure({}), `Invalid config file ${CONFIG_PATH}\n  - repositories must be an array of repositories`);
  assert.match(failure({ repositories: "app" }), /\n {2}- repositories must be an array of repositories, got "app"/);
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
    repositories: ["/srv/app", { path: "/srv/api" }, { name: "x" }, { path: 5 }],
  });

  assert.ok(message.includes("\n  - repositories[2].path must be a non-empty string\n"));
  assert.ok(message.includes("\n  - repositories[3].path must be a non-empty string, got 5"));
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

test("validateConfig names prompt when it is not a non-empty string", () => {
  for (const [value, got] of [
    ["", `""`],
    ["  ", `"  "`],
    [7, "7"],
    [null, "null"],
    [["a"], "an array"],
  ] as const) {
    assert.equal(
      failure({ prompt: value, repositories: ["/srv/app"] }),
      `Invalid config file ${CONFIG_PATH}\n  - prompt must be a non-empty string, got ${got}`,
    );
  }
});

test("validateConfig names summaryModel when it is not a non-empty string", () => {
  for (const [value, got] of [
    ["", `""`],
    ["  ", `"  "`],
    [7, "7"],
    [null, "null"],
  ] as const) {
    assert.equal(
      failure({ repositories: ["/srv/app"], summaryModel: value }),
      `Invalid config file ${CONFIG_PATH}\n  - summaryModel must be a non-empty model name, got ${got}`,
    );
  }
});

test("validateConfig trims summaryModel", () => {
  const { config, warnings } = validateConfig(
    { repositories: ["/srv/app"], summaryModel: " claude-haiku-5-5 " },
    CONFIG_PATH,
  );

  assert.equal(config.summaryModel, "claude-haiku-5-5");
  assert.deepEqual(warnings, []);
});

test("validateConfig accepts a fractional defaultDays above 1", () => {
  const { config } = validateConfig({ defaultDays: 1.5, repositories: ["/srv/app"] }, CONFIG_PATH);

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

describe("webUrlTemplate", () => {
  function templateFailure(webUrlTemplate: unknown): string {
    return failure({ repositories: ["/srv/app", { path: "/srv/api", webUrlTemplate }] });
  }

  test("is accepted with {hash} alone or with {path}", () => {
    for (const webUrlTemplate of [
      "https://git.example.com/api/commit/{hash}",
      "http://git.example.com/{path}/commit/{hash}",
      "https://git.example.com/{path}/-/commit/{hash}?w=1",
    ]) {
      const { config, warnings } = validateConfig(
        { repositories: [{ path: "/srv/api", webUrlTemplate }] },
        CONFIG_PATH,
      );

      assert.deepEqual(config.repositories, [{ path: "/srv/api", webUrlTemplate }]);
      assert.deepEqual(warnings, []);
    }
  });

  test("must be a non-empty string", () => {
    for (const [value, got] of [
      [5, "5"],
      [null, "null"],
      ["", `""`],
      ["  ", `"  "`],
    ] as const) {
      assert.equal(
        templateFailure(value),
        `Invalid config file ${CONFIG_PATH}\n  - repositories[1].webUrlTemplate must be a non-empty string, got ${got}`,
      );
    }
  });

  test("must contain {hash}", () => {
    assert.equal(
      templateFailure("https://git.example.com/{path}"),
      `Invalid config file ${CONFIG_PATH}\n  - repositories[1].webUrlTemplate must contain {hash}, got "https://git.example.com/{path}"`,
    );
  });

  test("must start with http:// or https://", () => {
    assert.match(
      templateFailure("git.example.com/{path}/commit/{hash}"),
      /\n {2}- repositories\[1\]\.webUrlTemplate must start with http:\/\/ or https:\/\/, got /,
    );

    assert.match(templateFailure("javascript:alert({hash})"), /must start with http:\/\/ or https:\/\//);
  });

  test("rejects a placeholder with another name once", () => {
    const message = templateFailure("https://git.example.com/{host}/{host}/{path}/commit/{hash}/{branch}");

    assert.equal(message.match(/unknown placeholder \{host\}/g)?.length, 1);
    assert.ok(
      message.includes(
        "\n  - repositories[1].webUrlTemplate has the unknown placeholder {branch}. Use {hash} or {path}",
      ),
    );
  });

  test("is a repository key, not a top-level key", () => {
    const { warnings } = validateConfig(
      { repositories: ["/srv/app"], webUrlTemplate: "https://x/{hash}" },
      CONFIG_PATH,
    );

    assert.deepEqual(warnings, [`Warning: config file ${CONFIG_PATH}: unknown key "webUrlTemplate" is ignored`]);
  });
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
      repositories: ["/srv/app", { allBranch: true, path: "/srv/api", nmae: "api" }],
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
      repositories: ["/work/app", { name: "app-personal", path: "/home/me/app" }],
    },
    CONFIG_PATH,
  );

  assert.equal(config.repositories.length, 2);
});

describe("attribution", () => {
  const attribution = {
    detectors: [
      { emailPattern: "bot-\\d+@example\\.com", modelPattern: "^Example (.+)$", name: "Example Tool" },
      { emailPattern: "ci@example\\.com", name: "CI" },
    ],
    modelAliases: { "Claude Opus 4.5 (1M context)": "Claude Opus 4.5" },
  };

  test("validateConfig accepts detectors and model aliases", () => {
    const { config, warnings } = validateConfig({ attribution, repositories: ["/srv/app"] }, CONFIG_PATH);

    assert.deepEqual(config.attribution, attribution);
    assert.deepEqual(warnings, []);
  });

  test("validateConfig accepts an empty attribution object", () => {
    const { config } = validateConfig({ attribution: {}, repositories: ["/srv/app"] }, CONFIG_PATH);
    assert.deepEqual(config.attribution, {});
  });

  test("validateConfig leaves attribution out when the config has none", () => {
    const { config } = validateConfig({ repositories: ["/srv/app"] }, CONFIG_PATH);
    assert.equal("attribution" in config, false);
  });

  test("validateConfig names attribution when it is not an object", () => {
    for (const [value, got] of [
      ["claude", `"claude"`],
      [[], "an array"],
      [null, "null"],
    ] as const) {
      assert.equal(
        failure({ attribution: value, repositories: ["/srv/app"] }),
        `Invalid config file ${CONFIG_PATH}\n  - attribution must be an object, got ${got}`,
      );
    }
  });

  test("validateConfig names detectors when it is not an array of objects", () => {
    const message = failure({
      attribution: { detectors: "claude" },
      repositories: ["/srv/app"],
    });

    assert.ok(message.includes(`\n  - attribution.detectors must be an array of detectors, got "claude"`));

    const entries = failure({
      attribution: { detectors: ["bot@example.com", null] },
      repositories: ["/srv/app"],
    });

    assert.ok(
      entries.includes(
        `\n  - attribution.detectors[0] must be an object with "name" and "emailPattern", got "bot@example.com"`,
      ),
    );
    assert.ok(
      entries.includes(`\n  - attribution.detectors[1] must be an object with "name" and "emailPattern", got null`),
    );
  });

  test("validateConfig requires a name and an email pattern for each detector", () => {
    const message = failure({
      attribution: { detectors: [{ emailPattern: "a@b\\.c" }, { name: "Tool" }, { emailPattern: "", name: " " }] },
      repositories: ["/srv/app"],
    });

    for (const expected of [
      "attribution.detectors[0].name must be a non-empty string",
      "attribution.detectors[1].emailPattern must be a non-empty regular expression",
      'attribution.detectors[2].name must be a non-empty string, got " "',
      `attribution.detectors[2].emailPattern must be a non-empty regular expression, got ""`,
    ]) {
      assert.ok(message.includes(`\n  - ${expected}`), expected);
    }
  });

  test("validateConfig names a pattern that is not a valid regular expression", () => {
    const message = failure({
      attribution: {
        detectors: [{ emailPattern: "(", modelPattern: "Claude (", name: "Tool" }],
      },
      repositories: ["/srv/app"],
    });

    assert.match(
      message,
      /\n {2}- attribution\.detectors\[0\]\.emailPattern is not a valid pattern: Invalid regular expression/,
    );
    assert.match(
      message,
      /\n {2}- attribution\.detectors\[0\]\.modelPattern is not a valid pattern: Invalid regular expression/,
    );
  });

  test("validateConfig requires a capture group in a model pattern", () => {
    assert.match(
      failure({
        attribution: { detectors: [{ emailPattern: "a@b\\.c", modelPattern: "Claude .+", name: "Tool" }] },
        repositories: ["/srv/app"],
      }),
      /\n {2}- attribution\.detectors\[0\]\.modelPattern is not a valid pattern: it has no capture group/,
    );
  });

  test("validateConfig names a model pattern of the wrong type", () => {
    assert.ok(
      failure({
        attribution: { detectors: [{ emailPattern: "a@b\\.c", modelPattern: 5, name: "Tool" }] },
        repositories: ["/srv/app"],
      }).includes("\n  - attribution.detectors[0].modelPattern must be a non-empty regular expression, got 5"),
    );
  });

  test("validateConfig names modelAliases when it is not a map of strings", () => {
    assert.ok(
      failure({ attribution: { modelAliases: ["a"] }, repositories: ["/srv/app"] }).includes(
        "\n  - attribution.modelAliases must be an object that maps a model name to the name to count it under, got an array",
      ),
    );

    const message = failure({
      attribution: { modelAliases: { "Claude Opus": 4, Other: "" } },
      repositories: ["/srv/app"],
    });

    assert.ok(message.includes(`\n  - attribution.modelAliases["Claude Opus"] must be a non-empty string, got 4`));
    assert.ok(message.includes(`\n  - attribution.modelAliases["Other"] must be a non-empty string, got ""`));
  });

  test("validateConfig warns about unknown attribution keys and drops them", () => {
    const { config, warnings } = validateConfig(
      {
        attribution: {
          detector: [],
          detectors: [{ emailPattern: "a@b\\.c", model: "x", name: "Tool" }],
        },
        repositories: ["/srv/app"],
      },
      CONFIG_PATH,
    );

    assert.deepEqual(warnings, [
      `Warning: config file ${CONFIG_PATH}: unknown key "attribution.detector" is ignored`,
      `Warning: config file ${CONFIG_PATH}: unknown key "attribution.detectors[0].model" is ignored`,
    ]);

    assert.deepEqual(config.attribution, { detectors: [{ emailPattern: "a@b\\.c", name: "Tool" }] });
  });
});

describe("weekStartsOn", () => {
  test("accepts each day of the week", () => {
    for (const weekStartsOn of ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]) {
      const { config, warnings } = validateConfig({ repositories: [], weekStartsOn }, CONFIG_PATH);

      assert.equal(config.weekStartsOn, weekStartsOn);
      assert.deepEqual(warnings, []);
    }
  });

  test("is left out when the config has none", () => {
    assert.equal("weekStartsOn" in validateConfig({ repositories: [] }, CONFIG_PATH).config, false);
  });

  test("names the key when the value is not a day name in lower case", () => {
    for (const [value, got] of [
      ["Monday", `"Monday"`],
      ["mon", `"mon"`],
      [1, "1"],
      [null, "null"],
    ] as const) {
      assert.ok(
        failure({ repositories: [], weekStartsOn: value }).includes(
          `\n  - weekStartsOn must be one of friday, monday, saturday, sunday, thursday, tuesday, wednesday, got ${got}`,
        ),
        String(value),
      );
    }
  });
});

describe("scan entries", () => {
  test("are accepted with every key and kept as written", () => {
    const raw = {
      repositories: ["/srv/app", { depth: 3, exclude: ["archive", "work/old"], scan: "~/code" }, { scan: "~/work" }],
    };

    assert.deepEqual(validateConfig(raw, CONFIG_PATH), { config: raw, warnings: [] });
  });

  test("require a non-empty scan directory", () => {
    assert.match(failure({ repositories: [{ scan: "" }] }), /- repositories\[0\]\.scan must be a non-empty string/);
    assert.match(
      failure({ repositories: [{ scan: 5, depth: 1 }] }),
      /- repositories\[0\]\.scan must be a non-empty string, got 5/,
    );
  });

  test("name a depth that is not a whole number of 1 or more", () => {
    for (const depth of [0, 1.5, -1, "2", null]) {
      assert.match(
        failure({ repositories: [{ scan: "~/code", depth }] }),
        /- repositories\[0\]\.depth must be a whole number of 1 or more, got /,
      );
    }
  });

  test("name an exclude that is not an array of non-empty strings", () => {
    assert.match(
      failure({ repositories: [{ scan: "~/code", exclude: "archive" }] }),
      /- repositories\[0\]\.exclude must be an array of directory names, got "archive"/,
    );

    const message = failure({ repositories: [{ scan: "~/code", exclude: ["ok", "", 7] }] });

    assert.match(message, /- repositories\[0\]\.exclude\[1\] must be a non-empty string/);
    assert.match(message, /- repositories\[0\]\.exclude\[2\] must be a non-empty string, got 7/);
    assert.doesNotMatch(message, /exclude\[0\]/);
  });

  test("warn about an unknown key and drop it", () => {
    const { config, warnings } = validateConfig(
      { repositories: [{ scan: "~/code", name: "code", path: "/srv/x" }] },
      CONFIG_PATH,
    );

    assert.deepEqual(config.repositories, [{ scan: "~/code" }]);
    assert.deepEqual(warnings, [
      `Warning: config file ${CONFIG_PATH}: unknown key "repositories[0].name" is ignored`,
      `Warning: config file ${CONFIG_PATH}: unknown key "repositories[0].path" is ignored`,
    ]);
  });

  test("do not count as a repository name", () => {
    assert.doesNotThrow(() =>
      validateConfig({ repositories: [{ scan: "~/code" }, { scan: "~/work" }, "~/code/app"] }, CONFIG_PATH),
    );
  });
});
