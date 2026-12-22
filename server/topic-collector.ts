import type { TopicMachineSettings } from '../shared/topic-settings.ts';
import {
  CLASSIFIED_SOURCES,
  slackSourceRef,
  type AttachMode,
  type ItemSource,
  type MeetingNote,
  type Topic,
  type TopicItem,
  type TopicSourceKind,
} from '../shared/topics.ts';
import { NEWS_MAX, newsText, type NewsTopic } from '../shared/topic-news.ts';
import { parseSynthesis } from '../shared/topic-synthesis.ts';
import type { Session, Task } from '../shared/types.ts';
import type { CerebroDatabase, TaskChange } from './db.ts';
import { markComposed, takeComposed } from './composed-texts.ts';
import { git } from './git.ts';
import type { EndedPipeline } from './pipeline-watches.ts';
import type { SlackMessage } from './slack-api.ts';
import { decodeSlackText } from './slack-format.ts';
import type { SlackWatch } from './slack-state.ts';
import type { NewItem, TopicStore } from './topic-store.ts';
import { errorMessage } from './util.ts';

/** A followed source that attaches an item without a batch ([SPEC-TP-3]). */
export interface AttachRule {
  kind: TopicSourceKind;
  ref: string;
  mode: AttachMode;
  /** The machine setting that switches the rule off leaves the item waiting for a batch. */
  enabled: boolean;
  /** Narrows the topics the rule may attach to (the ones of the item's project). */
  accept?: (topic: Topic) => boolean;
}

/** What the screen « Collecte et classement » says when a source could not be stored. */
export interface CollectError {
  source: ItemSource | 'news' | 'proposal';
  message: string;
  at: number;
}

/** [SPEC-TP-5] What a session launched for a task reads of the topics the task is linked to. */
export interface LaunchTopics {
  /** The synthesis of those topics for the launch message, null when there is none. */
  text: string | null;
  /** Subscribes the session once the message is sent, at the versions read here. */
  subscribe: (sessionId: string) => void;
}

/** What the launch of a session for a task asks of the topics ([SPEC-TP-5]); `TopicCollector` is it. */
export interface TopicLaunch {
  launchTopics(taskId: string, sessionId?: string): LaunchTopics;
}

export interface CollectorOptions {
  settings: () => TopicMachineSettings;
  /** An item was stored: the clients read again (`{ type: 'topics' }`). */
  onChange?: () => void;
  log?: (cause: unknown, message: string) => void;
  now?: () => number;
  /** Runs git in a folder; the tests of the tracked files put a repository there. */
  git?: (folder: string, args: string[]) => Promise<string>;
}

const MAX_ERRORS = 20;
/** Where the time of the last log read of a project is kept (table `settings`). */
const FILE_CURSOR_KEY = 'topic_files_checked';
/** A commit can reach the branch (a pull, a merge) a while after its date: the log is read from this much earlier. */
const FILE_REREAD_MS = 86_400_000;

/**
 * [SPEC-TP-2] [SPEC-TP-3] Stores what Cerebro itself observes (Slack messages, ends of pipelines, prompts, ends of turns,
 * tasks, meetings, tracked files) as items, before any classification, and attaches by rule the ones that name a source
 * a topic follows. No agent is called here. A failure never reaches the code that observed: it is logged and kept for
 * the screen.
 */
export class TopicCollector {
  readonly errors: CollectError[] = [];
  private readonly db: CerebroDatabase;
  private readonly store: TopicStore;
  private readonly options: CollectorOptions;

  constructor(db: CerebroDatabase, store: TopicStore, options: CollectorOptions) {
    this.db = db;
    this.store = store;
    this.options = options;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** The project a session works in, when it still exists. */
  projectOf(sessionId: string | null | undefined): string | null {
    return sessionId === null || sessionId === undefined || sessionId === ''
      ? null
      : (this.db.getSession(sessionId)?.projectId ?? null);
  }

  /**
   * Stores the item, attached to the first topic that follows a source of `rules`. Returns the item, or null when it was
   * already stored or when storing failed (the cause is kept in `errors`).
   */
  record(input: NewItem, rules: readonly AttachRule[] = []): TopicItem | null {
    try {
      let topicId: string | null = input.topicId ?? null;
      let attachMode: AttachMode | null = input.attachMode ?? null;
      if (topicId === null) {
        for (const rule of rules) {
          if (!rule.enabled) continue;
          const topic = this.store.following(rule.kind, rule.ref).find((candidate) => rule.accept?.(candidate) ?? true);
          if (topic === undefined) continue;
          topicId = topic.id;
          attachMode = rule.mode;
          break;
        }
      }
      // A tracked file or a linked task only matters to the topic that follows it: nothing is left to classify.
      if (topicId === null && !(CLASSIFIED_SOURCES as readonly string[]).includes(input.source)) return null;
      const { item, created } = this.store.addItem({ ...input, topicId, attachMode }, this.now());
      if (!created) return null;
      this.options.onChange?.();
      return item;
    } catch (cause) {
      this.fail(input.source, cause);
      return null;
    }
  }

  /**
   * [SPEC-TP-5] What the session reads at the start of its turn: the news of the topics it is subscribed to, null when
   * there is none or when the project switched the injection off (nothing moves then). `commit` moves the session to the
   * versions this text covers: the caller calls it once the text is on its way, so a text that never reaches the session
   * is made again. A version that arrives meanwhile is not covered. It never throws: a failure is kept for the screen and
   * the turn goes on without the block. `max`: the characters the text may hold.
   */
  readNews(sessionId: string, max = NEWS_MAX): { text: string; commit: () => void } | null {
    try {
      const session = this.db.getSession(sessionId);
      if (session === null) return null;
      const project = session.projectId === null ? null : this.db.getProject(session.projectId);
      if (project !== null && !project.topicSettings.injectNews) return null;
      const pending = this.store.pendingNews(sessionId);
      const commit = (): void => {
        try {
          this.store.markReceived(sessionId, pending);
        } catch (cause) {
          this.fail('news', cause);
        }
      };
      const text = newsText(
        pending.flatMap((entry) => (entry.topic === null ? [] : [entry.topic])),
        max,
      );
      // Versions that added nothing still move the session on.
      if (text === null) {
        commit();
        return null;
      }
      return { text, commit };
    } catch (cause) {
      this.fail('news', cause);
      return null;
    }
  }

  /** `readNews` for a text that cannot fail on the way: the answer of the hook. */
  takeNews(sessionId: string): string | null {
    const news = this.readNews(sessionId);
    if (news === null) return null;
    news.commit();
    return news.text;
  }

  /**
   * [SPEC-TP-5] The synthesis of the topics a task is linked to, read once for the launch message, and the way to
   * subscribe the session to them at the versions read. With `sessionId`, the topics the session is already subscribed
   * to are left out: it receives their news by the hook. Nothing is written here.
   */
  launchTopics(taskId: string, sessionId?: string): LaunchTopics {
    try {
      const known =
        sessionId === undefined ? () => false : (id: string) => this.store.receivedVersion(id, sessionId) !== null;
      const topics = this.store.following('task', taskId).filter((topic) => !known(topic.id));
      const shown: NewsTopic[] = [];
      for (const topic of topics) {
        const synthesis = parseSynthesis(topic.synthesis);
        if (synthesis !== null) shown.push({ slug: topic.slug, title: topic.title, kind: 'full', synthesis });
      }
      return {
        text: newsText(shown),
        subscribe: (session) =>
          this.subscribeAt(
            session,
            topics.map((topic) => [topic.id, topic.synthesisVersion]),
          ),
      };
    } catch (cause) {
      this.fail('news', cause);
      return { text: null, subscribe: () => {} };
    }
  }

  /** A session that works on a task linked to topics follows them, with nothing received yet. */
  subscribeTask(taskId: string, sessionId: string): void {
    try {
      this.subscribeAt(
        sessionId,
        this.store.following('task', taskId).map((topic) => [topic.id, 0]),
      );
    } catch (cause) {
      this.fail('news', cause);
    }
  }

  private subscribeAt(sessionId: string, versions: [string, number][]): void {
    try {
      let changed = false;
      for (const [topicId, version] of versions)
        if (this.store.subscribe(topicId, sessionId, version, this.now())) changed = true;
      if (changed) this.options.onChange?.();
    } catch (cause) {
      this.fail('news', cause);
    }
  }

  /** Keeps the failure for the screen and in the log, and never throws. */
  fail(source: CollectError['source'], cause: unknown): void {
    this.errors.unshift({ source, message: errorMessage(cause), at: this.now() });
    this.errors.length = Math.min(this.errors.length, MAX_ERRORS);
    this.options.log?.(cause, `Collecte des topics (${source}) impossible`);
    this.options.onChange?.();
  }

  /**
   * A message read in a watched thread or channel, of a session or of a topic. A message of a thread a topic follows
   * joins that topic, whoever watches the thread ([SPEC-TP-2]: the replies of the watched threads go to the topic).
   */
  slackMessage(watch: SlackWatch, message: SlackMessage, author: string, permalink: string | null): TopicItem | null {
    const sessionId = watch.sessionId === '' ? null : watch.sessionId;
    const projectId =
      watch.topicId === undefined ? this.projectOf(sessionId) : (this.store.getTopic(watch.topicId)?.projectId ?? null);
    return this.record(
      {
        source: 'slack',
        sourceRef: `${watch.channel}:${message.ts}`,
        projectId,
        sessionId,
        author,
        text: decodeSlackText(message.text ?? '').trim() || '(message sans texte)',
        url: permalink,
        occurredAt: Math.round(Number(message.ts) * 1000),
      },
      [
        {
          kind: 'slack',
          ref: slackSourceRef(watch.channel, watch.threadTs),
          mode: 'thread',
          enabled: this.options.settings().ruleThread,
        },
      ],
    );
  }

  /** The session when it still exists: a deleted one cannot be named by an item. */
  private known(sessionId: string | null | undefined): string | null {
    return sessionId === null || sessionId === undefined || this.db.getSession(sessionId) === null ? null : sessionId;
  }

  private sameProject(projectId: string | null): (topic: Topic) => boolean {
    return (topic) => topic.projectId === null || topic.projectId === projectId;
  }

  /**
   * The end of a pipeline or run a session watched: the text the session gets, attached to the topic that follows one of
   * its branches (rule `branch`, switched off by `ruleBranch`).
   */
  pipelineEnded(ended: EndedPipeline): TopicItem | null {
    try {
      const sessionId = this.known(ended.sessionId);
      const projectId = this.projectOf(sessionId);
      return this.record(
        {
          source: 'ci',
          sourceRef: ended.id,
          projectId,
          sessionId,
          text: ended.text,
          url: ended.link,
          occurredAt: ended.endedAt,
        },
        ended.branches.map((branch) => ({
          kind: 'branch',
          ref: branch,
          mode: 'branch',
          enabled: this.options.settings().ruleBranch,
          accept: this.sameProject(projectId),
        })),
      );
    } catch (cause) {
      this.fail('ci', cause);
      return null;
    }
  }

  /**
   * A prompt of the user: one item to classify, unless Cerebro typed that text itself a moment ago. Claude reports it
   * through its hook; the other agents, through the routes that carry the field « Envoyer un message » and the
   * instruction of the mobile view (`sessionPrompt`) and the form of a new session (`launchPrompt`).
   */
  userPrompt(sessionId: string, prompt: string, at = this.now()): TopicItem | null {
    const text = prompt.trim();
    if (text === '') return null;
    try {
      if (takeComposed(sessionId, text)) return null;
      const known = this.known(sessionId);
      return this.record({
        source: 'prompt',
        sourceRef: `${sessionId}:${at}`,
        projectId: this.projectOf(known),
        sessionId: known,
        text,
        occurredAt: at,
      });
    } catch (cause) {
      this.fail('prompt', cause);
      return null;
    }
  }

  /** A message sent from the interface to a session; Claude's own hook reports it, the other agents' do not. */
  sessionPrompt(sessionId: string, prompt: string): TopicItem | null {
    try {
      const session = this.db.getSession(sessionId);
      return session === null || session.agent === 'claude' ? null : this.userPrompt(sessionId, prompt);
    } catch (cause) {
      this.fail('prompt', cause);
      return null;
    }
  }

  /**
   * The first prompt of a launch. What Cerebro composed is remembered, so the hook of Claude does not report it as the
   * user's; what the user wrote in the form is collected here for the agents whose hook does not report it.
   */
  launchPrompt(session: Session, prompt: string, user: boolean): TopicItem | null {
    if (!user) {
      markComposed(session.id, prompt);
      return null;
    }
    return session.agent === 'claude' ? null : this.userPrompt(session.id, prompt);
  }

  /**
   * The last message of a turn of a session: one contribution of each active topic the session is subscribed to, at
   * once, whatever the sources the topic accepts from a batch (mode `session`).
   */
  turnEnded(sessionId: string, message: string | null, at = this.now()): TopicItem[] {
    const text = message?.trim() ?? '';
    if (text === '') return [];
    try {
      const projectId = this.projectOf(sessionId);
      const items: TopicItem[] = [];
      for (const topic of this.store.subscribedTopics(sessionId)) {
        const item = this.record({
          source: 'turn',
          sourceRef: `${sessionId}:${at}:${topic.id}`,
          projectId,
          sessionId: this.known(sessionId),
          text,
          occurredAt: at,
          topicId: topic.id,
          attachMode: 'session',
        });
        if (item !== null) items.push(item);
      }
      return items;
    } catch (cause) {
      this.fail('turn', cause);
      return [];
    }
  }

  /** A task that reaches « Terminée » is a contribution of the topic it is linked to (rule `task`). */
  taskChanged(change: TaskChange): TopicItem | null {
    if (change.kind !== 'done') return null;
    const { task } = change;
    try {
      return this.record(
        {
          source: 'task',
          // One contribution per completion: a task reopened and done again is a new one.
          sourceRef: `done:${task.id}:${task.updatedAt}`,
          projectId: task.projectId,
          sessionId: this.known(task.sessionId),
          text: `Tâche terminée : ${task.text}`,
          occurredAt: this.now(),
        },
        [{ kind: 'task', ref: task.id, mode: 'task', enabled: true }],
      );
    } catch (cause) {
      this.fail('task', cause);
      return null;
    }
  }

  /** A task linked to a topic: its creation is the contribution, the link being what makes it the topic's. */
  taskLinked(topicId: string, task: Task): TopicItem | null {
    try {
      return this.record({
        source: 'task',
        sourceRef: `linked:${task.id}`,
        projectId: task.projectId,
        sessionId: this.known(task.sessionId),
        text: `Tâche liée : ${task.text}`,
        occurredAt: this.now(),
        topicId,
        attachMode: 'task',
      });
    } catch (cause) {
      this.fail('task', cause);
      return null;
    }
  }

  /**
   * The note of a meeting, written again as often as the user edits it: the note is replaced and its item follows, with
   * the topic that holds it counting a new contribution. A failure to save the note reaches the caller.
   */
  meetingNote(input: { eventKey: string; title: string; start: number; text: string }): {
    note: MeetingNote;
    item: TopicItem | null;
  } {
    const note = this.store.saveNote(input, this.now());
    const text = `${note.title}\n${note.text}`;
    try {
      const ref = `note:${note.id}`;
      const existing = this.store.findItem('meeting', ref);
      if (existing !== null) {
        if (existing.text !== text) {
          this.store.setItemText(existing.id, text, this.now());
          this.options.onChange?.();
        }
        return { note, item: this.store.getItem(existing.id) };
      }
      const item = this.record({ source: 'meeting', sourceRef: ref, projectId: null, text, occurredAt: note.start }, [
        { kind: 'meeting', ref: note.eventKey, mode: 'meeting', enabled: true },
      ]);
      return { note, item };
    } catch (cause) {
      this.fail('meeting', cause);
      return { note, item: null };
    }
  }

  /**
   * The commits that touch a file a topic follows, read from the log of the project's folder: one contribution per
   * commit and per followed file, attached to the topics of the project that follow the file since before the commit
   * (rule `file`). Called at each batch. It reads from the last time it ran, less a day for the commits that reach the
   * branch later; a commit read twice is stored once. Returns the number of items stored.
   */
  async collectFiles(): Promise<number> {
    const sources = this.store.followedSources('file').filter((source) => source.projectId !== null);
    const byProject = new Map<string, typeof sources>();
    for (const source of sources) {
      const projectId = source.projectId as string;
      byProject.set(projectId, [...(byProject.get(projectId) ?? []), source]);
    }
    let stored = 0;
    for (const [projectId, followed] of byProject) {
      try {
        stored += await this.collectProjectFiles(projectId, followed);
      } catch (cause) {
        this.fail('file', cause);
      }
    }
    return stored;
  }

  private async collectProjectFiles(
    projectId: string,
    followed: { topicId: string; ref: string; since: number }[],
  ): Promise<number> {
    const project = this.db.getProject(projectId);
    if (project === null) return 0;
    const run = this.options.git ?? ((folder: string, args: string[]) => git(folder, args));
    const key = `${FILE_CURSOR_KEY}:${projectId}`;
    const checkedAt = this.db.getSetting<number>(key);
    const started = this.now();
    let stored = 0;
    for (const path of new Set(followed.map((source) => source.ref))) {
      const sinceByTopic = new Map(
        followed.filter((source) => source.ref === path).map((source) => [source.topicId, source.since]),
      );
      const oldest = Math.min(...sinceByTopic.values());
      const from = checkedAt === null ? oldest : Math.max(oldest, checkedAt - FILE_REREAD_MS);
      const log = await run(project.path, [
        'log',
        `--since=${new Date(from).toISOString()}`,
        '--reverse',
        '--format=%H%x1f%ct%x1f%an%x1f%s',
        '--',
        path,
      ]);
      for (const line of log.split('\n').filter((entry) => entry !== '')) {
        const [sha, seconds, author, subject] = line.split('\x1f');
        const item = this.record(
          {
            source: 'file',
            sourceRef: `${sha}:${path}`,
            projectId,
            author,
            text: `Commit ${sha.slice(0, 8)} sur ${path} : ${subject}`,
            occurredAt: Number(seconds) * 1000,
          },
          [
            {
              kind: 'file',
              ref: path,
              mode: 'file',
              enabled: true,
              // Only the topics of this project that were already following the file when the commit was made.
              accept: (topic) => (sinceByTopic.get(topic.id) ?? Infinity) <= Number(seconds) * 1000,
            },
          ],
        );
        if (item !== null) stored += 1;
      }
    }
    this.db.putSetting(key, started);
    return stored;
  }
}
