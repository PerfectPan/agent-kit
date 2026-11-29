import { describe, expect, it } from "vite-plus/test";

import { hookProgram, programCandidates } from "./hook-program.js";

/** The root-spelled paths below are absolute on every system but Windows. */
const programOf = (command: string) => hookProgram(command, "linux");

describe("hookProgram", () => {
  it.each([
    ["'/a b/hook' --x", "/a b/hook"],
    ['"/a b/hook"', "/a b/hook"],
    [" \t '/a b/hook' --x", "/a b/hook"],
    [String.raw`/a\ b/hook --x`, "/a b/hook"],
    ["'/a b'/hook", "/a b/hook"],
    [String.raw`"/a \"b\"/hook"`, '/a "b"/hook'],
    [String.raw`'/tmp/it'\''s/hook'`, "/tmp/it's/hook"],
    ["/hook>/dev/null", "/hook"],
    ["/hook&&/bin/true", "/hook"],
    ["/hook | /bin/cat", "/hook"],
    [String.raw`/a\;b/hook`, "/a;b/hook"],
    ["'/a;b/hook'", "/a;b/hook"],
    ["/opt/hook --user $USER", "/opt/hook"],
    ["'/opt/$USER/hook'", "/opt/$USER/hook"],
    [String.raw`'/a\ b/hook'`, String.raw`/a\ b/hook`],
    [String.raw`"/a\q\ b/hook"`, String.raw`/a\q\ b/hook`],
    ["/gone/bin/old-hook", "/gone/bin/old-hook"]
  ])("%s → %s", (command, program) => {
    expect(programOf(command)).toBe(program);
  });

  it.each([
    ["/opt/$USER/hook", "a $VAR expansion"],
    ["/opt/${USER}/hook", "a ${VAR} expansion"],
    ['"/opt/$USER/hook"', "a double-quoted parameter"],
    ["/opt/hook*", "a glob"],
    ["/opt/hook?", "a single-character glob"],
    ["/a$VAR/*/hook --x", "a parameter inside a glob"],
    ["/a/$(echo b)/hook", "a command substitution"],
    ["/opt/hook$(echo)", "a command substitution at the end of the word"],
    ["/hook$", "a literal trailing $"],
    ['"/a/$(echo b)/hook"', "a double-quoted $(…)"],
    ['"/opt/hook$(id -u)"', "a double-quoted $(…) at the end of the word"],
    ['"/opt/$((1+1))/hook"', "a double-quoted $((…))"],
    ["/opt/$[1+1]/hook", "an unquoted $[…]"],
    ['/opt/hook$"x"', 'an unquoted $"…"'],
    ["/opt/{a,b}/hook", "a brace expansion"],
    ["/opt/hook[12]", "a bracket expansion"],
    ["/a/`echo b`/hook", "a backquoted part"],
    ["/opt/`whoami`/hook", "a backquoted part with no space"],
    ['"/a\\\\b/\\$VAR/\\`hook\\`"', "a quoted literal backtick"],
    ["npx demo-hook --event Stop", "a relative command"],
    ["~/bin/hook", "a tilde, which is not expanded"],
    ["", "an empty command"],
    [" \t\n", "only whitespace"],
    ["'' --x", "an empty word"],
    ["/hook # comment", "a comment after the word"],
    ["/opt/a#b/hook", "a # in the middle of the word"],
    ["/opt/c#/hook --x", "a # in the middle of the word, before another argument"],
    ["# /opt/hook", "a comment"],
    ["${}", "an empty substitution, which shell-quote rejects"],
    ["${", "an unfinished substitution, which shell-quote rejects"]
  ])("%s is not checked: %s", (command) => {
    expect(programOf(command)).toBeUndefined();
  });

  it("an unterminated quote is dropped and the space splits the word, so the program is the text before the space", () => {
    expect(programOf("'/a b/hook")).toBe("/a");
    expect(programOf('"/a b/hook')).toBe("/a");
  });

  it("an escaped newline splits the word, so the program is the text before the break", () => {
    expect(programOf("/a\\\nb/hook --x")).toBe("/a");
  });

  it("a leading escaped newline is an empty first word, so the path after it is not checked", () => {
    expect(programOf("\\\n \t /hook")).toBeUndefined();
  });

  it("an escaped newline inside double quotes stays in the word", () => {
    expect(programOf('"/a\\\nb/hook"')).toBe("/a\\\nb/hook");
  });

  it("a drive root is absolute on Windows", () => {
    expect(hookProgram("C:/me/demo/hook --x", "win32")).toBe("C:/me/demo/hook");
    expect(hookProgram("'C:/me/demo a/hook' --x", "win32")).toBe("C:/me/demo a/hook");
    expect(hookProgram(String.raw`"C:\me\demo\hook" --x`, "win32")).toBe(String.raw`C:\me\demo\hook`);
    expect(hookProgram(String.raw`C:\\me\\demo\\hook --x`, "win32")).toBe(String.raw`C:\me\demo\hook`);
  });

  it.each([
    [String.raw`C:\me\demo\hook --x`, "an unquoted backslash path, whose escapes shell-quote removes"],
    [String.raw`C:/me\demo/hook --x`, "an unquoted mixed path, whose escapes shell-quote removes"]
  ])("%s is not checked on Windows: %s", (command) => {
    expect(hookProgram(command, "win32")).toBeUndefined();
  });

  it.each(["darwin", "linux"] as const)("a drive root is relative on %s", (os) => {
    expect(hookProgram("C:/me/demo/hook --x", os)).toBeUndefined();
    expect(hookProgram(String.raw`"C:\me\demo\hook" --x`, os)).toBeUndefined();
  });
});

describe("programCandidates", () => {
  it("is the program itself, and elsewhere than Windows nothing else", () => {
    expect(programCandidates("/opt/notify", "linux")).toEqual(["/opt/notify"]);
    expect(programCandidates("/opt/notify", "darwin")).toEqual(["/opt/notify"]);
  });

  it.each([
    String.raw`C:\tools\notify.exe`,
    "C:/tools/notify.exe",
    String.raw`C:\tools\notify.cmd`,
    String.raw`C:\tools\notify.bat`,
    "C:/tools/notify.COM",
    String.raw`C:\tools\tool-1.2.exe`
  ])("is %s itself on Windows, a name ending in an executable extension, compared without case", (program) => {
    expect(programCandidates(program, "win32")).toEqual([program]);
  });

  it.each([
    String.raw`C:\tools\notify`,
    "C:/tools/notify",
    String.raw`C:\tools\notify.`,
    String.raw`C:\tools\tool-1.2`,
    "C:/tools/notify.sh",
    String.raw`C:\tools\notify.d\hook`
  ])("adds the executable extensions to %s on Windows, a name not ending in one of them", (program) => {
    expect(programCandidates(program, "win32")).toEqual([
      program,
      `${program}.exe`,
      `${program}.cmd`,
      `${program}.bat`,
      `${program}.com`
    ]);
  });
});
