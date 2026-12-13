/** A level meter. `level` is 0 to 1. The mini size is for the overlay header. */
export function Meter({ level, label, mini }: { level: number; label: string; mini?: boolean }) {
  const bars = mini ? 6 : 12;
  const clamped = Math.min(1, Math.max(0, level));
  const lit = Math.round(clamped * bars);
  const heights = mini ? [5, 8, 14] : [6, 11, 16];
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className={`flex flex-none items-end ${mini ? "h-3.5 gap-0.5" : "h-4 gap-[3px]"}`}>
      {Array.from({ length: bars }, (_, index) => (
        <i key={index} aria-hidden="true"
          className={`rounded-[1px] ${mini ? "w-[3px]" : "w-1"} ${index < lit ? "bg-ok" : "bg-strong/50"}`}
          style={{ height: heights[index % 3] }} />
      ))}
    </span>
  );
}
