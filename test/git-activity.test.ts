import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertRangeOrder,
  fenceCodeBlock,
  parseDate,
} from "../scripts/git-activity";

test("date-only since is local midnight", () => {
  assert.equal(
    parseDate("2026-05-20", "since").getTime(),
    new Date(2026, 4, 20).getTime(),
  );
});

test("date-only until includes the given day", () => {
  assert.equal(
    parseDate("2026-05-27", "until", { endOfDay: true }).getTime(),
    new Date(2026, 4, 28).getTime(),
  );
});

test("date-only until rolls over month and year ends", () => {
  assert.equal(
    parseDate("2026-12-31", "until", { endOfDay: true }).getTime(),
    new Date(2027, 0, 1).getTime(),
  );
});

test("full ISO input with an offset keeps its instant", () => {
  const value = "2026-05-20T00:00:00+03:00";

  assert.equal(parseDate(value, "since").getTime(), Date.parse(value));
  assert.equal(
    parseDate(value, "until", { endOfDay: true }).getTime(),
    Date.parse(value),
  );
});

test("local date-time without an offset is local", () => {
  assert.equal(
    parseDate("2026-05-20T00:00", "since").getTime(),
    new Date(2026, 4, 20).getTime(),
  );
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

test("fenceCodeBlock uses four backticks by default", () => {
  assert.deepEqual(fenceCodeBlock(["- a"]), ["````", "- a", "````"]);
});

test("fenceCodeBlock outgrows backtick runs in the text", () => {
  const lines = ["- 2026-05-20 abc # heading ``` and ````` more"];
  const [open, , close] = fenceCodeBlock(lines);

  assert.equal(open, "``````");
  assert.equal(close, open);
});
