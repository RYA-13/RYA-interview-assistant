import type { ReactNode } from "react";

/** One screen of the main window: a scrolling reading column with an optional fixed action bar. */
export function View({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[660px] px-6 py-6 min-[708px]:px-0">{children}</div>
      </div>
      {footer && (
        <footer className="flex min-h-16 flex-none flex-wrap items-center justify-end gap-4 border-t border-line px-6 py-3 text-[13px]">
          {footer}
        </footer>
      )}
    </div>
  );
}
