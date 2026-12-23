import { useState, type ReactNode } from 'react';
import type { LabelledItem, ScheduledGuards } from '../../../shared/scheduled.ts';
import type { Epic, Project, Session } from '../../../shared/types.ts';
import { RECURRENCE_KINDS, type RecurrenceKind } from '../../../shared/recurrence.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { LlmSelector, type LlmSelection } from '../LlmSelector.tsx';
import { PickerField } from '../PickerField.tsx';
import { projectPickerItems, type PickerItem } from '../picker.ts';
import { useStore } from '../store.tsx';
import { ToggleGroup } from '../ToggleGroup.tsx';
import {
  dayText,
  duplicateDraft,
  historyText,
  inputOf,
  patchOf,
  projectOfEpic,
  sessionChoices,
  type EditorDraft,
  type Execution,
  type NextRun,
} from './editor-model.ts';
import './agenda.css';

// [SPEC-AG-6] « Éditeur d'un élément » of the inspector: name, instruction, machine, hour, longest duration, recurrence,
// end, execution (a new session, or one imposed, with the state of each session offered), the guards, the precedence, the
// runs to come, how the last ones went, then « Lancer maintenant », « Dupliquer », « Supprimer », « Annuler » and
// « Enregistrer ». Button groups and search fields: no drop-down list.

const RECURRENCE_LABEL: Record<RecurrenceKind, string> = {
  once: 'Une fois',
  daily: 'Quotidienne',
  weekdays: 'Jours ouvrés',
  weekly: 'Hebdomadaire',
  cron: 'Cron',
};

const WEEKDAYS: { value: string; label: string; title: string }[] = [
  { value: '1', label: 'L', title: 'Lundi' },
  { value: '2', label: 'M', title: 'Mardi' },
  { value: '3', label: 'M', title: 'Mercredi' },
  { value: '4', label: 'J', title: 'Jeudi' },
  { value: '5', label: 'V', title: 'Vendredi' },
  { value: '6', label: 'S', title: 'Samedi' },
  { value: '7', label: 'D', title: 'Dimanche' },
];

const GUARDS: { key: keyof ScheduledGuards; label: string; imposedOnly: boolean }[] = [
  { key: 'catchUp', label: 'Rattraper au réveil de la machine', imposedOnly: false },
  { key: 'oneAtATime', label: 'Une exécution à la fois par session imposée', imposedOnly: true },
  {
    key: 'newSessionOverQuota',
    label: 'Si la session imposée dépasse le plafond : nouvelle session sur le compte le moins chargé',
    imposedOnly: true,
  },
  { key: 'confirmBefore', label: 'Demander confirmation avant de lancer', imposedOnly: false },
  { key: 'notifyOnFailure', label: 'Notifier en cas d’échec', imposedOnly: false },
];

/** « Le jour du » starts a month after today: the day the form was opened would end the recurrence at once. */
const END_OFFSET_MS = 30 * 86_400_000;

const KIND_LABEL = { template: 'Modèle récurrent', task: 'Tâche du backlog', epic: 'Epic' } as const;

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="ae-field">
      <span className="field-label">{label}</span>
      <div className="ae-control">{children}</div>
      {hint === undefined ? null : <span className="meta ae-hint">{hint}</span>}
    </div>
  );
}

/** What the machine does with the instruction when the session it is imposed on is not free ([SPEC-AG-3]). */
const IMPOSED_CASES = [
  'Occupée : l’exécution attend la fin du tour, 30 min au plus, puis passe au créneau suivant.',
  'En attente d’une réponse : rien n’est envoyé, une notification part, l’exécution passe au créneau suivant.',
  'En sommeil : une session inactive reçoit l’envoi telle quelle, une session terminée est d’abord reprise.',
  'Supprimée : une nouvelle session s’ouvre avec les réglages du projet, et une alerte prévient.',
];

export interface EditorActions {
  /** Creates the item (no `itemId`) or changes it; rejects with the message to show. */
  save: (draft: EditorDraft) => Promise<void>;
  remove: (itemId: string) => Promise<void>;
  runNow: (itemId: string) => Promise<void>;
}

export function AgendaEditor({
  initial,
  item,
  now,
  machineName,
  projects,
  sessions,
  epics,
  next,
  actions,
  onClose,
  onDuplicate,
}: {
  initial: EditorDraft;
  /** The stored item that is changed: its history is shown; null for a new one. */
  item: LabelledItem | null;
  now: number;
  machineName: string;
  projects: readonly Project[];
  sessions: readonly Session[];
  epics: readonly Epic[];
  /** The runs of the item that have not started. */
  next: readonly NextRun[];
  actions: EditorActions;
  onClose: () => void;
  /** A copy of a model is another form: the screen opens it. */
  onDuplicate: (draft: EditorDraft) => void;
}) {
  const { agents } = useStore();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Partial<EditorDraft>): void => setDraft((current) => ({ ...current, ...patch }));

  const attempt = async (act: () => Promise<void>, done: string | null): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await act();
      if (done !== null) setNotice(done);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Enregistrement impossible');
    } finally {
      setBusy(false);
    }
  };
  const save = (): void => {
    const check = draft.itemId === null ? inputOf(draft) : patchOf(draft);
    if ('error' in check) {
      setError(check.error);
      setNotice(null);
      return;
    }
    void attempt(async () => {
      await actions.save(draft);
      onClose();
    }, null);
  };

  const model = draft.kind === 'template';
  const once = draft.recurrence === 'once';
  const imposed = draft.execution === 'imposed-session';
  const copy = duplicateDraft(draft);
  const project = projects.find((candidate) => candidate.id === draft.projectId);
  const sessionItems = sessionChoices(
    sessions,
    projects,
    now,
    draft.kind === 'epic' ? projectOfEpic(epics, draft.epicId) : null,
  );
  const sessionItem = sessionItems.find((candidate) => candidate.id === draft.sessionId);
  const projectItems: PickerItem[] = [
    ...(imposed ? [{ id: '', label: 'Celui de la session', detail: 'Le projet de la session imposée' }] : []),
    ...projectPickerItems(projects),
  ];
  const projectDefaults: LlmSelection = project?.sessionDefaults ?? { agent: 'claude', model: null, effort: null };
  const history = item === null ? null : historyText(item.history);

  return (
    <aside className="space-inspector agenda-editor" aria-label="Éditeur d’un élément planifié">
      <div className="space-inspector-head">
        <strong>{model ? (draft.title.trim() === '' ? 'Nouveau modèle' : draft.title) : draft.label}</strong>
        <span className="pill status idle">{KIND_LABEL[draft.kind]}</span>
      </div>

      {model ? (
        <>
          <Field label="Nom">
            <input
              type="text"
              aria-label="Nom"
              value={draft.title}
              disabled={busy}
              onChange={(event) => set({ title: event.target.value })}
            />
          </Field>
          <Field label="Consigne">
            <textarea
              aria-label="Consigne"
              value={draft.instructions}
              disabled={busy}
              onChange={(event) => set({ instructions: event.target.value })}
            />
          </Field>
        </>
      ) : (
        <p className="meta ae-hint">
          {draft.kind === 'task' ? 'La tâche' : 'L’epic'} garde son nom et sa consigne, ceux du backlog.
        </p>
      )}

      <Field
        label="Machine"
        hint="Un élément vit dans la base de la machine affichée ; pour en créer sur une autre, l’afficher."
      >
        <span className="ae-value">{machineName}</span>
      </Field>

      {model ? (
        <Field label="Projet">
          <PickerField
            label="Projet"
            value={project?.name ?? (imposed ? 'Celui de la session' : 'À choisir')}
            items={projectItems}
            disabled={busy}
            onPick={(picked) => set({ projectId: picked.id === '' ? null : picked.id })}
            placeholder="Chercher un projet"
          />
        </Field>
      ) : null}

      {model ? (
        <Field label="Récurrence">
          <ChoiceGroup
            compact
            label="Récurrence"
            value={draft.recurrence}
            disabled={busy}
            options={RECURRENCE_KINDS.map((kind) => ({ value: kind, label: RECURRENCE_LABEL[kind] }))}
            onChange={(recurrence) => set({ recurrence })}
          />
        </Field>
      ) : null}

      <div className="ae-row">
        {once ? (
          <Field label="Jour">
            <input
              type="date"
              aria-label="Jour"
              value={draft.date}
              disabled={busy}
              onChange={(event) => set({ date: event.target.value })}
            />
          </Field>
        ) : null}
        {draft.recurrence === 'cron' ? null : (
          <Field label="Heure">
            <input
              type="time"
              aria-label="Heure"
              value={draft.time}
              disabled={busy}
              onChange={(event) => set({ time: event.target.value })}
            />
          </Field>
        )}
        {model ? (
          <Field label="Durée max. (min)">
            <input
              type="number"
              aria-label="Durée maximale en minutes"
              min={1}
              max={1440}
              value={draft.maxMinutes}
              placeholder="Sans limite"
              disabled={busy}
              onChange={(event) => set({ maxMinutes: event.target.value })}
            />
          </Field>
        ) : null}
      </div>

      {draft.recurrence === 'weekly' ? (
        <Field label="Jours">
          <ToggleGroup
            compact
            label="Jours de la semaine"
            options={WEEKDAYS}
            pressed={new Set(draft.days.map(String))}
            onToggle={(value) => {
              const day = Number(value);
              set({
                days: draft.days.includes(day) ? draft.days.filter((each) => each !== day) : [...draft.days, day],
              });
            }}
          />
        </Field>
      ) : null}

      {draft.recurrence === 'cron' ? (
        <Field label="Expression cron" hint="Cinq champs : minute, heure, jour du mois, mois, jour de la semaine.">
          <input
            type="text"
            aria-label="Expression cron"
            value={draft.cron}
            placeholder="30 8 * * 1-5"
            disabled={busy}
            onChange={(event) => set({ cron: event.target.value })}
          />
        </Field>
      ) : null}

      {once ? null : (
        <Field label="Fin">
          <div className="ae-row">
            <ChoiceGroup
              compact
              label="Fin de la récurrence"
              value={draft.end === '' ? 'never' : 'on'}
              disabled={busy}
              options={[
                { value: 'never', label: 'Jamais' },
                { value: 'on', label: 'Le jour du' },
              ]}
              onChange={(value) => set({ end: value === 'never' ? '' : dayText(now + END_OFFSET_MS) })}
            />
            {draft.end === '' ? null : (
              <input
                type="date"
                aria-label="Dernier jour"
                value={draft.end}
                disabled={busy}
                onChange={(event) => set({ end: event.target.value })}
              />
            )}
          </div>
        </Field>
      )}

      {draft.kind === 'task' ? (
        <Field label="Exécution">
          <span className="ae-value">Par la file du backlog, avec les réglages de la tâche</span>
        </Field>
      ) : (
        <Field label="Exécution">
          {draft.kind === 'epic' ? null : (
            <ChoiceGroup<Execution>
              compact
              label="Exécution"
              value={draft.execution}
              disabled={busy}
              options={[
                { value: 'new-session', label: 'Nouvelle session' },
                { value: 'imposed-session', label: 'Session imposée' },
              ]}
              onChange={(execution) => set({ execution })}
            />
          )}
          {imposed ? (
            <>
              <PickerField
                label="Session"
                value={sessionItem?.label ?? 'À choisir'}
                items={sessionItems}
                disabled={busy}
                placeholder="Chercher une session"
                emptyText="Aucune session"
                onPick={(picked) => set({ sessionId: picked.id })}
              />
              {sessionItem?.detail === undefined ? null : <span className="meta ae-hint">{sessionItem.detail}</span>}
              <ul className="ae-cases" aria-label="Cas de la session imposée">
                {IMPOSED_CASES.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <ChoiceGroup
                compact
                label="Réglages de la session"
                value={draft.ownSettings ? 'own' : 'project'}
                disabled={busy}
                options={[
                  { value: 'project', label: 'Ceux du projet' },
                  { value: 'own', label: 'Propres à ce modèle' },
                ]}
                onChange={(value) => set({ ownSettings: value === 'own' })}
              />
              <LlmSelector
                agents={agents}
                value={
                  draft.ownSettings ? { agent: draft.agent, model: draft.model, effort: draft.effort } : projectDefaults
                }
                disabled={busy || !draft.ownSettings}
                onChange={(selection) =>
                  set({ agent: selection.agent, model: selection.model, effort: selection.effort })
                }
              />
            </>
          )}
        </Field>
      )}

      <Field label="Garde-fous">
        <div className="ae-guards">
          {GUARDS.filter((guard) => imposed || !guard.imposedOnly).map((guard) => (
            <label key={guard.key} className="slack-toggle">
              <input
                type="checkbox"
                checked={draft.guards[guard.key] === true}
                disabled={busy}
                onChange={(event) => set({ guards: { ...draft.guards, [guard.key]: event.target.checked } })}
              />
              {guard.label}
            </label>
          ))}
          <label className="slack-toggle">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={busy}
              onChange={(event) => set({ enabled: event.target.checked })}
            />
            Élément actif
          </label>
        </div>
      </Field>

      <p className="meta ae-hint">
        Précédence : la machine fixe les plafonds (sessions simultanées, quota), le projet les valeurs par défaut ;
        l’élément modifie ces valeurs sans dépasser les plafonds.
      </p>

      {item === null ? null : (
        <>
          <Field label="Prochaines exécutions">
            {next.length === 0 ? (
              <span className="meta">Aucune exécution à venir.</span>
            ) : (
              <ul className="ae-next" aria-label="Prochaines exécutions">
                {next.map((run) => (
                  <li key={run.id}>
                    {run.when}
                    {run.state === null ? null : <span className="meta"> · {run.state}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Field>
          {history === null ? null : (
            <Field label="Historique">
              <span className="ae-value">{history}</span>
            </Field>
          )}
        </>
      )}

      {item === null ? null : (
        <div className="ae-actions">
          <button
            type="button"
            className="btn"
            disabled={busy || !draft.enabled}
            title="Démarre une exécution tout de suite, hors de la récurrence"
            onClick={() =>
              void attempt(() => actions.runNow(item.id), 'Exécution demandée : le planificateur la prend.')
            }
          >
            Lancer maintenant
          </button>
          {copy === null ? null : (
            <button type="button" className="btn" disabled={busy} onClick={() => onDuplicate(copy)}>
              Dupliquer
            </button>
          )}
          {confirmDelete ? (
            <>
              <button
                type="button"
                className="btn danger-ghost"
                disabled={busy}
                onClick={() =>
                  void attempt(async () => {
                    await actions.remove(item.id);
                    onClose();
                  }, null)
                }
              >
                Confirmer la suppression
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setConfirmDelete(false)}>
                Garder
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn danger-ghost"
              disabled={busy}
              title="Supprime l’élément et ses exécutions ; les sessions qu’elles ont ouvertes restent"
              onClick={() => setConfirmDelete(true)}
            >
              Supprimer
            </button>
          )}
        </div>
      )}

      {/* The refusal, the notice and the buttons that save stay in view whatever the scroll of this long form. */}
      <div className="ae-footer">
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {notice === null ? null : (
          <p className="state-note" role="status">
            {notice}
          </p>
        )}
        <div className="ae-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={save}>
            Enregistrer
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Annuler
          </button>
        </div>
      </div>
    </aside>
  );
}
