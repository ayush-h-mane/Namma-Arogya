interface InlineSkeletonProps {
  rows?: number;
  label?: string;
}

export function InlineSkeleton({
  rows = 3,
  label = "Loading records...",
}: InlineSkeletonProps) {
  return (
    <div
      className="cs-inline-skeleton"
      role="status"
      aria-live="polite"
      aria-label={label}
      data-testid="inline-skeleton"
    >
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="cs-skeleton-block"
          style={{
            height: 36,
            width: idx === rows - 1 ? "78%" : "100%",
          }}
        />
      ))}
      <span className="cs-muted" style={{ fontSize: "0.84rem" }}>
        {label}
      </span>
    </div>
  );
}
