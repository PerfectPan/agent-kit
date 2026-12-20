import { describe, expect, it } from "vite-plus/test";

import type { PermissionRequest } from "../src/domain/acp-session/value-objects/permission-request.js";
import { agentEnv } from "../src/domain/acp-session/services/agent-env.js";
import { AbsolutePath } from "../src/domain/acp-session/value-objects/absolute-path.js";
import { clientPathVerdict } from "../src/domain/acp-session/services/client-paths.js";
import { optionOfKind, permissionOutcome } from "../src/domain/acp-session/services/permission-default.js";
import { firstPromptBlocks, sessionMeta } from "../src/domain/acp-session/services/session-setup.js";

const request = (kinds: PermissionRequest["options"][number]["kind"][]): PermissionRequest => ({
  sessionId: "s1",
  toolCall: { callId: "c1" },
  options: kinds.map((kind) => ({ optionId: kind, name: kind, kind }))
});

describe("permissionOutcome", () => {
  it("denies without a decision: the reject option, else cancelled", () => {
    expect(permissionOutcome(request(["allow_once", "reject_once"]), undefined, false)).toEqual({
      outcome: "selected",
      optionId: "reject_once"
    });
    expect(permissionOutcome(request(["allow_once", "reject_always"]), undefined, false)).toEqual({
      outcome: "selected",
      optionId: "reject_always"
    });
    expect(permissionOutcome(request(["allow_once"]), undefined, false)).toEqual({ outcome: "cancelled" });
  });

  it("accepts only an option the request offered, and answers cancelled while cancelling", () => {
    const offered = request(["allow_once", "reject_once"]);
    expect(permissionOutcome(offered, optionOfKind(offered, "allow_once"), false)).toEqual({
      outcome: "selected",
      optionId: "allow_once"
    });
    expect(permissionOutcome(offered, { optionId: "invented" }, false)).toEqual({
      outcome: "selected",
      optionId: "reject_once"
    });
    expect(permissionOutcome(offered, optionOfKind(offered, "allow_once"), true)).toEqual({ outcome: "cancelled" });
    expect(optionOfKind(offered, "allow_always")).toBeUndefined();
  });

  it("passes an explicit cancelled answer to the agent instead of denying", () => {
    const offered = request(["allow_once", "reject_once"]);
    expect(permissionOutcome(offered, { outcome: "cancelled" }, false)).toEqual({ outcome: "cancelled" });
    expect(permissionOutcome(offered, { outcome: "cancelled" }, true)).toEqual({ outcome: "cancelled" });
  });

  it("selects an offered option that arrives in the agent's own selected shape", () => {
    const offered = request(["allow_once", "reject_once"]);
    expect(permissionOutcome(offered, { outcome: "selected", optionId: "allow_once" } as never, false)).toEqual({
      outcome: "selected",
      optionId: "allow_once"
    });
    // A cancellation that still carries a spread-in option id cancels, never approves.
    expect(permissionOutcome(offered, { outcome: "cancelled", optionId: "allow_once" } as never, false)).toEqual({
      outcome: "cancelled"
    });
    // A selected shape naming an option that was not offered still denies.
    expect(permissionOutcome(offered, { outcome: "selected", optionId: "invented" } as never, false)).toEqual({
      outcome: "selected",
      optionId: "reject_once"
    });
  });
});

describe("session setup", () => {
  it("puts the system prompt in _meta or before the first prompt", () => {
    const meta = { systemPrompt: { in: "meta", key: "rules" } } as const;
    const block = { systemPrompt: { in: "first-block" } } as const;
    const setup = { systemPrompt: "be brief", meta: { extra: 1 } };
    expect(sessionMeta(meta, setup)).toEqual({ extra: 1, rules: "be brief" });
    expect(sessionMeta(block, setup)).toEqual({ extra: 1 });
    expect(sessionMeta(block, {})).toBeUndefined();
    const blocks = [{ type: "text", text: "hi" }] as const;
    // The blank line keeps the boundary for agents that join adjacent text blocks (dsh-acp).
    expect(firstPromptBlocks(block, blocks, setup)).toEqual([{ type: "text", text: "be brief\n\n" }, ...blocks]);
    expect(firstPromptBlocks(block, [], setup)).toEqual([{ type: "text", text: "be brief\n\n" }]);
    expect(firstPromptBlocks(meta, blocks, setup)).toEqual(blocks);
  });
});

describe("agentEnv", () => {
  it("copies the variables a profile lists by name or pattern", () => {
    const profile = { env: ["PATH", "ANTHROPIC_*", "*_API_KEY"] };
    expect(
      agentEnv(profile, {
        PATH: "/bin",
        ANTHROPIC_API_KEY: "a",
        OPENAI_API_KEY: "o",
        HOME: "/u/me",
        GH_TOKEN: "t",
        EMPTY: undefined
      })
    ).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" });
  });
});

describe("clientPathVerdict", () => {
  const root = AbsolutePath.parse("/work/project") as AbsolutePath;
  const target = (path: string) => AbsolutePath.parse(path) as AbsolutePath;
  /** The platform's answers for a target inside the tree: the file and every parent prefix resolve to themselves. */
  const insideTree = (file: string) =>
    new Map([file, "/work/project/data", "/work/project", "/work", "/"].map((prefix) => [prefix, prefix] as const));

  it("allows a target the platform resolves inside the session directory", () => {
    expect(
      clientPathVerdict(root, target("/work/project/data/a.txt"), {
        realpaths: insideTree("/work/project/data/a.txt"),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "resolved", path: "/work/project/data/a.txt" });
    // A link is judged where it points, whatever it is named.
    expect(
      clientPathVerdict(root, target("/work/project/escape.txt"), {
        realpaths: new Map([["/work/project/escape.txt", "/work/secret.txt"]]),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "refused", reason: "outside-root" });
  });

  it("refuses a link whose target does not exist: where it points cannot be checked", () => {
    expect(
      clientPathVerdict(root, target("/work/project/dangling.txt"), {
        realpaths: insideTree("/work/project/data"),
        targetIsSymlink: true
      })
    ).toEqual({ _tag: "refused", reason: "dangling-link" });
  });

  it("judges a target that does not exist yet by its nearest existing parent", () => {
    expect(
      clientPathVerdict(root, target("/work/project/data/new.txt"), {
        realpaths: insideTree("/work/project/data"),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "resolved", path: "/work/project/data/new.txt" });
    // A `..` that crosses a directory the platform cannot resolve goes where no check can follow.
    expect(
      clientPathVerdict(root, target("/work/project/data/missing/../../secret.txt"), {
        realpaths: insideTree("/work/project/data"),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "refused", reason: "unresolved-directory" });
  });

  it("refuses what no existing parent places inside the session directory", () => {
    expect(
      clientPathVerdict(root, target("/work/other/new.txt"), {
        realpaths: new Map(
          ["/work/other/new.txt", "/work/other", "/work", "/"].map((prefix) => [prefix, prefix] as const)
        ),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "refused", reason: "outside-root" });
  });

  it("judges by the file a call would reach on Windows, where the platform resolves `..` lexically", () => {
    const windows = AbsolutePath.parse("C:\\work\\project") as AbsolutePath;
    // `out-dir\..` is the session directory before the link is followed, so the target is a missing file inside it.
    expect(
      clientPathVerdict(windows, target("C:\\work\\project\\out-dir\\..\\outside\\secret.txt"), {
        realpaths: new Map([["C:\\work\\project\\out-dir\\..", "C:\\work\\project"]]),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "resolved", path: "C:\\work\\project\\outside\\secret.txt" });
    // A `..` that leaves the session directory lexically lands outside, where the target itself resolves.
    expect(
      clientPathVerdict(windows, target("C:\\work\\project\\sub\\..\\..\\outside\\secret.txt"), {
        realpaths: new Map([["C:\\work\\project\\sub\\..\\..\\outside\\secret.txt", "C:\\work\\outside\\secret.txt"]]),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "refused", reason: "outside-root" });
  });

  it("refuses `..` that a `/`-rooted target keeps inside a part only a drive-rooted parent separates", () => {
    // `/`-rooted paths split on `/` only, so `x\..\..\outside` is one part: no `..` part is found before the
    // drive-rooted realpath of `/work/project` is appended, and the assembled spelling is what exposes them.
    const windows = AbsolutePath.parse("C:\\work\\project") as AbsolutePath;
    const hidden = target("/work/project/x\\..\\..\\outside/new.txt");
    expect(hidden.parts.includes("..")).toBe(false);
    expect(
      clientPathVerdict(windows, hidden, {
        realpaths: new Map([["/work/project", "C:\\work\\project"]]),
        targetIsSymlink: false
      })
    ).toEqual({ _tag: "refused", reason: "outside-root" });
  });
});
