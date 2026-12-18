import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

import { errorMessage } from "./utils.ts";

const HOOKS_DIR = ".githooks";

// Points Git at the tracked hooks directory. `npm run hooks:install` and the
// `prepare` script, which npm runs after `npm ci`, both call this.
function installHooks(root: string): void {
  let toplevel = "";

  try {
    toplevel = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // Not inside a Git work tree. The check below reports it.
  }

  if (toplevel === "" || realpathSync(toplevel) !== realpathSync(root)) {
    console.log("git-pulse: the project is not the root of a Git work tree, so no Git hooks were installed.");
    return;
  }

  execFileSync("git", ["-C", root, "config", "core.hooksPath", HOOKS_DIR]);
  console.log(`git-pulse: Git hooks installed from ${HOOKS_DIR}/ (core.hooksPath).`);
}

try {
  installHooks(path.resolve(import.meta.dirname, ".."));
} catch (error: unknown) {
  console.error(`git-pulse: could not install the Git hooks. ${errorMessage(error)}`);
  process.exitCode = 1;
}
