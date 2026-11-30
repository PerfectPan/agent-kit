#!/usr/bin/env node
process.stdout.write(
  JSON.stringify({
    args: process.argv.slice(2),
    node: process.execPath,
    cwd: process.cwd(),
    marker: process.env.MARKER
  })
);
process.stderr.write("shim stderr");
process.exitCode = Number(process.env.SHIM_EXIT_CODE || 0);
if (process.env.SHIM_WAIT) {
  setInterval(() => {}, 1000);
}
