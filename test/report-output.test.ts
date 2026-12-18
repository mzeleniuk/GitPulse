import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, mock, test } from "node:test";

import {
  clipboardCommands,
  copyToClipboard,
  deliverReport,
  resolveOutputPath,
  writeReportFile,
  type ClipboardCommand,
} from "../scripts/report-output.ts";
import { createTempDir } from "./helpers/git-repo.ts";

// A clipboard tool that writes what it reads from stdin to a file. It runs the
// current Node binary, so it works on every platform.
function fakeTool(outFile: string, overrides: Partial<ClipboardCommand> = {}): ClipboardCommand {
  return {
    args: ["-e", "require('node:fs').writeFileSync(process.argv[1], require('node:fs').readFileSync(0))", outFile],
    command: process.execPath,
    ...overrides,
  };
}

const MISSING: ClipboardCommand = { args: [], command: "gitpulse-no-such-clipboard-tool" };

describe("resolveOutputPath", () => {
  const now = new Date(2026, 4, 7, 23, 30);

  test("replaces every {date} with the local date", () => {
    assert.equal(
      resolveOutputPath("/srv/reports/{date}/week-{date}.md", now),
      path.resolve("/srv/reports/2026-05-07/week-2026-05-07.md"),
    );
  });

  test("leaves other braces as they are", () => {
    assert.equal(resolveOutputPath("/srv/{week}.md", now), path.resolve("/srv/{week}.md"));
  });

  test("expands ~ and resolves a relative path against the working directory", () => {
    assert.equal(resolveOutputPath("~/reports/{date}.md", now), path.join(os.homedir(), "reports", "2026-05-07.md"));
    assert.equal(resolveOutputPath("reports/out.md", now), path.resolve("reports/out.md"));
  });

  test("rejects an empty path", () => {
    assert.throws(() => resolveOutputPath("", now), { message: "--output needs a file path" });
    assert.throws(() => resolveOutputPath("  ", now), { message: "--output needs a file path" });
  });
});

describe("writeReportFile", () => {
  test("creates missing parent directories and ends the file with a newline", () => {
    const file = path.join(createTempDir(), "a", "b", "report.md");

    writeReportFile(file, "# Report");

    assert.equal(readFileSync(file, "utf8"), "# Report\n");
  });

  test("replaces an existing file", () => {
    const file = path.join(createTempDir(), "report.md");

    writeFileSync(file, "old content that is longer");
    writeReportFile(file, "new");

    assert.equal(readFileSync(file, "utf8"), "new\n");
  });

  test("fails with the path when a parent is a file", () => {
    const parent = path.join(createTempDir(), "file");
    const file = path.join(parent, "report.md");

    writeFileSync(parent, "");

    assert.throws(() => writeReportFile(file, "x"), {
      message: new RegExp(`^Cannot write the report to ${file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}: `),
    });
  });
});

describe("clipboardCommands", () => {
  test("macOS uses pbcopy", () => {
    assert.deepEqual(clipboardCommands("darwin", {}), [{ args: [], command: "pbcopy" }]);
  });

  test("Windows uses clip and sends UTF-16", () => {
    assert.deepEqual(clipboardCommands("win32", {}), [{ args: [], command: "clip", utf16: true }]);
  });

  test("Linux tries wl-copy first in a Wayland session and xclip first otherwise", () => {
    const wayland = clipboardCommands("linux", { WAYLAND_DISPLAY: "wayland-0" });
    const x11 = clipboardCommands("linux", {});

    assert.deepEqual(
      wayland.map(({ command }) => command),
      ["wl-copy", "xclip"],
    );

    assert.deepEqual(
      x11.map(({ command }) => command),
      ["xclip", "wl-copy"],
    );

    assert.deepEqual(x11[0]?.args, ["-selection", "clipboard"]);
  });
});

describe("copyToClipboard", () => {
  test("pipes the text to the tool and returns its name", async () => {
    const out = path.join(createTempDir(), "clip.txt");
    const text = "# Git activity\n\nRange: a → b — ünïcode";

    assert.equal(await copyToClipboard(text, [fakeTool(out)]), process.execPath);
    assert.equal(readFileSync(out, "utf8"), text);
  });

  test("sends UTF-16 with a byte order mark when the tool needs it", async () => {
    const out = path.join(createTempDir(), "clip.bin");
    const text = "café → ok";

    await copyToClipboard(text, [fakeTool(out, { utf16: true })]);

    const bytes = readFileSync(out);

    assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe]);
    assert.equal(bytes.subarray(2).toString("utf16le"), text);
  });

  test("skips a tool that is not installed and uses the next one", async () => {
    const out = path.join(createTempDir(), "clip.txt");

    assert.equal(await copyToClipboard("text", [MISSING, fakeTool(out)]), process.execPath);
    assert.equal(readFileSync(out, "utf8"), "text");
  });

  test("fails with an install hint when no tool is installed", async () => {
    await assert.rejects(copyToClipboard("text", [MISSING, { ...MISSING, command: "gitpulse-other-tool" }]), {
      message:
        "Cannot copy the report to the clipboard because no clipboard tool is installed. Install gitpulse-no-such-clipboard-tool or gitpulse-other-tool.",
    });
  });

  test("moves on from a tool that fails and reports it when none works", async () => {
    const failing: ClipboardCommand = { args: ["-e", "process.exit(3)"], command: process.execPath };
    const out = path.join(createTempDir(), "clip.txt");

    assert.equal(await copyToClipboard("text", [failing, fakeTool(out)]), process.execPath);

    await assert.rejects(copyToClipboard("text", [failing, MISSING]), {
      message: `Cannot copy the report to the clipboard: ${process.execPath} exited with code 3`,
    });
  });
});

describe("deliverReport", () => {
  test("prints the report to stdout without --output", async () => {
    const log = mock.method(console, "log", () => {});
    const error = mock.method(console, "error", () => {});

    try {
      await deliverReport("the report", { copy: false });

      assert.deepEqual(
        log.mock.calls.map((call) => call.arguments),
        [["the report"]],
      );

      assert.equal(error.mock.callCount(), 0);
    } finally {
      log.mock.restore();
      error.mock.restore();
    }
  });

  test("prints nothing when the report is already on stdout", async () => {
    const log = mock.method(console, "log", () => {});
    const error = mock.method(console, "error", () => {});

    try {
      await deliverReport("the report", { copy: false, printed: true });

      assert.equal(log.mock.callCount(), 0);
      assert.equal(error.mock.callCount(), 0);
    } finally {
      log.mock.restore();
      error.mock.restore();
    }
  });

  test("writes the file instead of printing and confirms on stderr", async () => {
    const file = path.join(createTempDir(), "out", "report.md");
    const log = mock.method(console, "log", () => {});
    const error = mock.method(console, "error", () => {});

    try {
      await deliverReport("the report", { copy: false, outputPath: file });

      assert.equal(log.mock.callCount(), 0);
      assert.equal(readFileSync(file, "utf8"), "the report\n");

      assert.deepEqual(
        error.mock.calls.map((call) => call.arguments),
        [[`Wrote the report to ${file}`]],
      );
    } finally {
      log.mock.restore();
      error.mock.restore();
    }
  });
});
