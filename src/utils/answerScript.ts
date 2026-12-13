export type ScriptBlock = { kind: "text"; text: string } | { kind: "points"; items: string[] };

export interface AnswerScript {
  /** The line to start saying. */
  opener: string;
  /** The rest, in the order written: short paragraphs and key points. */
  blocks: ScriptBlock[];
}

/** "- ", "• ", "* " or "1. " at the start of a line. "**bold**" and "1.5" are not bullets. */
const BULLET = /^(?:[-•*]|\d{1,2}[.)])\s+/;

const SENTENCES_PER_PARAGRAPH = 2;

/** A boundary needs whitespace after the punctuation, so "1.5" and "p99.9" stay whole. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…]["')\]]?)\s+(?=[\p{Lu}\p{N}"'(*-])/u).filter((part) => part.trim() !== "");
}

export function toScript(text: string): AnswerScript {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return { opener: "", blocks: [] };
  const blocks: ScriptBlock[] = [];
  const add = (line: string) => {
    const last = blocks.at(-1);
    if (!BULLET.test(line)) blocks.push({ kind: "text", text: line });
    else if (last?.kind === "points") last.items.push(line.replace(BULLET, ""));
    else blocks.push({ kind: "points", items: [line.replace(BULLET, "")] });
  };

  const [first, ...others] = lines;
  // An answer that is nothing but points starts with the first one.
  const [opener = "", ...rest] = BULLET.test(first) ? [first.replace(BULLET, "")] : sentences(first);
  for (let i = 0; i < rest.length; i += SENTENCES_PER_PARAGRAPH) {
    blocks.push({ kind: "text", text: rest.slice(i, i + SENTENCES_PER_PARAGRAPH).join(" ") });
  }
  others.forEach(add);
  return { opener, blocks };
}
