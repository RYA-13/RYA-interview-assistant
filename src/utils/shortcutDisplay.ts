const KEY_SYMBOLS: Record<string, string> = {
  CommandOrControl: "⌘",
  CmdOrControl: "⌘",
  CmdOrCtrl: "⌘",
  Command: "⌘",
  Super: "⌘",
  Control: "⌃",
  Ctrl: "⌃",
  Shift: "⇧",
  Alt: "⌥",
  Option: "⌥",
  Backslash: "\\",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "Space",
};

export function formatAccelerator(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => {
      const trimmed = part.trim();
      return KEY_SYMBOLS[trimmed] ?? trimmed;
    })
    .join("");
}
