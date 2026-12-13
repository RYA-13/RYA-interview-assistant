interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name; also shown next to the switch unless `hideLabel`. */
  label: string;
  hideLabel?: boolean;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onChange, label, hideLabel, disabled, className = "" }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`inline-flex min-h-7 items-center gap-2 rounded-control px-1 text-xs font-medium text-muted hover:text-ink disabled:opacity-50 ${className}`}
    >
      {hideLabel ? null : <span>{label}</span>}
      <span className="switch" aria-hidden="true" />
    </button>
  );
}
