import type { AnswerState } from "../bindings";

const MAX_RETIRED_IDS = 32;

/**
 * Tracks which answer snapshot the UI shows so late results are dropped.
 *
 * Snapshots reach the UI from three places that can interleave: the initial
 * `getAnswerState` read, command return values, and `answerStateEvent`. Within
 * one answer id the highest `revision` wins. Once a newer answer id replaces an
 * older one, the older id is retired and any late event for it is ignored.
 */
export class AnswerStateTracker {
  private current: AnswerState | null = null;
  private retired = new Set<string>();

  get snapshot(): AnswerState | null {
    return this.current;
  }

  /** Returns the snapshot to render, or null when `next` is stale and must be ignored. */
  accept(next: AnswerState): AnswerState | null {
    if (next.id && this.retired.has(next.id)) return null;
    const prev = this.current;
    if (prev && prev.id === next.id && next.revision <= prev.revision) return null;
    if (prev && prev.id && prev.id !== next.id) {
      this.retired.add(prev.id);
      if (this.retired.size > MAX_RETIRED_IDS) {
        const oldest = this.retired.values().next().value;
        if (oldest !== undefined) this.retired.delete(oldest);
      }
    }
    this.current = next;
    return next;
  }
}

export function isTerminalPhase(phase: AnswerState["phase"]): boolean {
  return phase === "Complete" || phase === "Cancelled" || phase === "Failed";
}
