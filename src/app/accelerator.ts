const MODIFIER_CODES = /^(Meta|Control|Alt|Shift)(Left|Right)$/;
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;

type KeyPress = {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/**
 * The global-shortcut string for a key press, or null while it is not a usable shortcut yet. Uses
 * the physical key so Shift and Option do not change what is recorded.
 */
export function acceleratorFrom(event: KeyPress): string | null {
  const { code } = event;
  if (!code || MODIFIER_CODES.test(code)) return null;
  // A bare letter or digit would be swallowed from every other app.
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !FUNCTION_KEY.test(code)) return null;
  return [
    event.metaKey && "CommandOrControl",
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    code.replace(/^(Key|Digit)(?=.$)/, ""),
  ].filter(Boolean).join("+");
}
