import type { ReactNode } from 'react';

export interface Choice<T extends string> {
  value: T;
  label: ReactNode;
  danger?: boolean;
  title?: string;
  disabled?: boolean;
}

/**
 * Groupe de boutons à choix unique (remplace un <select>) ; `compact` : contrôle segmenté réduit ; `keepFocus` : un appui
 * à la souris ne prend pas le focus, de sorte que le champ qui l'avait n'est pas quitté (et enregistré) avant le clic.
 */
export function ChoiceGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
  disabled = false,
  keepFocus = false,
}: {
  label: string;
  value?: T | null;
  options: Choice<T>[];
  onChange: (v: T) => void;
  compact?: boolean;
  disabled?: boolean;
  keepFocus?: boolean;
}) {
  return (
    <div className={`choice-group${compact ? ' compact' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const checked = value !== null && value !== undefined && o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={checked}
            className={`choice${checked ? ' checked' : ''}${o.danger ? ' danger' : ''}`}
            title={o.title}
            disabled={disabled || o.disabled}
            onMouseDown={keepFocus ? (event) => event.preventDefault() : undefined}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
