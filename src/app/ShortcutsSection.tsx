import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { commands, type ShortcutAction, type ShortcutBindingStatus_Serialize } from "../bindings";
import { formatIpcError } from "../utils/error";
import { formatAccelerator } from "../utils/shortcutDisplay";
import { acceleratorFrom } from "./accelerator";

export function ShortcutsSection({ shortcuts, onChange }: {
  shortcuts: ShortcutBindingStatus_Serialize[];
  onChange: (shortcuts: ShortcutBindingStatus_Serialize[]) => void;
}) {
  const { t } = useTranslation();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState("");

  async function apply(change: () => Promise<ShortcutBindingStatus_Serialize[]>) {
    setError("");
    try {
      onChange(await change());
    } catch (err) {
      setError(formatIpcError(err));
    }
  }

  function record(action: ShortcutAction, event: KeyboardEvent) {
    if (recording !== action) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(null);
      return;
    }
    const accelerator = acceleratorFrom(event);
    if (!accelerator) return;
    setRecording(null);
    void apply(() => commands.updateShortcutBinding(action, accelerator));
  }

  return (
    <div>
      <ul>
        {shortcuts.map((binding) => {
          const name = t(`shortcuts.actions.${binding.action}`);
          return (
            <li key={binding.action} data-testid={`shortcut-row-${binding.action}`}
              className="flex min-h-[42px] flex-wrap items-center gap-2.5 border-b border-line py-1">
              <span className="min-w-40 flex-1">{name}</span>
              {!binding.registered && <span className="text-xs text-warn">{binding.error ?? t("shortcuts.failed")}</span>}
              <span className="kbd">{formatAccelerator(binding.accelerator)}</span>
              <button type="button" className="btn btn-quiet min-w-24"
                aria-label={`${t("shortcuts.record")} ${name}`} aria-pressed={recording === binding.action}
                onClick={() => setRecording(binding.action)} onBlur={() => setRecording(null)}
                onKeyDown={(event) => record(binding.action, event)}>
                {t(recording === binding.action ? "shortcuts.recording" : "shortcuts.record")}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <p className="hint flex-1">{t("shortcuts.description")}</p>
        <button type="button" className="btn btn-quiet" onClick={() => void apply(() => commands.resetShortcutBindings())}>
          {t("shortcuts.resetAll")}
        </button>
      </div>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </div>
  );
}
