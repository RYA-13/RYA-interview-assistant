/** Reads a UTF-8 .txt file, rejecting anything empty, binary, or longer than `limit` characters. */
export async function readText(file: File, limit: number, invalid: string, tooLong: string) {
  if (!file.name.toLowerCase().endsWith(".txt")) throw new Error(invalid);
  if (file.size > limit * 4 + 3) throw new Error(tooLong);
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    throw new Error(invalid);
  }
  if (!text || text.includes("\u0000")) throw new Error(invalid);
  if (Array.from(text).length > limit) throw new Error(tooLong);
  return text;
}
