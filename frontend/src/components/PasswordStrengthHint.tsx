interface PasswordStrengthHintProps {
  value: string;
  minLength?: number;
}

export function PasswordStrengthHint({ value, minLength = 12 }: PasswordStrengthHintProps) {
  const len = value.length;
  const met = len >= minLength;

  return (
    <div
      className={`cs-password-strength ${met ? "cs-password-strength-met" : ""}`}
      aria-live="polite"
    >
      <div className="cs-password-strength-bar" aria-hidden="true">
        <span
          className="cs-password-strength-fill"
          style={{ width: `${Math.min(100, Math.round((len / minLength) * 100))}%` }}
        />
      </div>
      <span>
        {met
          ? `Minimum ${minLength} characters met (${len})`
          : `${len} / ${minLength} characters minimum`}
      </span>
    </div>
  );
}
