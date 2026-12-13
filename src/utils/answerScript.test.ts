import { describe, expect, it } from "vitest";

import { toScript } from "./answerScript";

const text = (value: string) => ({ kind: "text", text: value });
const points = (...items: string[]) => ({ kind: "points", items });

describe("toScript", () => {
  it("puts the first sentence on top and pairs the rest", () => {
    expect(toScript("Sure. Latency went from 1.5 seconds to 300 ms. I added an index. It held. Done!")).toEqual({
      opener: "Sure.",
      blocks: [text("Latency went from 1.5 seconds to 300 ms. I added an index."), text("It held. Done!")],
    });
  });

  it("turns bullet lines into points after the opening line", () => {
    expect(toScript("I led the fix.\n- **Profiled** it\n- Fixed the query")).toEqual({
      opener: "I led the fix.",
      blocks: [points("**Profiled** it", "Fixed the query")],
    });
  });

  it("starts an answer that is only points with the first one", () => {
    expect(toScript("- Profiled it\n2. Fixed the query")).toEqual({
      opener: "Profiled it",
      blocks: [points("Fixed the query")],
    });
  });

  it("handles an empty or unfinished answer", () => {
    expect(toScript("")).toEqual({ opener: "", blocks: [] });
    expect(toScript("I admire")).toEqual({ opener: "I admire", blocks: [] });
  });
});
