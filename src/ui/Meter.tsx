const BARS = 12;

/** A level meter. `level` is 0 to 1. */
export function Meter({ level, label }: { level: number; label: string }) {
  const clamped = Math.min(1, Math.max(0, level));
  const lit = Math.round(clamped * BARS);
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)} className="flex h-4 flex-none items-end gap-[3px]">
      {Array.from({ length: BARS }, (_, index) => (
        <i key={index} aria-hidden="true"
          className={`w-1 rounded-[1px] ${index < lit ? "bg-ok" : "bg-raised"}`}
          style={{ height: index % 3 === 2 ? 16 : index % 2 === 1 ? 11 : 6 }} />
      ))}
    </span>
  );
}
