import { describe, expect, it } from "vitest";

import type { AnswerState } from "../bindings";
import { AnswerStateTracker, isTerminalPhase } from "./answerState";

function answer(overrides: Partial<AnswerState> = {}): AnswerState {
  return {
    id: "a1",
    session_id: "s1",
    question: "Tell me about yourself",
    text: "",
    phase: "Streaming",
    error: null,
    revision: 1,
    ...overrides,
  };
}

describe("AnswerStateTracker", () => {
  it("accepts the first snapshot and newer revisions of the same answer", () => {
    const tracker = new AnswerStateTracker();
    expect(tracker.accept(answer({ revision: 1 }))).not.toBeNull();
    expect(tracker.accept(answer({ revision: 2, text: "Hi" }))?.text).toBe("Hi");
    expect(tracker.snapshot?.revision).toBe(2);
  });

  it("drops duplicate and out-of-order revisions of the same answer", () => {
    const tracker = new AnswerStateTracker();
    tracker.accept(answer({ revision: 5, text: "five" }));
    expect(tracker.accept(answer({ revision: 5, text: "dup" }))).toBeNull();
    expect(tracker.accept(answer({ revision: 3, text: "old" }))).toBeNull();
    expect(tracker.snapshot?.text).toBe("five");
  });

  it("ignores late events from an answer that a newer one replaced", () => {
    const tracker = new AnswerStateTracker();
    tracker.accept(answer({ id: "a1", revision: 4, phase: "Complete", text: "first" }));
    tracker.accept(answer({ id: "a2", revision: 1, text: "" }));
    expect(tracker.accept(answer({ id: "a1", revision: 9, text: "late" }))).toBeNull();
    expect(tracker.snapshot?.id).toBe("a2");
  });

  it("accepts a new answer id even when its revision restarts", () => {
    const tracker = new AnswerStateTracker();
    tracker.accept(answer({ id: "a1", revision: 7 }));
    expect(tracker.accept(answer({ id: "a2", revision: 1 }))?.id).toBe("a2");
  });

  it("does not retire the empty id used by the idle snapshot", () => {
    const tracker = new AnswerStateTracker();
    tracker.accept(answer({ id: "", phase: "Idle", revision: 0 }));
    tracker.accept(answer({ id: "a1", revision: 1 }));
    expect(tracker.accept(answer({ id: "", phase: "Idle", revision: 0 }))).not.toBeNull();
  });
});

describe("isTerminalPhase", () => {
  it("is true only once the answer stopped changing", () => {
    expect(["Idle", "Streaming"].map((p) => isTerminalPhase(p as AnswerState["phase"]))).toEqual([
      false,
      false,
    ]);
    expect(
      ["Complete", "Cancelled", "Failed"].map((p) => isTerminalPhase(p as AnswerState["phase"])),
    ).toEqual([true, true, true]);
  });
});
