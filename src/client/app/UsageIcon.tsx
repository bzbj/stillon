// Static quota symbol. The popover shows the actual remaining amounts per provider.
export function UsageIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <path opacity="0.24" d="M2 5H14M2 11H14" />
      <path d="M2 5H10.5M2 11H6" />
    </svg>
  )
}
