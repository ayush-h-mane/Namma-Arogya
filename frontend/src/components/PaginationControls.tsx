interface PaginationControlsProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  label?: string;
}

export function PaginationControls({
  page,
  pageSize,
  total,
  onPageChange,
  label = "Items",
}: PaginationControlsProps) {
  if (total <= pageSize) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(total, safePage * pageSize);

  return (
    <nav
      className="cs-pagination-bar"
      aria-label={`${label} pagination`}
      data-testid="pagination-controls"
    >
      <span className="cs-muted">
        Showing {startIdx}–{endIdx} of {total} {label.toLowerCase()}
      </span>
      <div className="cs-pagination-actions">
        <button
          type="button"
          className="cs-btn cs-btn-secondary cs-btn-compact"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
        >
          Previous
        </button>
        <span className="cs-contour-pill">
          Page {safePage} / {totalPages}
        </span>
        <button
          type="button"
          className="cs-btn cs-btn-secondary cs-btn-compact"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
