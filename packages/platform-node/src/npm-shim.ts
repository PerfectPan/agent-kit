import { win32 } from "node:path";

// Why: extracting just a command from arbitrary batch text would silently discard setup or other commands. Accept
// the complete npm cmd-shim Node wrapper, without shebang flags or environment assignments; never interpret batch.
// Format source: https://github.com/npm/cmd-shim/blob/v8.0.0/lib/index.js
const NODE_SHIM_HEAD = String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"`;

// npm also emits the PATHEXT adjustment immediately before the invocation instead of inside the ELSE block.
const NODE_SHIM_HEADS = [
  NODE_SHIM_HEAD,
  NODE_SHIM_HEAD.replace("  SET PATHEXT=%PATHEXT:;.JS;=;%\n", "").replace(
    '& "%_prog%"',
    '& set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"'
  )
];

/** The literal relative Node script path of a supported npm shim, or undefined for any other batch program. */
export function parseNpmNodeShim(contents: string): string | undefined {
  const text = contents.replaceAll("\r\n", "\n");
  const head = NODE_SHIM_HEADS.find((prefix) => text.startsWith(prefix));
  if (head === undefined) {
    return undefined;
  }
  const target = /^ {1,2}"%dp0%\\([^"\r\n\0]+)" %\*\n?$/.exec(text.slice(head.length))?.[1];
  if (target === undefined || win32.isAbsolute(target) || target.includes(":")) {
    return undefined;
  }
  return target;
}
