import { describe, expect, it } from "vite-plus/test";

import type { EntryEdit } from "../services/config-entries.js";
import { editToml, parseToml } from "./toml-editor.js";

function edit(text: string, edits: readonly EntryEdit[]): string {
  const parsed = parseToml(text);
  if (!parsed.ok) {
    throw new Error(parsed.error.detail);
  }
  const result = editToml(text, parsed.value, edits);
  if (!result.ok) {
    throw new Error(result.error.detail);
  }
  return result.value;
}

describe("new TOML array tables", () => {
  const first = { event: "SessionStart", command: "/opt/demo/start" };
  const second = { event: "Stop", command: "/opt/demo/stop" };

  it.each([
    ["empty document", ""],
    ["comment only", "# settings\n"],
    ["root keys and comments", '# settings\nmodel  = "x" # keep spacing\n'],
    ["CRLF document", '# settings\r\nmodel = "x"\r\n'],
    ["trailing blank lines", '# settings\nmodel = "x"\n\n\n'],
    ["unrelated tables", '# settings\nmodel = "x"\n\n[tools.docs]\ncommand = "docs-mcp" # keep me\n']
  ])("creates, appends and removes a root array table in %s", (_name, original) => {
    const parsed = parseToml(original);
    const initial = parsed.ok ? parsed.value : undefined;
    const added = edit(original, [{ path: ["hooks"], value: [first] }]);
    expect(added.startsWith(original)).toBe(true);
    expect(added).toContain("[[hooks]]");
    expect(parseToml(added)).toEqual({ ok: true, value: Object.assign({}, initial, { hooks: [first] }) });

    const appended = edit(added, [{ path: ["hooks", 1], value: second, insert: true }]);
    expect(parseToml(appended)).toEqual({ ok: true, value: Object.assign({}, initial, { hooks: [first, second] }) });
    const removed = edit(appended, [{ path: ["hooks", 0], value: undefined }]);
    expect(parseToml(removed)).toEqual({ ok: true, value: Object.assign({}, initial, { hooks: [second] }) });
    expect(edit(removed, [{ path: ["hooks"], value: undefined }])).toBe(original);
  });

  it("creates an array through an element edit and quotes its root key", () => {
    const result = editToml(undefined, undefined, [{ path: ["hook.list", 0], value: first, insert: true }]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error.detail);
    }
    expect(result.value).toContain('[["hook.list"]]');
    expect(parseToml(result.value)).toEqual({ ok: true, value: { "hook.list": [first] } });
    expect(edit(result.value, [{ path: ["hook.list"], value: undefined }])).toBe("");
  });

  it("creates a root array table containing nested tables and arrays", () => {
    const original = '# settings\nmodel = "x"\n';
    const value = [{ ...first, options: { enabled: true }, hooks: [{ command: "/opt/demo/nested" }] }];
    const added = edit(original, [{ path: ["hooks"], value }]);
    expect(added.startsWith(original)).toBe(true);
    expect(parseToml(added)).toEqual({ ok: true, value: { model: "x", hooks: value } });
    expect(edit(added, [{ path: ["hooks"], value: undefined }])).toBe(original);
  });

  it("creates a nested array in an existing table without changing its other keys", () => {
    const original = '[settings]\nmodel = "x" # keep me\n';
    const added = edit(original, [{ path: ["settings", "hooks"], value: [first] }]);
    expect(added).toContain(original);
    expect(parseToml(added)).toEqual({ ok: true, value: { settings: { model: "x", hooks: [first] } } });
    expect(edit(added, [{ path: ["settings", "hooks"], value: undefined }])).toBe(original);
  });

  it("creates a nested array in the first array table without changing the next element", () => {
    const original = '[[profiles]]\nname = "one" # keep me\n\n[[profiles]]\nname = "two"\n';
    const added = edit(original, [{ path: ["profiles", 0, "hooks"], value: [first] }]);
    expect(parseToml(added)).toEqual({
      ok: true,
      value: { profiles: [{ name: "one", hooks: [first] }, { name: "two" }] }
    });
    expect(edit(added, [{ path: ["profiles", 0, "hooks"], value: undefined }])).toBe(original);
  });
});
