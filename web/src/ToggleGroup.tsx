import type { ReactNode } from 'react';

export interface Toggle<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}

/**
 * Groupe de boutons à bascule, chacun pressé ou non (là où `ChoiceGroup` n'en laisse qu'un) ; même aspect que lui,
 * `compact` pour le contrôle segmenté réduit.
 */
export function ToggleGroup<T extends string>({
  label,
  options,
  pressed,
  onToggle,
  compact = false,
}: {
  label: string;
  options: Toggle<T>[];
  pressed: ReadonlySet<T>;
  onToggle: (value: T) => void;
  compact?: boolean;
}) {
  return (
    <div className={`choice-group${compact ? ' compact' : ''}`} role="group" aria-label={label}>
      {options.map((option) => {
        const on = pressed.has(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            className={`choice${on ? ' checked' : ''}`}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onToggle(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
