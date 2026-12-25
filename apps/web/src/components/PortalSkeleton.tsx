interface PortalSkeletonProps {
  label?: string;
  themeClass?: string;
}

export function PortalSkeleton({
  label = "Loading Namma Arogya...",
  themeClass = "",
}: PortalSkeletonProps) {
  return (
    <main
      className={`cs-loading-shell cs-shell ${themeClass}`.trim()}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <div className="cs-skeleton-topbar" aria-hidden="true">
        <div className="cs-skeleton-block" style={{ width: 168, height: 22 }} />
        <div style={{ display: "flex", gap: "0.6rem" }}>
          <div className="cs-skeleton-block" style={{ width: 88, height: 28 }} />
          <div className="cs-skeleton-block" style={{ width: 76, height: 28 }} />
        </div>
      </div>

      <div className="cs-skeleton-body" aria-hidden="true">
        <div className="cs-skeleton-card">
          <div className="cs-skeleton-block" style={{ width: 132, height: 14 }} />
          <div className="cs-skeleton-block" style={{ width: "48%", height: 28 }} />
          <div className="cs-skeleton-block" style={{ width: "74%", height: 14 }} />
        </div>

        <div className="cs-skeleton-card">
          <div className="cs-skeleton-block" style={{ width: "36%", height: 20 }} />
          <div className="cs-skeleton-block" style={{ width: "100%", height: 48 }} />
          <div className="cs-skeleton-block" style={{ width: "92%", height: 48 }} />
        </div>
      </div>

      <p className="cs-skeleton-label">{label}</p>
    </main>
  );
}
