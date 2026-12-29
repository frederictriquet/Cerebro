import { AttentionPanel } from '../attention/AttentionPanel.tsx';
import { attentionCounts, needsAttention, plural } from '../format.ts';
import { integrationsToSettle } from '../integrations/integration-model.ts';
import { useIntegrations } from '../integrations/context.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { Popover } from './Popover.tsx';

/**
 * [SPEC-UI-3] Bell of the top bar: sessions of every project that stop for the user, the held integrations and
 * the held updates of copies. A question tints it orange; it opens the « À traiter » panel (the one of the home) with the direct answers.
 */
export function BellButton({ activeSessionId }: { activeSessionId: string | null }) {
  const { sessions } = useStore();
  const attention = sessions.filter(needsAttention);
  const { waiting } = attentionCounts(sessions);
  const entries = integrationsToSettle(useIntegrations().pending, null, useNow());
  const held = entries.length;
  const updates = entries.filter((entry) => entry.run.update !== undefined).length;
  const total = attention.length + held;
  const tone = waiting + held > 0 ? 'waiting' : 'idle';
  const parts = [
    ...(attention.length === 0
      ? []
      : [`${plural(attention.length, 'session')}${waiting > 0 ? `, dont ${plural(waiting, 'question')}` : ''}`]),
    ...(held === updates ? [] : [plural(held - updates, 'intégration bloquée', 'intégrations bloquées')]),
    ...(updates === 0 ? [] : [plural(updates, 'mise à jour de copie bloquée', 'mises à jour de copie bloquées')]),
  ];
  const label = `À traiter : ${parts.length === 0 ? 'rien pour le moment' : parts.join(' ; ')}`;

  return (
    <Popover
      label="À traiter"
      className="bell"
      trigger={({ open, toggle, panelId }) => (
        <button
          type="button"
          className={`topbar-button bell-button${total > 0 ? ` alert ${tone}` : ''}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={label}
          title={label}
          onClick={toggle}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
          {total > 0 ? <span className="topbar-count">{total}</span> : null}
          <span className="topbar-label">à traiter</span>
        </button>
      )}
    >
      {(close) => <AttentionPanel activeSessionId={activeSessionId} onNavigate={close} />}
    </Popover>
  );
}
