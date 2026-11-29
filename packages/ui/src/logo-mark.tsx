export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false" className={className}>
      <path d="M60 10 L86 20 V38 C86 54 74 62 60 68 C46 62 34 54 34 38 V20 Z" fill="currentColor" />
      <circle cx="60" cy="36" r="9" fill="var(--primary)" />
      <path
        d="M60 68 V108 M60 90 H72 M60 102 H70"
        fill="none"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinecap="round"
      />
    </svg>
  );
}
