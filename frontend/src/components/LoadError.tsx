export function LoadError({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="cs-action-row">
      <span>Unable to load this section.</span>
      <button type="button" className="cs-btn cs-btn-secondary" onClick={retry}>
        Retry
      </button>
    </div>
  );
}
