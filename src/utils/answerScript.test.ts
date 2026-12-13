import { describe, expect, it } from "vitest";

import { toScript } from "./answerScript";

describe("toScript", () => {
  it("puts the first sentence on top and pairs the rest", () => {
    expect(toScript("Sure. Latency went from 1.5 seconds to 300 ms. I added an index. It held. Done!")).toEqual({
      opener: "Sure.",
      paragraphs: ["Latency went from 1.5 seconds to 300 ms. I added an index.", "It held. Done!"],
    });
  });

  it("keeps the line breaks of bullet answers", () => {
    expect(toScript("- Profiled it\n- Fixed the query")).toEqual({
      opener: "- Profiled it",
      paragraphs: ["- Fixed the query"],
    });
  });

  it("handles an empty or unfinished answer", () => {
    expect(toScript("")).toEqual({ opener: "", paragraphs: [] });
    expect(toScript("I admire")).toEqual({ opener: "I admire", paragraphs: [] });
  });
});
