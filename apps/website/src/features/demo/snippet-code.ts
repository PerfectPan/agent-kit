import type { TaskKey, Token } from "./snippets.ts";

export const MY_AGENT = "my-agent";

/** Native hook event for "a turn starts". The mockup checked these against the dialects. */
export const TURN_START: Record<string, string> = {
  "my-agent": "turn.begin",
  "claude-code": "UserPromptSubmit",
  codex: "UserPromptSubmit",
  goose: "UserPromptSubmit",
  grok: "UserPromptSubmit",
  "gemini-cli": "BeforeAgent",
  opencode: "session.status",
  kilo: "session.status",
  pi: "before_agent_start",
  cursor: "beforeSubmitPrompt",
  zcode: "UserPromptSubmit",
  kimi: "UserPromptSubmit",
  qoder: "UserPromptSubmit",
  dim: "UserPromptSubmit",
  agy: "PreInvocation",
  amp: "agent.start",
  droid: "UserPromptSubmit",
  auggie: "PromptSubmit",
  cline: "agent_start",
  copilot: "UserPromptSubmit",
  "qwen-code": "UserPromptSubmit"
};

const PROVIDER_FIELD: Record<Exclude<TaskKey, "coordinate">, string> = {
  detect: "discovery: myProbeRecipe",
  hooks: "hooks: myHookDialect",
  sessions: "sessions: mySessionAdapter",
  usage: "usage: myUsageDecoder",
  drive: "acp: myAcpProfile"
};

const k = (text: string): Token => ({ text, tone: "k" });
const s = (text: string, swap = false): Token => ({ text, tone: "s", swap });
const num = (text: string): Token => ({ text, tone: "num" });
const c = (text: string): Token => ({ text, tone: "c" });
const p = (text: string): Token => ({ text });
const w = (text: string): Token => ({ text, swap: true });

function quoted(agentId: string): Token {
  return s(`"${agentId}"`, true);
}

function providerLine(task: Exclude<TaskKey, "coordinate">): Token[] {
  return [k("const"), p(" myAgent = { id: "), s(`"${MY_AGENT}"`, true), p(", "), w(PROVIDER_FIELD[task]), p(" };")];
}

function withProvider(task: TaskKey, lines: Token[][]): Token[][] {
  if (task === "coordinate") {
    return lines;
  }
  const [first, ...rest] = lines;
  if (!first) {
    return lines;
  }
  return [first, providerLine(task), ...rest];
}

function importLine(names: string, from: string): Token[] {
  return [k("import"), p(` { ${names} } `), k("from"), p(" "), s(`"${from}"`), p(";")];
}

function hooksCode(agentId: string, mine: boolean): Token[][] {
  const call = mine
    ? [
        k("const"),
        p(" event = readHookEvent("),
        quoted(agentId),
        p(", payload, process.env, { "),
        w("providers: [myAgent]"),
        p(" });")
      ]
    : [k("const"), p(" event = readHookEvent("), quoted(agentId), p(", payload, process.env);")];
  const lines: Token[][] = [
    importLine("readHookEvent", "@rivus/agent-kit/harness/events"),
    [],
    [c("// in a hook command; the agent writes the payload to stdin")],
    call
  ];
  return mine ? withProvider("hooks", lines) : lines;
}

function hooksOutput(agentId: string): Token[][] {
  const native = TURN_START[agentId];
  if (native === undefined) {
    throw new Error(`No turn-start event for ${agentId}`);
  }
  return [
    [p("{ agent: "), quoted(agentId), p(", phase: "), s('"start"'), p(", scope: "), s('"turn"'), p(",")],
    [p("  nativeEvent: "), s(`"${native}"`, true), p(", sessionId, cwd }")]
  ];
}

function forAwaitCall(fnName: string, agentId: string, tail: string, mine: boolean): Token[] {
  const base: Token[] = [
    k("for await"),
    p(" ("),
    k("const"),
    p(" item "),
    k("of"),
    p(` ${fnName}(platform, { agents: [`),
    quoted(agentId)
  ];
  return mine ? [...base, p(`]${tail}, `), w("providers: [myAgent]"), p(" }))")] : [...base, p(`]${tail} }))`)];
}

const USAGE_SPEC = {
  fn: "scanUsage",
  imports: "scanUsage, isUsageRecord",
  pkg: "@rivus/agent-kit/transcript/usage",
  tail: ", since: lastWeek",
  body: "(isUsageRecord(item)) report(item);",
  providerKey: "usage"
} as const;

const SESSIONS_SPEC = {
  fn: "listSessions",
  imports: "listSessions, isSessionHead",
  pkg: "@rivus/agent-kit/sessions",
  tail: "",
  body: "(isSessionHead(item)) console.log(item.title);",
  providerKey: "sessions"
} as const;

function streamCode(spec: typeof USAGE_SPEC | typeof SESSIONS_SPEC, agentId: string, mine: boolean): Token[][] {
  const lines: Token[][] = [
    importLine(spec.imports, spec.pkg),
    [],
    forAwaitCall(spec.fn, agentId, spec.tail, mine),
    [p("  "), k("if"), p(` ${spec.body}`)]
  ];
  return mine ? withProvider(spec.providerKey, lines) : lines;
}

const usageCode = (agentId: string, mine: boolean): Token[][] => streamCode(USAGE_SPEC, agentId, mine);

function usageOutput(agentId: string): Token[][] {
  const granularity = agentId === "grok" ? "turn" : "request";
  return [
    [p("{ agent: "), quoted(agentId), p(", granularity: "), s(`"${granularity}"`, true), p(",")],
    [
      p("  usage: { inputTokens: "),
      num("18304"),
      p(", cacheReadTokens: "),
      num("16128"),
      p(", outputTokens: "),
      num("412"),
      p(" } }")
    ]
  ];
}

const sessionsCode = (agentId: string, mine: boolean): Token[][] => streamCode(SESSIONS_SPEC, agentId, mine);

function sessionsOutput(agentId: string): Token[][] {
  return [
    [p("{ ref: { agent: "), quoted(agentId), p(", path }, title: "), s('"Fix the failing date test"'), p(", … }")],
    [c("// reads only the head and tail of each file")]
  ];
}

function driveCode(agentId: string, mine: boolean): Token[][] {
  const connect = mine
    ? [
        k("const"),
        p(" connection = "),
        k("yield*"),
        p(" connectAgent("),
        quoted(agentId),
        p(", { cwd, env, "),
        w("providers: [myAgent]"),
        p(" });")
      ]
    : [k("const"), p(" connection = "), k("yield*"), p(" connectAgent("), quoted(agentId), p(", { cwd, env });")];
  const lines: Token[][] = [
    importLine("connectAgent", "@rivus/agent-kit/acp"),
    [],
    connect,
    [k("const"), p(" session = "), k("yield*"), p(" connection.newSession({ sessionKey: "), s('"chat:42"'), p(" });")],
    [
      k("yield*"),
      p(" session.prompt([{ type: "),
      s('"text"'),
      p(", text: "),
      s('"Summarize README.md"'),
      p(" }]).pipe(Stream.runForEach(render));")
    ]
  ];
  return mine ? withProvider("drive", lines) : lines;
}

function driveOutput(): Token[][] {
  return [
    [p("{ type: "), s('"text-delta"'), p(", id, delta: "), s('"The README describes…"'), p(" }")],
    [p("{ type: "), s('"event"'), p(", event: { kind: "), s('"tool_call"'), p(", agentId, … } }")],
    [p("{ type: "), s('"finish"'), p(", id, finishReason: "), s('"stop"'), p(" }")]
  ];
}

function coordinateCode(agentId: string): Token[][] {
  return [
    importLine("createLeaseManager", "@rivus/agent-kit-collab/lease"),
    [],
    [c("// one Agent per task, across processes; a lost lease interrupts fenced work")],
    [
      k("const"),
      p(" leases = "),
      k("yield*"),
      p(" createLeaseManager({ ttlMs: "),
      num("60_000"),
      p(", heartbeatMs: "),
      num("15_000"),
      p(" });")
    ],
    [k("const"), p(" lease = "), k("yield*"), p(" leases.acquire("), s('"task:42"'), p(");")],
    [k("yield*"), p(" lease.runFenced((token) => runTurn("), quoted(agentId), p(", token));")]
  ];
}

function coordinateOutput(agentId: string): Token[][] {
  return [
    [c("worker A"), p("  acquired task:42 · fencing token "), num("7"), p(" · runs "), quoted(agentId)],
    [c("worker B"), p("  { _tag: "), s('"LeaseHeld"'), p(" }")]
  ];
}

function detectCode(agentId: string, mine: boolean): Token[][] {
  const call = mine
    ? [
        k("const"),
        p(" found = ("),
        k("await"),
        p(" detectAgents(platform, { "),
        w("providers: [myAgent]"),
        p(" })).find((i) => i.agent === "),
        quoted(agentId),
        p(");")
      ]
    : [
        k("const"),
        p(" found = ("),
        k("await"),
        p(" detectAgents(platform)).find((i) => i.agent === "),
        quoted(agentId),
        p(");")
      ];
  const lines: Token[][] = [importLine("detectAgents", "@rivus/agent-kit/discovery"), [], call];
  return mine ? withProvider("detect", lines) : lines;
}

function detectOutput(agentId: string): Token[][] {
  return [
    [
      p("{ agent: "),
      quoted(agentId),
      p(", status: "),
      s('"runnable"'),
      p(", version, auth: "),
      s('"logged-in"'),
      p(", evidence: [ … ] }")
    ]
  ];
}

export function renderTaskSnippets(task: TaskKey, agentId: string): { code: Token[][]; output: Token[][] } {
  const mine = agentId === MY_AGENT;
  switch (task) {
    case "detect":
      return { code: detectCode(agentId, mine), output: detectOutput(agentId) };
    case "hooks":
      return { code: hooksCode(agentId, mine), output: hooksOutput(agentId) };
    case "sessions":
      return { code: sessionsCode(agentId, mine), output: sessionsOutput(agentId) };
    case "usage":
      return { code: usageCode(agentId, mine), output: usageOutput(agentId) };
    case "drive":
      return { code: driveCode(agentId, mine), output: driveOutput() };
    case "coordinate":
      return { code: coordinateCode(agentId), output: coordinateOutput(agentId) };
    default: {
      const exhaustive: never = task;
      throw new Error(`Unknown task ${String(exhaustive)}`);
    }
  }
}
