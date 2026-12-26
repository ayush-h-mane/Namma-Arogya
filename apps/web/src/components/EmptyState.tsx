import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
}

function DefaultClinicalIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </svg>
  );
}

export function EmptyState({ title, description, icon, action }: EmptyStateProps) {
  return (
    <div className="cs-empty-state" data-testid="empty-state">
      <div className="cs-empty-icon">{icon ?? <DefaultClinicalIcon />}</div>
      <h3 className="cs-empty-title">{title}</h3>
      <p className="cs-empty-desc">{description}</p>
      {action && <div className="cs-empty-action">{action}</div>}
    </div>
  );
}
