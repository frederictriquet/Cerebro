import { plural, pluralize } from './format.ts';
import { href } from './route.ts';
import './findings.css';

export function FindingsLink({
  sessionId,
  count,
  onNavigate,
  compact = false,
}: {
  sessionId: string;
  count: number;
  onNavigate?: () => void;
  // Dense lists: « 3 findings » instead of « 3 findings de review à traiter ».
  compact?: boolean;
}) {
  if (count < 1) return null;
  return (
    <a
      className={compact ? 'findings-link compact' : 'findings-link'}
      href={href(`#/s/${sessionId}/findings`)}
      onClick={onNavigate}
      title="Ouvrir les findings de review et sélectionner ceux à transformer en tâches"
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h5" />
      </svg>
      {compact ? (
        <span>
          {count}
          <span className="findings-word"> {pluralize(count, 'finding')}</span>
        </span>
      ) : (
        `${plural(count, 'finding')} de review à traiter`
      )}
      <span className="findings-arrow" aria-hidden="true">
        ↗
      </span>
    </a>
  );
}
