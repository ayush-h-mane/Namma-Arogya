export interface SelectionBarOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly badge?: string | number;
}

interface SelectionBarProps<T extends string = string> {
  readonly options: readonly SelectionBarOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly variant?: "green" | "orange";
  readonly testId?: string;
}

export function SelectionBar<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  variant = "green",
  testId,
}: SelectionBarProps<T>) {
  return (
    <div
      className={`cs-selection-bar ${variant === "orange" ? "cs-selection-bar-orange" : ""}`}
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            className={`cs-selection-pill ${active ? "cs-selection-pill-active" : ""}`}
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
          >
            <span className="cs-selection-pill-label">{opt.label}</span>
            {opt.badge !== undefined && (
              <span className="cs-selection-badge">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
