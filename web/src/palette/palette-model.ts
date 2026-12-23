import type { GlobalEpic, GlobalTask } from '../../../shared/backlog.ts';
import type { CalendarEvent } from '../../../shared/machine.ts';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import { parseSynthesis } from '../../../shared/topic-synthesis.ts';
import type { Epic, Project, Session, Task } from '../../../shared/types.ts';
import { dayName, meetingDays } from '../agenda/model.ts';
import { taskCode, taskTitle } from '../backlog/tasks.ts';
import { alertKey, clock } from '../calendar.ts';
import { lastContribution } from '../topics/topic-list-model.ts';
import {
  AGENT_LABEL,
  displayStatus,
  needsAttention,
  sessionTitle,
  STATUS_LABEL,
  TASK_STATUS_LABEL,
  truncate,
} from '../format.ts';

// [SPEC-UI-11] [SPEC-TP-7] What the palette searches and offers: sessions, tasks (the global backlog included), topics
// and meetings of every project, then the actions that take the typed text. Pure functions: the window (Palette.tsx)
// only shows what they return.

export type PaletteGroup = 'sessions' | 'tasks' | 'topics' | 'agenda' | 'actions';
export type PaletteFilter = 'all' | PaletteGroup;

/** The filters in the order that Tab goes through them. */
export const FILTERS: readonly { id: PaletteFilter; label: string }[] = [
  { id: 'all', label: 'Tout' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'tasks', label: 'Tâches' },
  { id: 'topics', label: 'Topics' },
  { id: 'agenda', label: 'Agenda' },
  { id: 'actions', label: 'Actions' },
];

/** What the line of a task of the global backlog says in place of a project name. */
export const GLOBAL_BACKLOG_LABEL = 'Backlog global';

const GROUP_LABEL: Record<PaletteGroup, string> = {
  sessions: 'Sessions',
  tasks: 'Tâches',
  topics: 'Topics',
  agenda: 'Agenda',
  actions: 'Actions',
};

/** Results of each group in « Tout », and in a filter of its own. */
export const ALL_LIMIT = 5;
export const FILTER_LIMIT = 50;

/** What Enter does with an entry. An action says what it writes in its own title and meta line. */
export type PaletteTarget =
  | { kind: 'session'; sessionId: string }
  | { kind: 'task'; projectId: string; taskId: string }
  /** A task of the global backlog: opens the Tâches space of « Tous » on it. */
  | { kind: 'global-task'; taskId: string }
  /** A topic: opens the Topics space of its project (the scope of the palette when it has none) on it. */
  | { kind: 'topic'; projectId: string | null; topicId: string }
  | { kind: 'meeting'; key: string }
  /** Opens the window « Nouvelle session » with `prompt` in the field. Never launches. */
  | { kind: 'new-session'; prompt: string }
  /** Adds a task to the backlog of `projectId`, or to the global backlog when null. */
  | { kind: 'add-task'; projectId: string | null; text: string }
  /** Opens the editor of the Agenda on a new recurring model that starts from `text`. Saves nothing. */
  | { kind: 'plan-recurring'; text: string };

export interface PaletteEntry {
  id: string;
  group: PaletteGroup;
  title: string;
  /** Second line: project, agent, code, epic, steps, a decision, hours, or what the action does. */
  meta: string;
  /** What the action does and what it leaves alone, for the hover; empty for the rows that need no more than `meta`. */
  help: string;
  /** End of the row: a status, a count, or « aller à ». */
  tail: string;
  /** `pill`: the tail is drawn as a pill, in the color of `tone` (the classes of `.pill`: `status waiting`…). */
  tailStyle: 'pill' | 'text';
  tone: string;
  /** The tail asks for the attention of the user. */
  attention: boolean;
  /** The tail is the shortcut that runs the entry (the window names it, it depends on the platform). */
  submitKey: boolean;
  /** 1 for what is open or waits for the user: it comes before the rest when the scores tie. */
  priority: number;
  /** Tie-break after the priority: the greater first (a date for sessions and tasks, the start of a meeting reversed). */
  rank: number;
  target: PaletteTarget;
  foldedTitle: string;
  foldedExtra: string;
}

/** Lower case without accents: « Récurrence » is found by « recu ». */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The words of a query, folded: each one must be found. */
export function queryTokens(query: string): string[] {
  return fold(query)
    .split(/\s+/)
    .filter((token) => token !== '');
}

function entry(
  fields: Omit<
    PaletteEntry,
    'foldedTitle' | 'foldedExtra' | 'attention' | 'submitKey' | 'help' | 'tailStyle' | 'tone'
  > & {
    extra?: string;
    attention?: boolean;
    submitKey?: boolean;
    help?: string;
    tailStyle?: PaletteEntry['tailStyle'];
    tone?: string;
  },
): PaletteEntry {
  const {
    extra = '',
    attention = false,
    submitKey = false,
    help = '',
    tailStyle = 'text',
    tone = '',
    ...rest
  } = fields;
  return {
    ...rest,
    attention,
    submitKey,
    help,
    tailStyle,
    tone,
    foldedTitle: fold(rest.title),
    foldedExtra: fold(`${rest.meta} ${extra}`),
  };
}

export interface PaletteData {
  sessions: readonly Session[];
  tasks: readonly Task[];
  epics: readonly Epic[];
  projects: readonly Pick<Project, 'id' | 'name'>[];
  /** The global backlog, as last read: its tasks are searched with the tasks of the projects. */
  globalTasks: readonly GlobalTask[];
  globalEpics: readonly GlobalEpic[];
  /** The topics of every project, archived ones included, as last read; none on a machine without topics. */
  topics: readonly Pick<
    TopicListEntry,
    | 'id'
    | 'title'
    | 'description'
    | 'keywords'
    | 'status'
    | 'projectId'
    | 'followed'
    | 'unseen'
    | 'items'
    | 'synthesis'
    | 'lastContributionAt'
    | 'updatedAt'
  >[];
  /** The meetings read from the calendar of the machine; none when it is not configured. */
  events: readonly CalendarEvent[];
  now: number;
}

/** « 2 sur 4 étapes » (« 0 sur 1 étape ») for a session or a task split into steps; nothing when it has none. */
function stepsText(done: number | undefined, total: number | undefined): string {
  return done === undefined || total === undefined || total <= 0
    ? ''
    : `${done} sur ${total} ${total > 1 ? 'étapes' : 'étape'}`;
}

/** The latest decision of the synthesis of a topic, « décision D6 : … », cut for a line of the palette. */
function lastDecision(synthesis: string | null): string {
  const decision = parseSynthesis(synthesis)?.decisions.at(-1);
  return decision === undefined ? '' : `décision ${decision.id} : ${truncate(decision.statement, 90)}`;
}

/** The entries to search, by group. Actions come apart: they depend on the text typed. */
export function paletteEntries(data: PaletteData): Record<Exclude<PaletteGroup, 'actions'>, PaletteEntry[]> {
  const projectName = (id: string): string => data.projects.find((project) => project.id === id)?.name ?? '';
  const epicTitle = (id: string | null): string | undefined =>
    id === null ? undefined : data.epics.find((epic) => epic.id === id)?.title;

  const globalEpicTitle = (id: string | null): string | undefined =>
    id === null ? undefined : data.globalEpics.find((epic) => epic.id === id)?.title;

  const sessions = data.sessions.map((session) => {
    const attention = needsAttention(session);
    return entry({
      id: `session:${session.id}`,
      group: 'sessions',
      title: sessionTitle(session.title),
      meta: [
        projectName(session.projectId),
        AGENT_LABEL[session.agent],
        stepsText(session.subtasks?.done, session.subtasks?.total),
      ]
        .filter((part) => part !== '')
        .join(' · '),
      tail: (attention ? 'À traiter' : STATUS_LABEL[displayStatus(session, data.now)]).toLocaleLowerCase('fr'),
      tailStyle: 'pill',
      tone: `status ${attention ? 'waiting' : displayStatus(session, data.now)}`,
      attention,
      priority: attention ? 1 : 0,
      rank: session.updatedAt,
      target: { kind: 'session', sessionId: session.id },
      extra: truncate(session.prompt, 400),
    });
  });

  const tasks = data.tasks.map((task) => {
    return entry({
      id: `task:${task.id}`,
      group: 'tasks',
      title: taskTitle(task.text),
      meta: [
        taskCode(task),
        projectName(task.projectId),
        epicTitle(task.epicId) ?? 'sans epic',
        stepsText(task.triage?.subtasksDone, task.triage?.subtasksTotal),
      ]
        .filter((part) => part !== '')
        .join(' · '),
      tail: TASK_STATUS_LABEL[task.status].toLocaleLowerCase('fr'),
      tailStyle: 'pill',
      tone: `task-status ${task.status}`,
      priority: task.status === 'done' ? 0 : 1,
      rank: task.updatedAt,
      target: { kind: 'task', projectId: task.projectId, taskId: task.id },
      extra: truncate(task.text, 400),
    });
  });

  // An idea of the global backlog waits for a dispatch into a project: it has no status, its line says so.
  const globalTasks = data.globalTasks.map((task) =>
    entry({
      id: `global-task:${task.id}`,
      group: 'tasks',
      title: taskTitle(task.text),
      meta: `${taskCode(task)} · ${GLOBAL_BACKLOG_LABEL} · ${globalEpicTitle(task.epicId) ?? 'sans epic'}`,
      tail: 'à dispatcher',
      tailStyle: 'pill',
      priority: 1,
      rank: task.updatedAt,
      target: { kind: 'global-task', taskId: task.id },
      extra: truncate(task.text, 400),
    }),
  );

  // A topic with news for the user says how many; an archived one says so and comes after the active ones; the others
  // count their contributions. Its line gives its latest decision, or when it last received a contribution.
  const topics = data.topics.map((topic) => {
    const news = topic.status === 'active' && topic.followed ? topic.unseen : 0;
    const decision = lastDecision(topic.synthesis);
    return entry({
      id: `topic:${topic.id}`,
      group: 'topics',
      title: topic.title,
      meta: [
        topic.projectId === null ? 'sans projet' : projectName(topic.projectId),
        decision !== '' ? decision : lastContribution(topic, data.now),
      ]
        .filter((part) => part !== '')
        .join(' · '),
      tail:
        news > 0
          ? `+${news}`
          : topic.status === 'archived'
            ? 'archivé'
            : `${topic.items} ${topic.items > 1 ? 'contributions' : 'contribution'}`,
      tailStyle: news > 0 || topic.status === 'archived' ? 'pill' : 'text',
      tone: news > 0 ? 'accent' : '',
      priority: topic.status === 'active' ? 1 : 0,
      rank: topic.lastContributionAt ?? topic.updatedAt,
      target: { kind: 'topic', projectId: topic.projectId, topicId: topic.id },
      extra: truncate(`${topic.description} ${topic.keywords.join(' ')}`, 400),
    });
  });

  const agenda = meetingDays(data.events, data.now).flatMap((day) =>
    day.events.map((event) =>
      entry({
        id: `meeting:${alertKey(event)}`,
        group: 'agenda',
        title: event.title,
        meta: `${dayName(event.start, data.now)} · ${clock(event.start)}–${clock(event.end)}`,
        tail: 'aller à',
        priority: 0,
        rank: -event.start,
        target: { kind: 'meeting', key: alertKey(event) },
      }),
    ),
  );

  return { sessions, tasks: [...tasks, ...globalTasks], topics, agenda };
}

/** The scope of the top bar when the palette opens: a project, or every project. */
export interface PaletteScope {
  projectId: string | null;
  projectName: string | null;
}

/**
 * The actions that take the typed text: « Nouvelle session avec ce texte… » opens the window with the text,
 * « Planifier une tâche récurrente… » opens the editor of the Agenda with the text as the instructions of a new model,
 * and « Ajouter au backlog » writes a task, in the backlog of the project of the scope or in the global backlog. The
 * first one is the one that writes nothing: it is the one Enter reaches first when nothing else matches. None without
 * text. « Planifier… » comes second so that Enter keeps reaching the same action (choice of the lot 6 complement).
 */
export function actionEntries(query: string, scope: PaletteScope): PaletteEntry[] {
  const text = query.trim();
  const project = scope.projectId !== null && scope.projectName !== null ? scope : null;
  if (text === '') return [];
  return [
    entry({
      id: 'action:new-session',
      group: 'actions',
      title: 'Nouvelle session avec ce texte…',
      meta: 'ouvre « Nouvelle session », prompt prérempli',
      help: 'Ouvre la fenêtre avec le texte dans le prompt ; rien n’est lancé avant votre clic.',
      tail: '',
      submitKey: true,
      priority: 0,
      rank: 0,
      target: { kind: 'new-session', prompt: text },
    }),
    entry({
      id: 'action:plan-recurring',
      group: 'actions',
      title: 'Planifier une tâche récurrente…',
      meta: 'ouvre l’éditeur de l’Agenda',
      help: `Ouvre l’éditeur avec « ${truncate(text, 60)} » comme consigne d’un nouveau modèle ; rien n’est planifié avant l’enregistrement.`,
      tail: '',
      priority: 0,
      rank: 0,
      target: { kind: 'plan-recurring', text },
    }),
    entry({
      id: 'action:add-task',
      group: 'actions',
      title: `Ajouter au backlog : « ${truncate(text, 80)} »`,
      meta: `${project?.projectName ?? GLOBAL_BACKLOG_LABEL} · tâche sans epic`,
      tail: 'action',
      tailStyle: 'pill',
      priority: 0,
      rank: 0,
      target: { kind: 'add-task', projectId: project?.projectId ?? null, text },
    }),
  ];
}

function atWordStart(folded: string, token: string): boolean {
  for (let from = 0; ;) {
    const at = folded.indexOf(token, from);
    if (at === -1) return false;
    if (at === 0 || !/[\p{L}\p{N}]/u.test(folded.charAt(at - 1))) return true;
    from = at + 1;
  }
}

/** Every word of the query must be found, in the title or in the rest. Null: no match. Higher: closer to the start. */
export function scoreEntry(item: PaletteEntry, tokens: readonly string[]): number | null {
  let score = 0;
  for (const token of tokens) {
    if (item.foldedTitle.startsWith(token)) score += 6;
    else if (atWordStart(item.foldedTitle, token)) score += 4;
    else if (item.foldedTitle.includes(token)) score += 3;
    else if (item.foldedExtra.includes(token)) score += 1;
    else return null;
  }
  return score;
}

export interface PaletteSection {
  group: PaletteGroup;
  label: string;
  /** Matches, before the cut to `entries`. */
  total: number;
  entries: PaletteEntry[];
}

function matches(items: readonly PaletteEntry[], tokens: readonly string[]): PaletteEntry[] {
  return items
    .flatMap((item) => {
      const score = scoreEntry(item, tokens);
      return score === null ? [] : [{ item, score }];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.item.priority - a.item.priority ||
        b.item.rank - a.item.rank ||
        a.item.title.localeCompare(b.item.title, 'fr'),
    )
    .map(({ item }) => item);
}

/**
 * The sections shown for a query under a filter: sessions, tasks, topics, meetings, then actions, each with its matches best
 * first; « Tout » shows the first ALL_LIMIT of each group, a filter shows its own group alone, up to FILTER_LIMIT.
 * A group without match is left out.
 */
export function paletteSections(
  entries: Record<Exclude<PaletteGroup, 'actions'>, readonly PaletteEntry[]>,
  actions: readonly PaletteEntry[],
  query: string,
  filter: PaletteFilter,
): PaletteSection[] {
  const tokens = queryTokens(query);
  const limit = filter === 'all' ? ALL_LIMIT : FILTER_LIMIT;
  const groups: [PaletteGroup, readonly PaletteEntry[]][] = [
    ['sessions', entries.sessions],
    ['tasks', entries.tasks],
    ['topics', entries.topics],
    ['agenda', entries.agenda],
    // Actions echo the text: they are not matched against it, and there are never more than a few.
    ['actions', actions],
  ];
  return groups.flatMap(([group, items]) => {
    if (filter !== 'all' && filter !== group) return [];
    const found = group === 'actions' ? [...items] : matches(items, tokens);
    if (found.length === 0) return [];
    return [{ group, label: GROUP_LABEL[group], total: found.length, entries: found.slice(0, limit) }];
  });
}

/** The entries in the order of the window, for the arrow keys. */
export function flattenSections(sections: readonly PaletteSection[]): PaletteEntry[] {
  return sections.flatMap((section) => section.entries);
}

/** The filter after `filter` in the order of Tab, or before it with Shift+Tab. */
export function nextFilter(filter: PaletteFilter, backwards: boolean): PaletteFilter {
  const index = FILTERS.findIndex((candidate) => candidate.id === filter);
  const next = (index + (backwards ? -1 : 1) + FILTERS.length) % FILTERS.length;
  return FILTERS[next]?.id ?? 'all';
}

export interface Segment {
  text: string;
  match: boolean;
}

/**
 * `text` cut where the words of the query are found, accents and case ignored: the matches are shown marked. Each
 * folded character remembers where it comes from, so a letter that loses its accent keeps its place in the text.
 */
export function highlight(text: string, tokens: readonly string[]): Segment[] {
  if (tokens.length === 0 || text === '') return [{ text, match: false }];
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let position = 0;
  for (const char of text) {
    const part = fold(char);
    for (let i = 0; i < part.length; i += 1) {
      starts.push(position);
      ends.push(position + char.length);
    }
    folded += part;
    position += char.length;
  }
  const marked = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) {
    for (let from = 0; ;) {
      const at = folded.indexOf(token, from);
      if (at === -1) break;
      const first = starts[at] ?? 0;
      const last = ends[at + token.length - 1] ?? text.length;
      for (let i = first; i < last; i += 1) marked[i] = true;
      from = at + Math.max(token.length, 1);
    }
  }
  const segments: Segment[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const match = marked[i] === true;
    const previous = segments.at(-1);
    if (previous !== undefined && previous.match === match) previous.text += text.charAt(i);
    else segments.push({ text: text.charAt(i), match });
  }
  return segments;
}
