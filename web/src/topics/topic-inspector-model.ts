import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { newsText } from '../../../shared/topic-news.ts';
import type { Synthesis, SynthesisVersion } from '../../../shared/topic-synthesis.ts';
import type { TopicSource } from '../../../shared/topics.ts';
import type { Task } from '../../../shared/types.ts';
import { taskLabel } from '../backlog/tasks.ts';
import { versionLine } from './topic-detail-model.ts';

// [SPEC-TP-7] The inspector of a topic: what a session reads of it, what it is linked to, and what happened to it.

export type InspectorTab = 'timeline' | 'links' | 'feed' | 'history';

/** The tabs of the right pane of the detail, « Chronologie » first. */
export const INSPECTOR_TABS: readonly { value: InspectorTab; label: string }[] = [
  { value: 'timeline', label: 'Chronologie' },
  { value: 'links', label: 'Liens' },
  { value: 'feed', label: 'Alimentation' },
  { value: 'history', label: 'Historique' },
];

/** What a subscribed session reads at its turns, in the words the code writes it, or why it reads nothing. */
export interface SessionPreview {
  note: string | null;
  /** The first turn after the subscription: the whole synthesis. */
  first: string | null;
  /** The turns after it: what the latest version added, when it added something. */
  next: string | null;
}

export function sessionPreview(
  topic: Pick<TopicListEntry, 'slug' | 'title' | 'status'>,
  synthesis: Synthesis | null,
  versions: readonly SynthesisVersion[] | null,
  injectNews: boolean | null,
): SessionPreview {
  const nothing = (note: string): SessionPreview => ({ note, first: null, next: null });
  if (topic.status === 'archived') return nothing('Ce topic est archivé : une session ne reçoit plus rien de lui.');
  if (injectNews === false)
    return nothing(
      'L’injection des nouveautés est décochée pour le projet de ce topic : ses sessions ne reçoivent rien à leurs tours (réglage « Topics du projet »).',
    );
  if (synthesis === null)
    return nothing('Pas encore de synthèse : une session abonnée ne reçoit rien tant que la première n’est pas faite.');
  const { slug, title } = topic;
  const added = versions?.[0]?.added ?? [];
  return {
    note: null,
    first: newsText([{ slug, title, kind: 'full', synthesis }]),
    next: added.length === 0 ? null : newsText([{ slug, title, kind: 'news', additions: added }]),
  };
}

/** The tasks a topic follows, by their words; one that is gone is told as such. */
export const linkedTasks = (
  sources: readonly TopicSource[],
  tasks: readonly Pick<Task, 'id' | 'text' | 'projectId'>[],
): { id: string; label: string; projectId: string | null }[] =>
  sources
    .filter((source) => source.kind === 'task')
    .map((source) => {
      const task = tasks.find((candidate) => candidate.id === source.ref);
      return task === undefined
        ? { id: source.ref, label: 'Tâche supprimée', projectId: null }
        : { id: task.id, label: taskLabel(task, 120), projectId: task.projectId };
    });

/** « C0123ABC » is a channel, « C0123ABC:1700000000.000100 » a thread of it. */
export const slackSourceLine = (ref: string): string => {
  const [channel = ref, thread] = ref.split(':');
  return thread === undefined ? `Canal ${channel}` : `Fil ${channel} · ${thread}`;
};

export interface HistoryEvent {
  key: string;
  at: number;
  text: string;
}

/**
 * What happened to a topic, the latest first: its creation, each version of its synthesis, the topics merged into it and
 * its own merge or archiving. `others`: the topics of the machine, to name the ones a merge involves.
 */
export function historyEvents(
  topic: Pick<TopicListEntry, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'mergedInto'>,
  versions: readonly SynthesisVersion[] | null,
  others: readonly Pick<TopicListEntry, 'id' | 'title' | 'updatedAt' | 'mergedInto'>[],
): HistoryEvent[] {
  const events: HistoryEvent[] = [{ key: 'created', at: topic.createdAt, text: 'Topic créé' }];
  for (const version of versions ?? [])
    events.push({
      key: `version-${version.version}`,
      at: version.createdAt,
      text: `Synthèse n° ${version.version} · ${versionLine(version)}`,
    });
  for (const other of others)
    if (other.mergedInto === topic.id)
      events.push({ key: `from-${other.id}`, at: other.updatedAt, text: `« ${other.title} » fusionné dans ce topic` });
  if (topic.mergedInto !== null) {
    const into = others.find((other) => other.id === topic.mergedInto);
    events.push({
      key: 'merged',
      at: topic.updatedAt,
      text: `Fusionné dans « ${into?.title ?? 'un topic supprimé'} »`,
    });
  } else if (topic.status === 'archived') events.push({ key: 'archived', at: topic.updatedAt, text: 'Archivé' });
  return events
    .map((event, rank) => ({ event, rank }))
    .sort((a, b) => b.event.at - a.event.at || b.rank - a.rank)
    .map(({ event }) => event);
}
