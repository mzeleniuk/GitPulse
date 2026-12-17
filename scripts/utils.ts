import os from "node:os";
import path from "node:path";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function expandPath(input: string): string {
  return path.resolve(input.replace(/^~(?=$|\/|\\)/, os.homedir()));
}
