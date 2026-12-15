import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import {
  assertRangeOrder,
  fenceCodeBlock,
  formatLocalDate,
  LLM_DATA_NOTICE,
  LLM_INSTRUCTION,
  parseDate,
  parseMonth,
  resolveInstruction,
  resolvePeriod,
} from "../scripts/git-activity.ts";
import type { WeekStart } from "../scripts/types.ts";
import { createTempDir } from "./helpers/git-repo.ts";

test("date-only since is local midnight", () => {
  assert.equal(parseDate("2026-05-20", "since").getTime(), new Date(2026, 4, 20).getTime());
});

test("date-only until includes the given day", () => {
  assert.equal(parseDate("2026-05-27", "until", { endOfDay: true }).getTime(), new Date(2026, 4, 28).getTime());
});

test("date-only until rolls over month and year ends", () => {
  assert.equal(parseDate("2026-12-31", "until", { endOfDay: true }).getTime(), new Date(2027, 0, 1).getTime());
});

test("full ISO input with an offset keeps its instant", () => {
  const value = "2026-05-20T00:00:00+03:00";

  assert.equal(parseDate(value, "since").getTime(), Date.parse(value));
  assert.equal(parseDate(value, "until", { endOfDay: true }).getTime(), Date.parse(value));
});

test("local date-time without an offset is local", () => {
  assert.equal(parseDate("2026-05-20T00:00", "since").getTime(), new Date(2026, 4, 20).getTime());
});

test("rejects impossible and malformed dates", () => {
  assert.throws(() => parseDate("2026-02-30", "since"), /Invalid since date/);
  assert.throws(() => parseDate("nope", "until"), /Invalid until date/);
});

test("since must be before until", () => {
  const since = parseDate("2026-05-27", "since");
  const until = parseDate("2026-05-20", "until", { endOfDay: true });

  assert.throws(() => assertRangeOrder(since, until), /must be before/);
  assert.throws(() => assertRangeOrder(since, since), /must be before/);
  assert.doesNotThrow(() => assertRangeOrder(until, since));
});

test("a month runs from local midnight on its first day to the first day of the next month", () => {
  const { since, until } = parseMonth("2026-07");

  assert.equal(since.getTime(), new Date(2026, 6, 1).getTime());
  assert.equal(until.getTime(), new Date(2026, 7, 1).getTime());
});

test("December ends on the first day of the next year", () => {
  assert.equal(parseMonth("2026-12").until.getTime(), new Date(2027, 0, 1).getTime());
});

test("February in a leap year ends on 1 March", () => {
  assert.equal(parseMonth("2028-02").until.getTime(), new Date(2028, 2, 1).getTime());
});

test("rejects a month that is not YYYY-MM", () => {
  for (const value of ["", "2026", "2026-7", "2026-00", "2026-13", "2026-07-01", "0050-01", "July 2026"]) {
    assert.throws(() => parseMonth(value), /Invalid --month value/, value);
  }
});

// 2026-03-04 is a Wednesday, 2026-03-02 a Monday and 2026-03-01 a Sunday.
describe("resolvePeriod", () => {
  function period(name: string, reference: Date, weekStartsOn?: WeekStart) {
    const { since, until } = resolvePeriod(name, reference, weekStartsOn);
    return { since: since.getTime(), until: until.getTime() };
  }

  const WEDNESDAY = new Date(2026, 2, 4, 12, 30);

  test("today starts at local midnight and ends at the reference date", () => {
    assert.deepEqual(period("today", WEDNESDAY), { since: new Date(2026, 2, 4).getTime(), until: WEDNESDAY.getTime() });
  });

  test("yesterday is the whole previous day, also across a month boundary", () => {
    assert.deepEqual(period("yesterday", WEDNESDAY), {
      since: new Date(2026, 2, 3).getTime(),
      until: new Date(2026, 2, 4).getTime(),
    });

    assert.deepEqual(period("yesterday", new Date(2026, 2, 1, 8)), {
      since: new Date(2026, 1, 28).getTime(),
      until: new Date(2026, 2, 1).getTime(),
    });
  });

  test("this-week starts on Monday by default and ends at the reference date", () => {
    assert.deepEqual(period("this-week", WEDNESDAY), {
      since: new Date(2026, 2, 2).getTime(),
      until: WEDNESDAY.getTime(),
    });
  });

  test("last-week is the previous Monday to Sunday, across a month boundary", () => {
    assert.deepEqual(period("last-week", WEDNESDAY), {
      since: new Date(2026, 1, 23).getTime(),
      until: new Date(2026, 2, 2).getTime(),
    });
  });

  test("on a Monday, this-week starts today and last-week ends today", () => {
    const monday = new Date(2026, 2, 2, 9);

    assert.deepEqual(period("this-week", monday), { since: new Date(2026, 2, 2).getTime(), until: monday.getTime() });

    assert.deepEqual(period("last-week", monday), {
      since: new Date(2026, 1, 23).getTime(),
      until: new Date(2026, 2, 2).getTime(),
    });
  });

  test("on a Sunday, the week is still the one that started on Monday", () => {
    const sunday = new Date(2026, 2, 1, 18);

    assert.deepEqual(period("this-week", sunday), { since: new Date(2026, 1, 23).getTime(), until: sunday.getTime() });

    assert.deepEqual(period("last-week", sunday), {
      since: new Date(2026, 1, 16).getTime(),
      until: new Date(2026, 1, 23).getTime(),
    });
  });

  test("a week that crosses a year boundary starts in the old year", () => {
    const friday = new Date(2027, 0, 1, 10);

    assert.deepEqual(period("this-week", friday), { since: new Date(2026, 11, 28).getTime(), until: friday.getTime() });

    assert.deepEqual(period("last-week", friday), {
      since: new Date(2026, 11, 21).getTime(),
      until: new Date(2026, 11, 28).getTime(),
    });
  });

  test("weekStartsOn moves the week boundaries", () => {
    assert.deepEqual(period("this-week", WEDNESDAY, "sunday"), {
      since: new Date(2026, 2, 1).getTime(),
      until: WEDNESDAY.getTime(),
    });

    assert.deepEqual(period("last-week", WEDNESDAY, "sunday"), {
      since: new Date(2026, 1, 22).getTime(),
      until: new Date(2026, 2, 1).getTime(),
    });

    assert.deepEqual(period("last-week", new Date(2026, 2, 4, 12), "wednesday"), {
      since: new Date(2026, 1, 25).getTime(),
      until: new Date(2026, 2, 4).getTime(),
    });
  });

  test("this-month starts on the first day and ends at the reference date", () => {
    assert.deepEqual(period("this-month", WEDNESDAY), {
      since: new Date(2026, 2, 1).getTime(),
      until: WEDNESDAY.getTime(),
    });
  });

  test("last-month is the whole previous month", () => {
    assert.deepEqual(period("last-month", WEDNESDAY), {
      since: new Date(2026, 1, 1).getTime(),
      until: new Date(2026, 2, 1).getTime(),
    });
  });

  test("last-month in January is December of the year before", () => {
    assert.deepEqual(period("last-month", new Date(2026, 0, 15)), {
      since: new Date(2025, 11, 1).getTime(),
      until: new Date(2026, 0, 1).getTime(),
    });
  });

  test("rejects an unknown name and lists the valid ones", () => {
    assert.throws(
      () => resolvePeriod("last-year", WEDNESDAY),
      /Invalid --period value: last-year\. Use one of today, yesterday, this-week, last-week, this-month, last-month\./,
    );
  });
});

test("fenceCodeBlock uses four backticks by default", () => {
  assert.deepEqual(fenceCodeBlock(["- a"]), ["````", "- a", "````"]);
});

test("fenceCodeBlock outgrows backtick runs in the text", () => {
  const lines = ["- 2026-05-20 abc # heading ``` and ````` more"];
  const [open, , close] = fenceCodeBlock(lines);

  assert.equal(open, "``````");
  assert.equal(close, open);
});

test("formatLocalDate pads the month and day and uses local time", () => {
  assert.equal(formatLocalDate(new Date(2026, 0, 5, 23, 59, 59)), "2026-01-05");
  assert.equal(formatLocalDate(new Date(2026, 11, 31, 0, 0, 0)), "2026-12-31");
});

function promptFile(content: string): string {
  const file = path.join(createTempDir(), "prompt.txt");

  writeFileSync(file, content);
  return file;
}

const CONFIG = { repositories: [] };

test("the instruction is the built-in text without a prompt option or config key", () => {
  assert.equal(resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: undefined }), LLM_INSTRUCTION);
  assert.equal(resolveInstruction({ config: CONFIG, prompt: true, promptFile: undefined }), LLM_INSTRUCTION);
});

test("--no-prompt removes the instruction", () => {
  assert.equal(resolveInstruction({ config: CONFIG, prompt: false, promptFile: undefined }), null);
  assert.equal(
    resolveInstruction({ config: { ...CONFIG, prompt: "Custom" }, prompt: false, promptFile: undefined }),
    null,
  );
});

test("the config prompt replaces the task and keeps the data notice", () => {
  assert.equal(
    resolveInstruction({
      config: { ...CONFIG, prompt: "  Write a haiku.\n" },
      prompt: undefined,
      promptFile: undefined,
    }),
    `Write a haiku.\n\n${LLM_DATA_NOTICE}`,
  );
});

test("--prompt-file replaces the task and wins over the config prompt", () => {
  const file = promptFile("\nList the risks.\nBe brief.\n\n");

  assert.equal(
    resolveInstruction({ config: { ...CONFIG, prompt: "Config text" }, prompt: undefined, promptFile: file }),
    `List the risks.\nBe brief.\n\n${LLM_DATA_NOTICE}`,
  );
});

test("--prompt-file fails for a missing or empty file and names the path", () => {
  const missing = path.join(createTempDir(), "missing.txt");
  const empty = promptFile("  \n");

  assert.throws(() => resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: missing }), {
    message: `Prompt file not found: ${missing}`,
  });

  assert.throws(() => resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: empty }), {
    message: `Prompt file is empty: ${empty}`,
  });
});

test("--no-prompt conflicts with --prompt-file", () => {
  assert.throws(
    () => resolveInstruction({ config: CONFIG, prompt: false, promptFile: promptFile("Text") }),
    /Conflicting options for the prompt: --no-prompt and --prompt-file/,
  );
});
