export interface AnswerScript {
  /** The line to start saying. */
  opener: string;
  /** The rest, in short paragraphs so the reader keeps their place. */
  paragraphs: string[];
}

const SENTENCES_PER_PARAGRAPH = 2;

/** A boundary needs whitespace after the punctuation, so "1.5" and "p99.9" stay whole. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…]["')\]]?)\s+(?=[\p{Lu}\p{N}"'(-])/u).filter((part) => part.trim() !== "");
}

export function toScript(text: string): AnswerScript {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return { opener: "", paragraphs: [] };
  const [first, ...otherLines] = lines;
  const [opener, ...rest] = sentences(first);
  const paragraphs: string[] = [];
  for (let i = 0; i < rest.length; i += SENTENCES_PER_PARAGRAPH) {
    paragraphs.push(rest.slice(i, i + SENTENCES_PER_PARAGRAPH).join(" "));
  }
  // Line breaks the model wrote (bullets, translation heading) are kept as they are.
  return { opener: opener ?? first, paragraphs: [...paragraphs, ...otherLines] };
}
