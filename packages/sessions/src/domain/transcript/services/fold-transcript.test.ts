import { describe, expect, it } from "vite-plus/test";

import { sessionPrompts } from "./turns.js";
import type { TranscriptEvent, TranscriptEventKind, TranscriptEventOf } from "../value-objects/transcript-event.js";
import type { Transcript } from "../value-objects/transcript.js";
import { emptyPrompts, foldTranscript } from "./fold-transcript.js";

const source = { file: "fixture.jsonl", offset: 0, length: 1, line: 1 };

/** An event's fields; the payload may be left out, as `{}`, for the kinds whose payload fields are all optional. */
type EventInput = {
  [K in TranscriptEventKind]: Partial<TranscriptEventOf<K>> &
    Pick<TranscriptEventOf<K>, "id" | "kind" | ({} extends TranscriptEventOf<K>["payload"] ? never : "payload")>;
}[TranscriptEventKind];

function event(partial: EventInput): TranscriptEvent {
  return { seq: 0, ts: 1, payload: {}, source, ...partial };
}

function transcript(partial: Partial<Transcript> & Pick<Transcript, "events" | "capabilities">): Transcript {
  return { agent: "demo", session: { id: "s" }, agents: [{ id: "main" }], skipped: [], ...partial };
}

describe("foldTranscript", () => {
  it("leaves the numbers of unlisted capabilities absent", () => {
    const summary = foldTranscript(
      transcript({
        capabilities: [],
        events: [
          event({ id: "u", kind: "user" }),
          event({ id: "r", kind: "request", payload: { usage: { inputTokens: 3, outputTokens: 1 }, durationMs: 5 } }),
          event({ id: "t", kind: "tool_result", payload: { callId: "c", isError: true } })
        ]
      })
    );
    expect(summary).toEqual({ turns: 1, failedTools: 1 });
  });

  it("counts a turn only for a real prompt record on the main lane", () => {
    const summary = foldTranscript(
      transcript({
        capabilities: [],
        agents: [{ id: "main" }, { id: "child", parentId: "main" }],
        events: [
          event({ id: "u", kind: "user" }),
          event({ id: "m", kind: "user", payload: { meta: true } }),
          event({ id: "c", kind: "user", payload: { compactSummary: true } }),
          event({ id: "k", kind: "user", payload: { command: true } }),
          event({ id: "i", kind: "user", payload: { injected: true } }),
          event({ id: "s", kind: "user", agentId: "child" }),
          event({ id: "u-block", kind: "user" }),
          event({ id: "n", kind: "user", payload: { continued: true }, source: { ...source, line: 3 } }),
          event({ id: "v", kind: "user", source: { ...source, line: 2 } })
        ]
      })
    );
    expect(summary.turns).toBe(2);
  });

  it("sums turn durations, and request durations only when no turn has one", () => {
    const request = event({ id: "r", kind: "request", payload: { durationMs: 7 } });
    const turn = event({ id: "t", kind: "system", payload: { type: "turn_duration", durationMs: 40 } });
    expect(foldTranscript(transcript({ capabilities: ["durations"], events: [request, turn] })).durationMs).toBe(40);
    expect(foldTranscript(transcript({ capabilities: ["durations"], events: [request] })).durationMs).toBe(7);
  });

  it("pairs output tokens with request durations only, never with a turn duration", () => {
    const request = (id: string, outputTokens: number | undefined, durationMs: number | undefined): TranscriptEvent =>
      event({ id, kind: "request", payload: { usage: { outputTokens }, durationMs } });
    const turn = event({ id: "t", kind: "system", payload: { type: "turn_duration", durationMs: 40_000 } });
    const fold = (events: TranscriptEvent[]): number | undefined =>
      foldTranscript(transcript({ capabilities: ["usage", "durations"], events })).tokensPerSecond;
    // 400 tokens over 4000 ms of model time: the turn's 40 s of wall clock, tool time included, never counts.
    expect(fold([request("r1", 100, 1000), request("r2", 300, 3000), turn])).toBe(100);
    // A request without a duration adds its tokens to neither sum; one without output tokens adds its duration to neither.
    expect(
      fold([
        request("r1", 100, 1000),
        request("r2", 900, undefined),
        request("r3", undefined, 9000),
        request("r4", 50, 100)
      ])
    ).toBeCloseTo(150 / 1.1, 10);
    // A zero, negative or non-finite duration, or a negative output count, pairs nothing.
    expect(
      fold([request("r1", 900, 0), request("r2", 900, -1), request("r3", 900, Number.NaN), request("r4", -5, 1000)])
    ).toBeUndefined();
    // Only a turn duration: nothing paired.
    expect(fold([request("r", 100, undefined), turn])).toBeUndefined();
  });

  it("never pairs the duration of a turn or a session aggregate", () => {
    const aggregate = event({
      id: "a",
      kind: "request",
      payload: { granularity: "turn", usage: { outputTokens: 900 }, durationMs: 1000 }
    });
    const request = event({ id: "r", kind: "request", payload: { usage: { outputTokens: 100 }, durationMs: 1000 } });
    const fold = (events: TranscriptEvent[]): number | undefined =>
      foldTranscript(transcript({ capabilities: ["usage", "durations"], events })).tokensPerSecond;
    expect(fold([aggregate, request])).toBe(100);
    expect(fold([aggregate])).toBeUndefined();
  });

  it("leaves tokensPerSecond absent without the usage or the durations capability", () => {
    const events = [event({ id: "r", kind: "request", payload: { usage: { outputTokens: 100 }, durationMs: 1000 } })];
    expect(foldTranscript(transcript({ capabilities: ["usage"], events })).tokensPerSecond).toBeUndefined();
    expect(foldTranscript(transcript({ capabilities: ["durations"], events })).tokensPerSecond).toBeUndefined();
    expect(foldTranscript(transcript({ capabilities: ["usage", "durations"], events })).tokensPerSecond).toBe(100);
  });

  it("sums listed usage, keeps a missing count absent and downsamples the context shape", () => {
    const events = Array.from({ length: 121 }, (_, index) =>
      event({ id: `r${index}`, kind: "request", payload: { usage: { inputTokens: index } } })
    );
    const summary = foldTranscript(transcript({ capabilities: ["requests", "usage"], events }));
    expect(summary.requests).toBe(121);
    expect(summary.inputTokens).toBe((120 * 121) / 2);
    expect(summary.outputTokens).toBeUndefined();
    expect(summary.contextShape).toHaveLength(120);
    expect(summary.contextShape?.[0]).toBe(0);
    expect(summary.contextShape?.[119]).toBe(120);
  });
});

describe("prompt text caps", () => {
  it.each([
    { text: "plain text", maxChars: 5, expected: "plain" },
    { text: "你好世界", maxChars: 2, expected: "你好" },
    { text: "a😀b", maxChars: 2, expected: "a\ud83d" },
    { text: "a😀b", maxChars: 3, expected: "a😀" },
    { text: "a\ud83db", maxChars: 3, expected: "a\ud83db" },
    { text: "a\ude00b", maxChars: 3, expected: "a\ude00b" },
    { text: "😀", maxChars: 1, expected: "\ud83d" },
    { text: "short", maxChars: 100, expected: "short" }
  ])("preserves UTF-16 when capping $text at $maxChars", ({ text, maxChars, expected }) => {
    const options = { limit: 1, maxChars };
    const prompts = emptyPrompts(options);
    prompts.add(text);
    expect(prompts.list).toEqual([{ text: expected }]);
    expect(
      sessionPrompts(
        transcript({ capabilities: [], events: [event({ id: "u", kind: "user", payload: { text } })] }),
        options
      )
    ).toEqual([{ text: expected }]);
  });
});

describe("sessionPrompts", () => {
  it("takes one prompt per record, skipping injected events, other lanes and empty texts", () => {
    const summary = transcript({
      capabilities: [],
      events: [
        event({ id: "u1", kind: "user", payload: { text: "first" } }),
        event({ id: "u2", kind: "user", payload: { text: "" }, source: { ...source, line: 2 } }),
        event({ id: "u2b", kind: "user", payload: { text: "second" }, source: { ...source, line: 2 } }),
        event({ id: "i", kind: "user", payload: { injected: true, text: "not a prompt" } }),
        event({ id: "s", kind: "user", agentId: "side", payload: { text: "side lane" } })
      ]
    });
    expect(sessionPrompts(summary, { limit: 10, maxChars: 100 })).toEqual([{ text: "first" }, { text: "second" }]);
  });

  it("joins a record's own block texts with a blank line, each trimmed, and keeps a whitespace-only record silent", () => {
    const summary = transcript({
      capabilities: [],
      events: [
        event({ id: "h", kind: "user", payload: { injected: true, text: "<system-reminder>x</system-reminder>" } }),
        event({ id: "a", kind: "user", payload: { text: "  fix  " } }),
        event({ id: "b", kind: "user", payload: { text: "the bug" } }),
        event({ id: "w", kind: "user", payload: { text: "   " }, source: { ...source, line: 2 } })
      ]
    });
    expect(sessionPrompts(summary, { limit: 10, maxChars: 100 })).toEqual([{ text: "fix\n\nthe bug" }]);
  });

  it("caps the count and each text, and keeps a promptless list empty", () => {
    const events = Array.from({ length: 5 }, (_, index) =>
      event({
        id: `u${index}`,
        kind: "user",
        payload: { text: `prompt ${index}` },
        source: { ...source, line: index + 1 }
      })
    );
    expect(sessionPrompts(transcript({ capabilities: [], events }), { limit: 2, maxChars: 8 })).toEqual([
      { text: "prompt 0" },
      { text: "prompt 1" }
    ]);
    expect(sessionPrompts(transcript({ capabilities: [], events }), { limit: 0, maxChars: 8 })).toEqual([]);
  });
});

describe("emptyPrompts", () => {
  it("trims the text a pass adds and drops whitespace-only prompts, so the fast pass matches the fold", () => {
    const sink = emptyPrompts({ limit: 5, maxChars: 8 });
    sink.add("   capsize12   ");
    sink.add("   ");
    expect(sink.list).toEqual([{ text: "capsize1" }]);
  });
});
