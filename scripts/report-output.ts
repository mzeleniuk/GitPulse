import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { formatLocalDate } from "./dates.ts";
import { errorMessage, expandPath } from "./utils.ts";

export type ClipboardCommand = {
  args: string[];
  command: string;
  // clip.exe reads UTF-16 with a byte order mark. It garbles other text.
  utf16?: boolean;
};

// Replaces {date} with the local date of the run, as YYYY-MM-DD, and expands ~.
export function resolveOutputPath(template: string, now: Date): string {
  if (!template.trim()) {
    throw new Error("--output needs a file path");
  }

  return expandPath(template.replaceAll("{date}", formatLocalDate(now)));
}

export function writeReportFile(filePath: string, report: string): void {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${report}\n`);
  } catch (error) {
    throw new Error(`Cannot write the report to ${filePath}: ${errorMessage(error)}`, { cause: error });
  }
}

// The tools to try, in order. On Linux, a Wayland session tries wl-copy first
// and any other session tries xclip first.
export function clipboardCommands(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ClipboardCommand[] {
  if (platform === "darwin") {
    return [{ args: [], command: "pbcopy" }];
  }

  if (platform === "win32") {
    return [{ args: [], command: "clip", utf16: true }];
  }

  const wayland: ClipboardCommand = { args: [], command: "wl-copy" };
  const x11: ClipboardCommand = { args: ["-selection", "clipboard"], command: "xclip" };

  return env.WAYLAND_DISPLAY ? [wayland, x11] : [x11, wayland];
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function runClipboardCommand(candidate: ClipboardCommand, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // stdout and stderr are not pipes. wl-copy and xclip keep running in the
    // background to serve the clipboard, and an open pipe would keep this
    // process alive.
    const child = spawn(candidate.command, candidate.args, { stdio: ["pipe", "ignore", "inherit"] });

    child.once("error", reject);

    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${candidate.command} exited with ${code === null ? `signal ${signal}` : `code ${code}`}`));
      }
    });

    // A tool that exits before it reads everything closes the pipe. The exit
    // event reports that failure.
    child.stdin.on("error", () => {});
    child.stdin.end(candidate.utf16 ? Buffer.from(`\uFEFF${text}`, "utf16le") : text);
  });
}

// Copies the text with the first tool that works and returns its name. Fails
// with one message when no tool is installed or every tool fails.
export async function copyToClipboard(
  text: string,
  candidates: ClipboardCommand[] = clipboardCommands(),
): Promise<string> {
  const failures: string[] = [];

  for (const candidate of candidates) {
    try {
      await runClipboardCommand(candidate, text);
      return candidate.command;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        failures.push(errorMessage(error));
      }
    }
  }

  if (failures.length) {
    throw new Error(`Cannot copy the report to the clipboard: ${failures.join("; ")}`);
  }

  throw new Error(
    `Cannot copy the report to the clipboard because no clipboard tool is installed. Install ${candidates.map(({ command }) => command).join(" or ")}.`,
  );
}

// Sends the report where the options say. Without --output it goes to stdout.
// --copy adds a copy to the clipboard. Messages go to stderr, so stdout holds
// only the report. Set printed when the report is already on stdout, as a
// streamed summary is.
export async function deliverReport(
  report: string,
  options: { copy: boolean; outputPath?: string; printed?: boolean },
): Promise<void> {
  if (options.outputPath !== undefined) {
    writeReportFile(options.outputPath, report);
    console.error(`Wrote the report to ${options.outputPath}`);
  } else if (!options.printed) {
    console.log(report);
  }

  if (options.copy) {
    const tool = await copyToClipboard(report);
    console.error(`Copied the report to the clipboard with ${tool}`);
  }
}
