interface SegmentedProps<T extends string | number> {
  /** Accessible name of the group; also the form field name. */
  label: string;
  value: T | null;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Separate pill buttons instead of one joined bar. */
  chips?: boolean;
}

/** A single choice shown all at once, built on native radios so the keyboard works as expected. */
export function Segmented<T extends string | number>({
  label, value, options, onChange, disabled, chips,
}: SegmentedProps<T>) {
  return (
    <div role="radiogroup" aria-label={label}
      className={chips ? "flex flex-wrap gap-1.5" : "inline-flex overflow-hidden rounded-control border border-strong"}>
      {options.map((option) => (
        <label key={option.value}
          className={`relative inline-flex min-h-[30px] cursor-pointer items-center px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
            chips
              ? "rounded-full border border-strong text-muted hover:bg-hover hover:text-ink has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:font-semibold has-[:checked]:text-on-primary"
              : "text-muted not-first:border-l not-first:border-strong hover:bg-hover hover:text-ink has-[:checked]:bg-raised has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-[inset_0_-2px_0_var(--color-accent)]"
          }`}>
          <input type="radio" name={label} value={option.value} checked={value === option.value}
            disabled={disabled} onChange={() => onChange(option.value)}
            className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed" />
          {option.label}
        </label>
      ))}
    </div>
  );
}
