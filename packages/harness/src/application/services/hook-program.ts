import type { OperatingSystem } from "@rivus/agent-kit-platform/public";
import { parse, type ParseEntry } from "shell-quote";

import { fromDriveRoot } from "../../lib/windows-path.js";

/**
 * Marks a `$` lookup inside the word `shell-quote` was reading, including a bare `$`. A file path cannot contain
 * NUL, so the mark cannot be a real program path.
 */
const PARAMETER_LOOKUP = "\u0000";

/** Whether the word is an absolute path from a drive root, which only Windows has. */
function fromDriveRootOn(word: string, os: OperatingSystem): boolean {
  return os === "win32" && fromDriveRoot(word);
}

/**
 * Whether a drive word is the program's path. A backslash outside quotes is an escape that `shell-quote` removes, so
 * an unquoted Windows path may arrive with part of it gone (`C:\Users/me\hook` reads as `C:Users/mehook`). A word
 * without a backslash from a command with one is left unchecked: the backslash may have been its own.
 */
function intactDriveWord(word: string, command: string): boolean {
  return word.includes("\\") || !command.includes("\\");
}

function certainWord(word: string, command: string, os: OperatingSystem): boolean {
  return (
    (word.startsWith("/") || (fromDriveRootOn(word, os) && intactDriveWord(word, command))) &&
    !word.includes(PARAMETER_LOOKUP) &&
    !word.includes("`") &&
    !word.includes("{") &&
    !word.includes("[")
  );
}

/**
 * The absolute program a hook command runs, when that program is certain. `shell-quote` reads the first word,
 * applying quotes and backslash escapes. The word is checked only when it is a plain string, no `$` was expanded
 * in it, it contains no backtick, `{`, or `[`, it starts with `/` (on Windows it may also start from a drive
 * root, unless an unquoted backslash removed part of it), and the next entry is not a comment.
 * `shell-quote` starts a comment at an unquoted `#` that begins a word; a `#` inside a word is part of the word,
 * and an escaped newline joins the words around it, as a shell reads them. A program that needs shell expansion
 * is not checked: the path would depend on the shell.
 */
export function hookProgram(command: string, os: OperatingSystem): string | undefined {
  let entries: readonly ParseEntry[];
  try {
    entries = parse(command, () => PARAMETER_LOOKUP);
  } catch {
    // `shell-quote` rejects an empty or unfinished `${…}` substitution. That command has no certain program.
    return undefined;
  }
  const first = entries[0];
  const next = entries[1];
  // `first` and `next` are shell-quote's ParseEntry union; a string is a plain word, and a comment is the object with `comment`.
  if (
    typeof first !== "string" ||
    !certainWord(first, command, os) ||
    (next !== undefined && typeof next !== "string" && "comment" in next)
  ) {
    return undefined;
  }
  return first;
}

/**
 * The executable extensions cmd and PowerShell try after a command name without one, from PATHEXT, that run a program
 * (`com`, `exe`, `bat`, `cmd`); the Node runtime, through libuv, tries `com` and `exe` of them, and Git Bash `.exe`
 * alone.
 */
const WINDOWS_EXTENSIONS = [".exe", ".cmd", ".bat", ".com"];

/**
 * The files, any one of which being there means the absolute `program` exists on `os`: the program itself, and on
 * Windows, unless its last segment ends in one of `WINDOWS_EXTENSIONS` (compared without case), the same name under
 * each of them. The shells run a name as spelled first and then under the extensions appended, whatever else the name
 * holds: a dot in it is no executable extension, so `tool-1.2` is also looked up as `tool-1.2.exe`. A name that ends
 * in one of these extensions is taken as spelled, as the shells complete it no further.
 */
export function programCandidates(program: string, os: OperatingSystem): readonly string[] {
  const last = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1);
  const lower = last.toLowerCase();
  if (os !== "win32" || last === "" || WINDOWS_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
    return [program];
  }
  return [program, ...WINDOWS_EXTENSIONS.map((extension) => `${program}${extension}`)];
}
