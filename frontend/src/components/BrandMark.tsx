export function BrandMark() {
  return (
    <span className="cs-brand-mark" aria-hidden="true">
      <svg width="36" height="36" viewBox="0 0 40 40" fill="none">
        <path fill="var(--mark-green)" d="M14 7a6 6 0 0 1 12 0v7h7a6 6 0 1 1 0 12H20a6 6 0 0 1-6-6z"/>
        <path fill="var(--mark-orange)" d="M26 33a6 6 0 1 1-12 0v-7H7a6 6 0 1 1 0-12h13a6 6 0 0 1 6 6z"/>
        <rect x="14" y="14" width="12" height="12" rx="5" fill="var(--na-surface)"/>
        <circle cx="20" cy="20" r="3.2" fill="var(--na-text)"/>
      </svg>
    </span>
  );
}
