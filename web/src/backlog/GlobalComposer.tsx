import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { createGlobalEpic, createGlobalTask } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { isSubmitShortcut, SUBMIT_HINT } from '../keys.ts';
import { EpicChoice } from './EpicChoice.tsx';
import { EpicForm } from './EpicForm.tsx';
import { useGlobalBacklog } from './global-context.ts';
import './backlog.css';

// [SPEC-UI-6] The entry of an idea in the global backlog, on one line like the one of a project: the text, the due
// date, the epic, « Nouvel epic » and « Ajouter ». No mode, no image: the idea becomes a task once dispatched.
export function GlobalComposer() {
  const { epics, reload, reportError } = useGlobalBacklog();
  const epicIds = new Set(epics.map((e) => e.id));
  const [draft, setDraft] = useState('');
  const [draftEpic, setDraftEpic] = useState('');
  const [draftDue, setDraftDue] = useState('');
  const [creatingEpic, setCreatingEpic] = useState(false);
  const selectedEpic = epicIds.has(draftEpic) ? draftEpic : '';
  const { run: addTask, busy } = useAsyncAction(
    async () => {
      await createGlobalTask(draft, selectedEpic === '' ? null : selectedEpic, draftDue === '' ? null : draftDue);
      setDraft('');
      setDraftDue('');
      await reload();
    },
    { fallback: 'Ajout impossible', onError: reportError },
  );
  const add = async (): Promise<void> => {
    if (busy || draft.trim() === '') return;
    await addTask();
  };
  return (
    <>
      <div className="backlog-entry">
        <form
          className="backlog-entry-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void add();
          }}
        >
          <textarea
            className="backlog-entry-text"
            rows={1}
            value={draft}
            disabled={busy}
            placeholder={`Nouvelle tâche (${SUBMIT_HINT} pour ajouter)`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
              if (isSubmitShortcut(e)) {
                e.preventDefault();
                void add();
              }
            }}
          />
          <input
            type="date"
            value={draftDue}
            aria-label="Échéance de la tâche"
            title="Échéance (facultative) : les tâches se présentent par échéance croissante"
            onChange={(e) => setDraftDue(e.target.value)}
          />
          <EpicChoice epics={epics} value={selectedEpic} onChange={setDraftEpic} />
          <button type="button" className="btn" onClick={() => setCreatingEpic((v) => !v)} aria-expanded={creatingEpic}>
            Nouvel epic
          </button>
          <button type="submit" className="btn primary" disabled={busy || draft.trim() === ''}>
            Ajouter
          </button>
        </form>
      </div>
      {creatingEpic ? (
        <EpicForm
          submitLabel="Créer l'epic"
          withDueDate
          onCancel={() => setCreatingEpic(false)}
          onSubmit={async (title, description, dueDate) => {
            await createGlobalEpic(title, description, dueDate);
            setCreatingEpic(false);
            await reload();
          }}
        />
      ) : null}
    </>
  );
}
