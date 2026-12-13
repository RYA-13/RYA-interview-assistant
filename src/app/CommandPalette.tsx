import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";

export interface Command {
  id: string;
  label: string;
  /** A shortcut shown on the right. */
  keys?: string;
  run: () => void;
}

/** ⌘K: everything the window can do, found by typing. */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const needle = query.trim().toLowerCase();
  const found = commands.filter((command) => command.label.toLowerCase().includes(needle));
  const active = Math.min(index, Math.max(0, found.length - 1));

  const activeId = found[active] ? `command-${found[active].id}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function choose(command: Command | undefined) {
    if (!command) return;
    onClose();
    command.run();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onClose();
    else if (event.key === "Enter") choose(found[active]);
    else if (event.key === "ArrowDown") setIndex(Math.min(found.length - 1, active + 1));
    else if (event.key === "ArrowUp") setIndex(Math.max(0, active - 1));
    else return;
    event.preventDefault();
    // ⌘↩ here picks a command; it must not also start a session.
    event.stopPropagation();
  }

  return (
    <div className="fixed inset-0 z-30 flex items-start justify-center bg-black/45 pt-24"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t("palette.title")}
        className="w-[min(520px,calc(100%-48px))] overflow-hidden rounded-panel border border-strong bg-surface shadow-[0_18px_40px_rgb(0_0_0/0.4)]">
        <div className="flex items-center gap-2 border-b border-line px-3.5">
          <Search size={16} aria-hidden="true" className="text-muted" />
          <input autoFocus role="combobox" aria-expanded="true" aria-controls="command-list"
            aria-activedescendant={activeId}
            aria-label={t("palette.placeholder")} placeholder={t("palette.placeholder")} value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
            className="min-h-11 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-subtle" />
        </div>
        <ul id="command-list" role="listbox" aria-label={t("palette.title")} className="max-h-80 overflow-y-auto p-1.5">
          {found.map((command, position) => (
            <li key={command.id} id={`command-${command.id}`} role="option" aria-selected={position === active}
              onMouseMove={() => setIndex(position)} onClick={() => choose(command)}
              className="flex min-h-9 cursor-pointer items-center gap-3 rounded-control px-2.5 aria-selected:bg-raised">
              <span className="flex-1">{command.label}</span>
              {command.keys && <span className="kbd">{command.keys}</span>}
            </li>
          ))}
        </ul>
        {found.length === 0 && <p className="px-4 pb-3 text-muted">{t("palette.empty")}</p>}
      </div>
    </div>
  );
}
