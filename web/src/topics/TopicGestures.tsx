import { useState, type FormEvent } from 'react';
import { sessionPickerItems } from '../backlog/pickers.ts';
import { PickAndConfirm } from '../PickerField.tsx';
import { useStore } from '../store.tsx';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { InjectIcon, SlackIcon, TaskIcon } from './TopicIcons.tsx';
import type { TopicGestures } from './useTopicGestures.ts';

// [SPEC-TP-7] The row of gestures in the header of a topic: icons, the words are their tooltip and their accessible name.

/** « Créer une tâche »: a line of text, the title of the topic to start from, then « Créer ». */
export function TopicTaskForm({
  defaultText,
  busy,
  onCreate,
}: {
  defaultText: string;
  busy: boolean;
  onCreate: (text: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(defaultText);
  if (!open)
    return (
      <button
        type="button"
        className="btn icon-gesture"
        aria-label="Créer une tâche"
        title="Créer une tâche"
        onClick={() => setOpen(true)}
      >
        <TaskIcon />
      </button>
    );
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || text.trim() === '') return;
    if (await onCreate(text)) setOpen(false);
  };
  return (
    <form className="topic-task-form" onSubmit={(event) => void submit(event)}>
      <input
        type="text"
        aria-label="Texte de la tâche"
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="btn primary" disabled={busy || text.trim() === ''}>
        Créer
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setOpen(false);
          setText(defaultText);
        }}
      >
        Annuler
      </button>
    </form>
  );
}

export function TopicGesturesRow({
  topic,
  hasSynthesis,
  gestures,
}: {
  topic: TopicListEntry;
  hasSynthesis: boolean;
  gestures: TopicGestures;
}) {
  const { sessions } = useStore();
  // A session that has ended reads no next turn; one that is subscribed already is not offered again.
  const open = sessions
    .filter((session) => session.status !== 'exited' && !topic.subscribers.includes(session.id))
    .sort((a, b) => b.createdAt - a.createdAt);
  return (
    <div className="topic-detail-actions">
      <PickAndConfirm
        opener="Injecter dans une session…"
        openerIcon={<InjectIcon />}
        label="Session à abonner"
        items={sessionPickerItems(open)}
        confirmLabel="Abonner"
        failure="Abonnement impossible"
        emptyText="Aucune session en cours"
        onError={gestures.setError}
        onConfirm={(item) => gestures.subscribe(item.id)}
      />
      <TopicTaskForm defaultText={topic.title} busy={gestures.busy} onCreate={gestures.createTask} />
      {hasSynthesis ? (
        <button
          type="button"
          className="btn icon-gesture"
          aria-label="Résumer sur Slack"
          title="Résumer sur Slack"
          disabled={gestures.busy}
          onClick={() => void gestures.summarize()}
        >
          <SlackIcon />
        </button>
      ) : null}
    </div>
  );
}
