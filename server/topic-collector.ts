import type { TopicMachineSettings } from '../shared/topic-settings.ts';
import {
  slackSourceRef,
  type AttachMode,
  type ItemSource,
  type TopicItem,
  type TopicSourceKind,
} from '../shared/topics.ts';
import type { CerebroDatabase } from './db.ts';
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
}

/** What the screen « Collecte et classement » says when a source could not be stored. */
export interface CollectError {
  source: ItemSource;
  message: string;
  at: number;
}

export interface CollectorOptions {
  settings: () => TopicMachineSettings;
  /** An item was stored: the clients read again (`{ type: 'topics' }`). */
  onChange?: () => void;
  log?: (cause: unknown, message: string) => void;
  now?: () => number;
}

const MAX_ERRORS = 20;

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
          const topic = this.store.following(rule.kind, rule.ref)[0];
          if (topic === undefined) continue;
          topicId = topic.id;
          attachMode = rule.mode;
          break;
        }
      }
      const { item, created } = this.store.addItem({ ...input, topicId, attachMode }, this.now());
      if (!created) return null;
      this.options.onChange?.();
      return item;
    } catch (cause) {
      this.fail(input.source, cause);
      return null;
    }
  }

  /** Keeps the failure for the screen and in the log, and never throws. */
  fail(source: ItemSource, cause: unknown): void {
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
}
