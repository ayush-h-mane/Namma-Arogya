/** Both labels share one grid cell so the button keeps its size during a request. */
export function ActionLabel({ pending, idle, busy }: {
  pending: boolean;
  idle: string;
  busy: string;
}) {
  return (
    <span className="cs-action-label" aria-live="polite">
      <span aria-hidden={pending}>{idle}</span>
      <span aria-hidden={!pending}>{busy}</span>
    </span>
  );
}
