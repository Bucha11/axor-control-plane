// A new folder the laptop makes by its name (axor_wrap.folders): asked for by
// New tree run's "where" and by a new session's folder. No path is typed.
import type { Machine } from "./api";

// a new folder's name, as the laptop makes it on any system
const FOLDER = /^[A-Za-z0-9](?:[A-Za-z0-9._ -]{0,62}[A-Za-z0-9_-])?$/;
const DEVICES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** What is wrong with a new folder's name; null when the laptop can make it. */
export function folderNameProblem(name: string): string | null {
  if (FOLDER.test(name) && !DEVICES.test(name.split(".")[0].trim())) return null;
  return name ? "a folder's name is letters, digits, spaces, . _ and - (at most 64)" : "name the new folder";
}

/** Where the laptop makes it, in words. */
export function newFolderWhere(m: Pick<Machine, "host" | "platform">): string {
  return `made in your projects folder on ${m.host || "the laptop"} (${m.platform === "windows"
    ? "%USERPROFILE%\\projects" : "~/projects"}), ready for git`;
}
