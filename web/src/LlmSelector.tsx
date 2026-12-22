import { useEffect, type ReactNode } from 'react';
import { AgentLabel } from './AgentLabel.tsx';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { defaultEffort, llmChoices, type LlmSelection } from './llm-choices.ts';
import { useStore } from './store.tsx';
import type { AgentInfo, Effort } from '../../shared/types.ts';

export { defaultEffort, llmChoices, type LlmSelection };

/** Shared layout and model/effort transitions; each form owns its persistence. */
export function LlmSelector({
  agents,
  value,
  defaults,
  onChange,
  disabled = false,
  children,
}: {
  agents: AgentInfo[];
  value: LlmSelection;
  defaults?: LlmSelection;
  onChange: (selection: LlmSelection) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { refreshAgents, agentsRefreshing: refreshing, agentsRefreshError: refreshError, watchAgents } = useStore();
  const available = agents.filter((item) => item.available);
  const refresh = () => void refreshAgents().catch(() => {});
  // The retry loop lives in the store: one per page, however many selectors are mounted.
  useEffect(() => watchAgents(), [watchAgents]);
  // [SPEC UI web › Vue projet] No default choice: the shown model and effort are always explicit.
  const { models, efforts, model, effort } = llmChoices(agents, value);
  // Choix enregistrés absents du catalogue : affichés désactivés plutôt que perdus.
  const missingModel = value.model !== null && !models.some((item) => item.value === value.model) ? value.model : null;
  const missingEffort = value.effort !== null && !efforts.includes(value.effort) ? value.effort : null;
  return (
    <div className="tuning-row">
      <div className="tuning">
        <span className="field-label">Agent</span>
        {available.length === 0 ? (
          <span className="tuning-empty">
            <span className="muted">Aucun agent disponible</span>
            <button type="button" className="btn" disabled={refreshing} onClick={refresh}>
              {refreshing ? 'Rafraîchissement…' : 'Rafraîchir'}
            </button>
            {refreshError ? <span className="form-error">{refreshError}</span> : null}
          </span>
        ) : (
          <ChoiceGroup
            compact
            label="Agent"
            value={value.agent}
            disabled={disabled}
            options={[
              ...(!available.some((item) => item.agent === value.agent)
                ? [
                    {
                      value: value.agent,
                      label: <AgentLabel agent={value.agent} />,
                      title: 'Agent indisponible',
                      disabled: true,
                    },
                  ]
                : []),
              ...available.map((item) => ({ value: item.agent, label: <AgentLabel agent={item.agent} /> })),
            ]}
            onChange={(agent) => {
              if (agent === value.agent) return;
              onChange({
                agent,
                model: agent === defaults?.agent ? defaults.model : null,
                effort: agent === defaults?.agent ? defaults.effort : null,
              });
            }}
          />
        )}
      </div>
      {models.length > 0 || missingModel !== null ? (
        <div className="tuning">
          <span className="field-label">Modèle</span>
          <ChoiceGroup
            compact
            label="Modèle"
            value={model ?? ''}
            disabled={disabled}
            options={[
              ...(missingModel !== null
                ? [{ value: missingModel, label: missingModel, title: 'Modèle hors catalogue', disabled: true }]
                : []),
              ...models.map((item) => ({ value: item.value, label: item.label, title: item.description || undefined })),
            ]}
            onChange={(selected) => {
              const supported = models.find((item) => item.value === selected)?.efforts ?? [];
              onChange({
                ...value,
                model: selected,
                effort: effort !== null && supported.includes(effort) ? effort : defaultEffort(supported),
              });
            }}
          />
        </div>
      ) : null}
      {efforts.length > 0 || missingEffort !== null ? (
        <div className="tuning">
          <span className="field-label">Effort</span>
          <ChoiceGroup<Effort | ''>
            compact
            label="Effort"
            value={effort ?? ''}
            disabled={disabled}
            options={[
              ...(missingEffort !== null
                ? [{ value: missingEffort, label: missingEffort, title: 'Effort hors catalogue', disabled: true }]
                : []),
              ...efforts.map((item) => ({ value: item, label: item })),
            ]}
            onChange={(selected) => onChange({ ...value, model, effort: selected || null })}
          />
        </div>
      ) : null}
      {children}
    </div>
  );
}
