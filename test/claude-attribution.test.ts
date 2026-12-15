import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  aggregateRepoAttributionStats,
  aggregateTotalAttributionStats,
  buildAttributionRules,
  compileEmailPattern,
  compileModelPattern,
  parseAttribution,
} from "../scripts/claude-attribution.ts";
import type { AttributionConfig } from "../scripts/types.ts";
import { CLAUDE_CO_AUTHOR, coAuthored, makeCommit } from "./helpers/fixtures.ts";

const SONNET = "Claude Sonnet 4.5 <noreply@anthropic.com>";

const EXAMPLE_TOOL: AttributionConfig = {
  detectors: [{ emailPattern: "bot-\\d+@example\\.com", name: "Example Tool" }],
};

describe("parseAttribution", () => {
  test("no body means no attribution", () => {
    assert.equal(parseAttribution(undefined), null);
    assert.equal(parseAttribution(""), null);
    assert.equal(parseAttribution("   \n  "), null);
  });

  test("a body without a Co-Authored-By line has no attribution", () => {
    assert.equal(parseAttribution("Fix the parser\n\nDetails."), null);
  });

  test("a squash merge with text after the trailer is attributed", () => {
    const body = [
      "## Summary",
      "",
      "This PR removes the step so the metaData properties are used as provided.",
      "",
      "## Changes",
      "",
      "- Remove `PumpInternalData`.",
      "",
      "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>",
      "",
      "Related work items: #1234",
    ].join("\n");

    assert.deepEqual(parseAttribution(body), { model: "Claude Sonnet 5.5", tool: "Claude" });
  });

  test("a line in the middle of a paragraph is attributed", () => {
    assert.equal(
      parseAttribution(`Some details.\n${coAuthored(CLAUDE_CO_AUTHOR)}\nMore details.`)?.model,
      "Claude Opus 4.5",
    );
  });

  test("the key is case insensitive", () => {
    for (const key of ["co-authored-by", "CO-AUTHORED-BY", "Co-authored-by"]) {
      assert.equal(parseAttribution(`${key}: ${CLAUDE_CO_AUTHOR}`)?.tool, "Claude", key);
    }
  });

  test("lines with Windows line endings are attributed", () => {
    assert.equal(
      parseAttribution(`Subject\r\n\r\n${coAuthored(CLAUDE_CO_AUTHOR)}\r\nRelated: #1\r\n`)?.model,
      "Claude Opus 4.5",
    );
  });

  test("a mention that does not start the line is not attribution", () => {
    for (const body of [
      `See Co-Authored-By: ${CLAUDE_CO_AUTHOR} in the docs.`,
      `> Co-Authored-By: ${CLAUDE_CO_AUTHOR}`,
      `  Co-Authored-By: ${CLAUDE_CO_AUTHOR}`,
      `Not-Co-Authored-By: ${CLAUDE_CO_AUTHOR}`,
    ]) {
      assert.equal(parseAttribution(body), null, body);
    }
  });

  test("a Claude co-author gives the tool and the model name", () => {
    assert.deepEqual(parseAttribution(coAuthored(CLAUDE_CO_AUTHOR)), {
      model: "Claude Opus 4.5",
      tool: "Claude",
    });
  });

  test("the model name keeps text in parentheses", () => {
    assert.deepEqual(parseAttribution(coAuthored("Claude Opus 4.5 (1M context) <noreply@anthropic.com>")), {
      model: "Claude Opus 4.5 (1M context)",
      tool: "Claude",
    });
  });

  test("the email is case insensitive", () => {
    assert.deepEqual(parseAttribution(coAuthored("Claude Haiku <NoReply@Anthropic.COM>")), {
      model: "Claude Haiku",
      tool: "Claude",
    });
  });

  test("another email is not attribution", () => {
    for (const value of [
      "Ann <ann@example.com>",
      "Claude <noreply@anthropic.example.com>",
      "Claude <noreply@anthropic.com.example>",
      "Claude <bot-noreply@anthropic.com>",
      "Claude <noreply@anthropicXcom>",
    ]) {
      assert.equal(parseAttribution(coAuthored(value)), null, value);
    }
  });

  test("a value without an angle-bracketed email is not attribution", () => {
    assert.equal(parseAttribution(coAuthored("noreply@anthropic.com")), null);
    assert.equal(parseAttribution(coAuthored("Claude")), null);
    assert.equal(parseAttribution(coAuthored("Claude <noreply@anthropic.com> extra")), null);
  });

  test("a Claude co-author after other co-authors is found", () => {
    assert.deepEqual(parseAttribution(coAuthored("Ann <ann@example.com>", "Bob <bob@example.com>", CLAUDE_CO_AUTHOR)), {
      model: "Claude Opus 4.5",
      tool: "Claude",
    });
  });

  test("spaces around the value are ignored", () => {
    assert.deepEqual(parseAttribution(coAuthored("  Claude Opus  <noreply@anthropic.com>  ")), {
      model: "Claude Opus",
      tool: "Claude",
    });
  });

  test("the first matching co-author decides", () => {
    assert.equal(parseAttribution(coAuthored(CLAUDE_CO_AUTHOR, SONNET))?.model, "Claude Opus 4.5");
    assert.equal(parseAttribution(coAuthored(SONNET, CLAUDE_CO_AUTHOR))?.model, "Claude Sonnet 4.5");
  });

  test("a co-author without a name uses the tool name as the model", () => {
    assert.deepEqual(parseAttribution(coAuthored("<noreply@anthropic.com>")), { model: "Claude", tool: "Claude" });
  });

  describe("detectors from the config", () => {
    const rules = buildAttributionRules(EXAMPLE_TOOL);

    test("a configured detector gives its own tool", () => {
      assert.deepEqual(parseAttribution(coAuthored("Example Bot 3 <bot-42@example.com>"), rules), {
        model: "Example Bot 3",
        tool: "Example Tool",
      });
    });

    test("the email pattern is a regular expression for the whole address", () => {
      assert.equal(parseAttribution(coAuthored("Bot <bot-42@example.com.au>"), rules), null);
      assert.equal(parseAttribution(coAuthored("Bot <my-bot-42@example.com>"), rules), null);
      assert.equal(parseAttribution(coAuthored("Bot <bot-xx@example.com>"), rules), null);
      assert.equal(parseAttribution(coAuthored("Bot <bot-42@exampleXcom>"), rules), null);
    });

    test("the built-in Claude detector still works", () => {
      assert.equal(parseAttribution(coAuthored(CLAUDE_CO_AUTHOR), rules)?.tool, "Claude");
    });

    test("the model pattern takes the first capture group of the display name", () => {
      const withModel = buildAttributionRules({
        detectors: [{ emailPattern: "tool@example\\.com", modelPattern: "^Tool \\((.+)\\)$", name: "Tool" }],
      });

      assert.deepEqual(parseAttribution(coAuthored("Tool (model-7) <tool@example.com>"), withModel), {
        model: "model-7",
        tool: "Tool",
      });
    });

    test("a display name that the model pattern does not match is the model", () => {
      const withModel = buildAttributionRules({
        detectors: [{ emailPattern: "tool@example\\.com", modelPattern: "^Tool \\((.+)\\)$", name: "Tool" }],
      });

      assert.equal(parseAttribution(coAuthored("Other name <tool@example.com>"), withModel)?.model, "Other name");
    });

    test("a configured detector comes before the built-in one for the same email", () => {
      const claudeRule = buildAttributionRules({
        detectors: [{ emailPattern: "noreply@anthropic\\.com", modelPattern: "^Claude (.+)$", name: "Claude" }],
      });

      assert.deepEqual(parseAttribution(coAuthored(CLAUDE_CO_AUTHOR), claudeRule), {
        model: "Opus 4.5",
        tool: "Claude",
      });
    });

    test("two detectors with the same name give one tool", () => {
      const twoEmails = buildAttributionRules({
        detectors: [
          { emailPattern: "a@example\\.com", name: "Tool" },
          { emailPattern: "b@example\\.com", name: "Tool" },
        ],
      });

      assert.equal(parseAttribution(coAuthored("X <a@example.com>"), twoEmails)?.tool, "Tool");
      assert.equal(parseAttribution(coAuthored("X <b@example.com>"), twoEmails)?.tool, "Tool");
    });
  });

  describe("model aliases", () => {
    const rules = buildAttributionRules({
      modelAliases: {
        "Claude Opus 4.5 (1M context)": "Claude Opus 4.5",
        "Claude Opus 4.5": "Claude Opus",
      },
    });

    test("an alias replaces the model name", () => {
      assert.equal(
        parseAttribution(coAuthored("Claude Opus 4.5 (1M context) <noreply@anthropic.com>"), rules)?.model,
        "Claude Opus 4.5",
      );
    });

    test("an alias is applied once, not followed", () => {
      assert.equal(parseAttribution(coAuthored(CLAUDE_CO_AUTHOR), rules)?.model, "Claude Opus");
    });

    test("a model without an alias keeps its name", () => {
      assert.equal(parseAttribution(coAuthored(SONNET), rules)?.model, "Claude Sonnet 4.5");
    });

    test("a model named like an object property is not an alias", () => {
      assert.equal(parseAttribution(coAuthored("constructor <noreply@anthropic.com>"), rules)?.model, "constructor");
    });
  });
});

describe("pattern compilation", () => {
  test("an email pattern must match the whole address", () => {
    const pattern = compileEmailPattern("a@b\\.c");

    assert.equal(pattern.test("a@b.c"), true);
    assert.equal(pattern.test("A@B.C"), true);
    assert.equal(pattern.test("xa@b.c"), false);
    assert.equal(pattern.test("a@b.cx"), false);
  });

  test("an email pattern with alternatives stays inside the anchors", () => {
    const pattern = compileEmailPattern("a@b\\.c|d@e\\.f");

    assert.equal(pattern.test("d@e.f"), true);
    assert.equal(pattern.test("xd@e.f"), false);
  });

  test("an invalid pattern throws", () => {
    assert.throws(() => compileEmailPattern("("), /Invalid regular expression/);
    assert.throws(() => compileModelPattern("("), /Invalid regular expression/);
  });

  test("a model pattern needs a capture group", () => {
    assert.throws(() => compileModelPattern("Claude .+"), /no capture group/);
    assert.ok(compileModelPattern("Claude (.+)") instanceof RegExp);
    assert.ok(compileModelPattern("(?<model>Claude .+)") instanceof RegExp);
  });
});

describe("aggregateRepoAttributionStats", () => {
  test("zero commits give zero totals and empty lists", () => {
    assert.deepEqual(aggregateRepoAttributionStats([]), {
      attributedCommits: 0,
      attributionRate: 0,
      byAuthor: [],
      byModel: [],
      byTool: [],
      totalCommits: 0,
    });
  });

  test("commits without a co-author count toward the total only", () => {
    const stats = aggregateRepoAttributionStats([makeCommit({ body: "Plain body" }), makeCommit()]);

    assert.equal(stats.totalCommits, 2);
    assert.equal(stats.attributedCommits, 0);
    assert.equal(stats.attributionRate, 0);
    assert.deepEqual(stats.byModel, []);
    assert.deepEqual(stats.byTool, []);
    assert.deepEqual(stats.byAuthor, [
      {
        attributed: 0,
        author: "Ann <ann@example.com>",
        percent: 0,
        total: 2,
      },
    ]);
  });

  test("a commit without a body has no attribution", () => {
    const { body: _body, ...commit } = makeCommit({ body: "x" });
    const stats = aggregateRepoAttributionStats([commit]);

    assert.equal(stats.attributedCommits, 0);
  });

  test("a co-author that no detector matches is not attribution", () => {
    const stats = aggregateRepoAttributionStats([makeCommit({ body: coAuthored("Bob <bob@example.com>") })]);

    assert.equal(stats.attributedCommits, 0);
    assert.deepEqual(stats.byTool, []);
  });

  test("mixed models are counted per model and share one total", () => {
    const stats = aggregateRepoAttributionStats([
      makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
      makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
      makeCommit({ body: coAuthored(SONNET) }),
      makeCommit(),
    ]);

    assert.equal(stats.totalCommits, 4);
    assert.equal(stats.attributedCommits, 3);
    assert.equal(stats.attributionRate, 75);

    assert.deepEqual(stats.byModel, [
      { count: 2, model: "Claude Opus 4.5", percentOfTotal: 50 },
      { count: 1, model: "Claude Sonnet 4.5", percentOfTotal: 25 },
    ]);

    assert.deepEqual(stats.byTool, [{ count: 3, percentOfTotal: 75, tool: "Claude" }]);
  });

  test("percentages round to one decimal place", () => {
    const stats = aggregateRepoAttributionStats([
      makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
      makeCommit(),
      makeCommit(),
    ]);

    assert.equal(stats.attributionRate, 33.3);
    assert.equal(stats.byModel[0]?.percentOfTotal, 33.3);
    assert.equal(stats.byTool[0]?.percentOfTotal, 33.3);
    assert.equal(stats.byAuthor[0]?.percent, 33.3);
  });

  test("models with the same count are sorted by name", () => {
    const stats = aggregateRepoAttributionStats([
      makeCommit({ body: coAuthored("Claude Sonnet <noreply@anthropic.com>") }),
      makeCommit({ body: coAuthored("Claude Haiku <noreply@anthropic.com>") }),
      makeCommit({ body: coAuthored("Claude Opus <noreply@anthropic.com>") }),
    ]);

    assert.deepEqual(
      stats.byModel.map((stat) => stat.model),
      ["Claude Haiku", "Claude Opus", "Claude Sonnet"],
    );
  });

  describe("with a configured tool", () => {
    const rules = buildAttributionRules(EXAMPLE_TOOL);
    const exampleCoAuthor = "Example Bot <bot-1@example.com>";

    test("each tool has its own count, sorted by count and then by name", () => {
      const stats = aggregateRepoAttributionStats(
        [
          makeCommit({ body: coAuthored(exampleCoAuthor) }),
          makeCommit({ body: coAuthored(exampleCoAuthor) }),
          makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
          makeCommit({ body: coAuthored(SONNET) }),
          makeCommit({ body: coAuthored("Example Bot <bot-2@example.com>") }),
          makeCommit(),
        ],
        { rules },
      );

      assert.equal(stats.totalCommits, 6);
      assert.equal(stats.attributedCommits, 5);

      assert.deepEqual(stats.byTool, [
        { count: 3, percentOfTotal: 50, tool: "Example Tool" },
        { count: 2, percentOfTotal: 33.3, tool: "Claude" },
      ]);
    });

    test("tools with the same count are sorted by name", () => {
      const stats = aggregateRepoAttributionStats(
        [makeCommit({ body: coAuthored(exampleCoAuthor) }), makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) })],
        { rules },
      );

      assert.deepEqual(
        stats.byTool.map((stat) => stat.tool),
        ["Claude", "Example Tool"],
      );
    });

    test("a commit with two tools counts once, for the first co-author", () => {
      const stats = aggregateRepoAttributionStats(
        [makeCommit({ body: coAuthored(exampleCoAuthor, CLAUDE_CO_AUTHOR) })],
        {
          rules,
        },
      );

      assert.equal(stats.attributedCommits, 1);
      assert.deepEqual(stats.byTool, [{ count: 1, percentOfTotal: 100, tool: "Example Tool" }]);
      assert.deepEqual(stats.byModel, [{ count: 1, model: "Example Bot", percentOfTotal: 100 }]);
    });

    test("the counts of byTool and byModel each add up to the attributed commits", () => {
      const stats = aggregateRepoAttributionStats(
        [
          makeCommit({ body: coAuthored(exampleCoAuthor) }),
          makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR, exampleCoAuthor) }),
          makeCommit({ body: coAuthored(SONNET) }),
          makeCommit(),
        ],
        { rules },
      );

      const sum = (counts: { count: number }[]) => counts.reduce((total, entry) => total + entry.count, 0);

      assert.equal(sum(stats.byTool), stats.attributedCommits);
      assert.equal(sum(stats.byModel), stats.attributedCommits);
    });

    test("model aliases group the models of a tool", () => {
      const grouped = buildAttributionRules({
        modelAliases: { "Claude Opus 4.5 (1M context)": "Claude Opus 4.5" },
      });

      const stats = aggregateRepoAttributionStats(
        [
          makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
          makeCommit({ body: coAuthored("Claude Opus 4.5 (1M context) <noreply@anthropic.com>") }),
        ],
        { rules: grouped },
      );

      assert.deepEqual(stats.byModel, [{ count: 2, model: "Claude Opus 4.5", percentOfTotal: 100 }]);
    });
  });

  test("authors are sorted by total, then by name and email", () => {
    const stats = aggregateRepoAttributionStats([
      makeCommit({ authorEmail: "zed@example.com", authorName: "Zed" }),
      makeCommit({ authorEmail: "bob@example.com", authorName: "Bob" }),
      makeCommit({ authorEmail: "ann@example.com", authorName: "Ann" }),
      makeCommit({ authorEmail: "cy@example.com", authorName: "Cy" }),
      makeCommit({ authorEmail: "cy@example.com", authorName: "Cy" }),
    ]);

    assert.deepEqual(
      stats.byAuthor.map((stat) => [stat.author, stat.total]),
      [
        ["Cy <cy@example.com>", 2],
        ["Ann <ann@example.com>", 1],
        ["Bob <bob@example.com>", 1],
        ["Zed <zed@example.com>", 1],
      ],
    );
  });

  test("each author has their own attributed count and rate", () => {
    const stats = aggregateRepoAttributionStats([
      makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR) }),
      makeCommit(),
      makeCommit({
        authorEmail: "bob@example.com",
        authorName: "Bob",
        body: coAuthored(CLAUDE_CO_AUTHOR),
      }),
    ]);

    assert.deepEqual(stats.byAuthor, [
      {
        attributed: 1,
        author: "Ann <ann@example.com>",
        percent: 50,
        total: 2,
      },
      {
        attributed: 1,
        author: "Bob <bob@example.com>",
        percent: 100,
        total: 1,
      },
    ]);
  });

  test("a commit without an email is grouped by name with an empty address", () => {
    const { authorEmail: _authorEmail, ...commit } = makeCommit();
    const stats = aggregateRepoAttributionStats([commit]);

    assert.equal(stats.byAuthor[0]?.author, "Ann <>");
  });
});

describe("aggregateTotalAttributionStats", () => {
  test("totals count the commits of every repository", () => {
    const stats = aggregateTotalAttributionStats([
      [makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR), hash: "a1" }), makeCommit({ hash: "a2" })],
      [
        makeCommit({
          authorEmail: "bob@example.com",
          authorName: "Bob",
          body: coAuthored(SONNET),
          hash: "b1",
        }),
      ],
    ]);

    assert.equal(stats.totalCommits, 3);
    assert.equal(stats.attributedCommits, 2);
    assert.equal(stats.attributionRate, 66.7);

    assert.deepEqual(stats.byModel, [
      { count: 1, model: "Claude Opus 4.5", percentOfTotal: 33.3 },
      { count: 1, model: "Claude Sonnet 4.5", percentOfTotal: 33.3 },
    ]);

    assert.deepEqual(stats.byTool, [{ count: 2, percentOfTotal: 66.7, tool: "Claude" }]);

    assert.deepEqual(
      stats.byAuthor.map((stat) => [stat.author, stat.attributed, stat.total]),
      [
        ["Ann <ann@example.com>", 1, 2],
        ["Bob <bob@example.com>", 1, 1],
      ],
    );
  });

  test("totals count a commit once when two repositories contain it", () => {
    const shared = makeCommit({ body: coAuthored(CLAUDE_CO_AUTHOR), hash: "shared" });

    const stats = aggregateTotalAttributionStats([
      [shared, makeCommit({ hash: "a1" })],
      [{ ...shared }, makeCommit({ hash: "b1" })],
    ]);

    assert.equal(stats.totalCommits, 3);
    assert.equal(stats.attributedCommits, 1);
    assert.equal(stats.byModel[0]?.count, 1);
    assert.equal(stats.byTool[0]?.count, 1);
  });

  test("totals use the rules they are given", () => {
    const stats = aggregateTotalAttributionStats(
      [[makeCommit({ body: coAuthored("Example Bot <bot-1@example.com>"), hash: "a1" })]],
      { rules: buildAttributionRules(EXAMPLE_TOOL) },
    );

    assert.deepEqual(stats.byTool, [{ count: 1, percentOfTotal: 100, tool: "Example Tool" }]);
  });

  test("totals without repositories or commits are zero", () => {
    const empty = {
      attributedCommits: 0,
      attributionRate: 0,
      byAuthor: [],
      byModel: [],
      byTool: [],
      totalCommits: 0,
    };

    assert.deepEqual(aggregateTotalAttributionStats([]), empty);
    assert.deepEqual(aggregateTotalAttributionStats([[], []]), empty);
  });

  test("totals keep authors with the same name apart before redaction", () => {
    const commits = [
      [makeCommit({ authorEmail: "ann@one.example", hash: "a1" })],
      [makeCommit({ authorEmail: "ann@two.example", hash: "b1" })],
    ];

    assert.deepEqual(
      aggregateTotalAttributionStats(commits, { redactEmails: true }).byAuthor.map((stat) => [stat.author, stat.total]),
      [
        ["Ann", 1],
        ["Ann", 1],
      ],
    );
  });
});
