/** Answers may mark their key phrase with **double asterisks**; nothing else is interpreted. */
export function Rich({ text }: { text: string }) {
  return text.split(/\*\*([^*\n]+)\*\*/g).map((part, index) =>
    index % 2 === 1 ? <b key={index} className="font-bold">{part}</b> : part,
  );
}

export const plainText = (text: string) => text.replace(/\*\*([^*\n]+)\*\*/g, "$1");
