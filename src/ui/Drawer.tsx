import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

interface DrawerProps {
  open: boolean;
  label: string;
  closeLabel: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A panel that slides over the console from the right. It stays mounted once shown, so unsaved
 * fields survive closing it. The toolbar above stays usable; the console behind is made inert by
 * the caller.
 */
export function Drawer({ open, label, closeLabel, wide, onClose, children }: DrawerProps) {
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => previous?.focus();
  }, [open]);

  return (
    <div hidden={!open} className={open ? "absolute inset-0 z-20 flex justify-end" : undefined}>
      <div aria-hidden="true" className="flex-1 bg-black/45" onClick={onClose} />
      <div ref={panel} role="dialog" aria-label={label} tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) onClose();
        }}
        className={`flex h-full min-h-0 flex-col border-l border-line bg-bg shadow-[-16px_0_32px_rgb(0_0_0/0.3)] outline-none ${
          wide ? "w-[min(820px,calc(100%-48px))]" : "w-[min(640px,calc(100%-48px))]"
        }`}>
        <div className="flex flex-none justify-end border-b border-line px-3 py-1.5">
          <button type="button" className="icon-btn" aria-label={closeLabel} title={`${closeLabel} (Esc)`} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
