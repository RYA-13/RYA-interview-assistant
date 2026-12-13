/** The mark: dot, dash, dot. A short signal. */
export function SignalMark({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
      className={`flex-none ${className}`}>
      <circle cx="3" cy="12" r="2.6" />
      <rect x="7.5" y="9.6" width="9" height="4.8" rx="2.4" />
      <circle cx="21" cy="12" r="2.6" />
    </svg>
  );
}
