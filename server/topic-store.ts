import { randomUUID } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  CLASSIFIED_SOURCES,
  clipItemText,
  topicSlug,
  type AttachMode,
  type ClassifiedSource,
  type ItemSource,
  type MeetingNote,
  type ProposalStatus,
  type Topic,
  type TopicItem,
  type TopicLot,
  type TopicProposal,
  type TopicSource,
  type TopicSourceKind,
  type TopicStatus,
} from '../shared/topics.ts';
import type { TopicItemsPage } from '../shared/topic-api.ts';
import type { NewsTopic } from '../shared/topic-news.ts';
import {
  parseAdditions,
  parseSynthesis,
  type SynthesisBuild,
  type SynthesisVersion,
} from '../shared/topic-synthesis.ts';
import type { CerebroDatabase } from './db.ts';

interface TopicRow {
  id: string;
  slug: string;
  project_id: string | null;
  title: string;
  description: string;
  keywords: string;
  threshold: number;
  status: TopicStatus;
  followed: number;
  seen_at: number | null;
  merged_into: string | null;
  synthesis: string | null;
  synthesis_version: number;
  accepts: string;
  created_at: number;
  updated_at: number;
  last_contribution_at: number | null;
}

interface SourceRow {
  topic_id: string;
  kind: TopicSourceKind;
  ref: string;
}

interface ItemRow {
  id: string;
  source: ItemSource;
  source_ref: string | null;
  project_id: string | null;
  session_id: string | null;
  author: string | null;
  text: string;
  url: string | null;
  occurred_at: number;
  collected_at: number;
  topic_id: string | null;
  attach_mode: AttachMode | null;
  attached_at: number | null;
  score: number | null;
  nearest_topic_id: string | null;
  nearest_score: number | null;
  lot_id: number | null;
}

/** A stored list that no longer reads is an empty one: the row is listed all the same. */
function readList(text: string): unknown[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function acceptsFrom(text: string): ClassifiedSource[] {
  return CLASSIFIED_SOURCES.filter((source) => readList(text).includes(source));
}

function topicFromRow(row: TopicRow, sources: TopicSource[]): Topic {
  return {
    id: row.id,
    slug: row.slug,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    keywords: readList(row.keywords).filter((word): word is string => typeof word === 'string'),
    threshold: row.threshold,
    status: row.status,
    followed: row.followed === 1,
    seenAt: row.seen_at,
    mergedInto: row.merged_into,
    synthesis: row.synthesis,
    synthesisVersion: row.synthesis_version,
    accepts: acceptsFrom(row.accepts),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastContributionAt: row.last_contribution_at,
    sources,
  };
}

function itemFromRow(row: ItemRow): TopicItem {
  return {
    id: row.id,
    source: row.source,
    sourceRef: row.source_ref,
    projectId: row.project_id,
    sessionId: row.session_id,
    author: row.author,
    text: row.text,
    url: row.url,
    occurredAt: row.occurred_at,
    collectedAt: row.collected_at,
    topicId: row.topic_id,
    attachMode: row.attach_mode,
    score: row.score,
    nearestTopicId: row.nearest_topic_id,
    nearestScore: row.nearest_score,
    lotId: row.lot_id,
  };
}

interface LotRow {
  id: number;
  started_at: number;
  finished_at: number | null;
  items: number;
  by_rule: number;
  classified: number;
  unclassified: number;
  proposals: number;
  error: string | null;
}

function lotFromRow(row: LotRow): TopicLot {
  return {
    id: row.id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    items: row.items,
    byRule: row.by_rule,
    classified: row.classified,
    unclassified: row.unclassified,
    proposals: row.proposals,
    error: row.error,
  };
}

interface ProposalRow {
  id: string;
  project_id: string | null;
  title: string;
  description: string;
  item_ids: string;
  score: number;
  status: ProposalStatus;
  created_at: number;
  notified_at: number | null;
}

function proposalFromRow(row: ProposalRow): TopicProposal {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    itemIds: readList(row.item_ids).filter((id): id is string => typeof id === 'string'),
    score: row.score,
    status: row.status,
    createdAt: row.created_at,
    notifiedAt: row.notified_at,
  };
}

interface NoteRow {
  id: string;
  event_key: string;
  title: string;
  start: number;
  text: string;
  created_at: number;
  updated_at: number;
}

function noteFromRow(row: NoteRow): MeetingNote {
  return {
    id: row.id,
    eventKey: row.event_key,
    title: row.title,
    start: row.start,
    text: row.text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewTopic {
  title: string;
  projectId?: string | null;
  description?: string;
  keywords?: string[];
  threshold?: number;
  followed?: boolean;
  accepts?: ClassifiedSource[];
  /** Null: every contribution is news until the owner opens the topic. */
  seenAt?: number | null;
  sources?: TopicSource[];
}

export type TopicPatch = Partial<
  Pick<Topic, 'title' | 'description' | 'keywords' | 'threshold' | 'followed' | 'accepts' | 'projectId' | 'status'>
>;

export interface NewItem {
  source: ItemSource;
  sourceRef?: string | null;
  projectId?: string | null;
  sessionId?: string | null;
  author?: string | null;
  text: string;
  url?: string | null;
  occurredAt: number;
  /** Attached at once, by a rule ([SPEC-TP-3]). */
  topicId?: string | null;
  attachMode?: AttachMode | null;
}

const TOPIC_COLUMN: Record<keyof TopicPatch, string> = {
  title: 'title',
  description: 'description',
  keywords: 'keywords',
  threshold: 'threshold',
  followed: 'followed',
  accepts: 'accepts',
  projectId: 'project_id',
  status: 'status',
};

/** [SPEC-TP-10] The topics, what they follow and the items collected for them, on the tables `migrateTopics` creates. */
export class TopicStore {
  private readonly db: CerebroDatabase;

  constructor(db: CerebroDatabase) {
    this.db = db;
  }

  private get sql(): CerebroDatabase['connection'] {
    return this.db.connection;
  }

  // Topics

  createTopic(input: NewTopic, now = Date.now()): Topic {
    const id = randomUUID();
    const base = topicSlug(input.title);
    let slug = base;
    for (let n = 2; this.sql.prepare('SELECT 1 FROM topics WHERE slug = ?').get(slug) !== undefined; n++)
      slug = `${base}-${n}`;
    return this.db.transaction(() => {
      this.sql
        .prepare(
          `INSERT INTO topics (id, slug, project_id, title, description, keywords, threshold, followed, seen_at, accepts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 0.75), ?, ?, COALESCE(?, '["slack","ci","prompt","turn","meeting"]'), ?, ?)`,
        )
        .run(
          id,
          slug,
          input.projectId ?? null,
          input.title,
          input.description ?? '',
          JSON.stringify(input.keywords ?? []),
          input.threshold ?? null,
          input.followed === false ? 0 : 1,
          input.seenAt === undefined ? now : input.seenAt,
          input.accepts === undefined ? null : JSON.stringify(input.accepts),
          now,
          now,
        );
      for (const source of input.sources ?? []) this.addSource(id, source);
      return this.getTopic(id) as Topic;
    });
  }

  getTopic(id: string): Topic | null {
    const row = this.sql.prepare('SELECT * FROM topics WHERE id = ?').get(id) as unknown as TopicRow | undefined;
    return row === undefined ? null : topicFromRow(row, this.sourcesOf(id));
  }

  getTopicBySlug(slug: string): Topic | null {
    const row = this.sql.prepare('SELECT id FROM topics WHERE slug = ?').get(slug) as { id: string } | undefined;
    return row === undefined ? null : this.getTopic(row.id);
  }

  /** The topics, the latest contribution first. */
  listTopics(filter: { status?: TopicStatus } = {}): Topic[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM topics WHERE (? IS NULL OR status = ?)
         ORDER BY COALESCE(last_contribution_at, created_at) DESC, rowid DESC`,
      )
      .all(filter.status ?? null, filter.status ?? null) as unknown as TopicRow[];
    const sources = new Map<string, TopicSource[]>();
    for (const row of this.sql
      .prepare('SELECT topic_id, kind, ref FROM topic_sources ORDER BY rowid')
      .all() as unknown as SourceRow[])
      sources.set(row.topic_id, [...(sources.get(row.topic_id) ?? []), { kind: row.kind, ref: row.ref }]);
    return rows.map((row) => topicFromRow(row, sources.get(row.id) ?? []));
  }

  updateTopic(id: string, patch: TopicPatch, now = Date.now()): Topic | null {
    const sets: string[] = ['updated_at = ?'];
    const values: SQLInputValue[] = [now];
    for (const key of Object.keys(patch) as (keyof TopicPatch)[]) {
      const value = patch[key];
      if (value === undefined) continue;
      sets.push(`${TOPIC_COLUMN[key]} = ?`);
      values.push(
        key === 'keywords' || key === 'accepts'
          ? JSON.stringify(value)
          : key === 'followed'
            ? value === true
              ? 1
              : 0
            : (value as SQLInputValue),
      );
    }
    const changes = this.sql.prepare(`UPDATE topics SET ${sets.join(', ')} WHERE id = ?`).run(...values, id).changes;
    return Number(changes) === 0 ? null : this.getTopic(id);
  }

  /** Deleting a topic deletes its contributions, its sources, its versions and its subscriptions ([SPEC-TP-6]). */
  deleteTopic(id: string): boolean {
    return Number(this.sql.prepare('DELETE FROM topics WHERE id = ?').run(id).changes) > 0;
  }

  markSeen(id: string, now = Date.now()): Topic | null {
    const changes = this.sql.prepare('UPDATE topics SET seen_at = ? WHERE id = ?').run(now, id).changes;
    return Number(changes) === 0 ? null : this.getTopic(id);
  }

  // What a topic follows

  private sourcesOf(topicId: string): TopicSource[] {
    return (
      this.sql
        .prepare('SELECT topic_id, kind, ref FROM topic_sources WHERE topic_id = ? ORDER BY rowid')
        .all(topicId) as unknown as SourceRow[]
    ).map((row) => ({ kind: row.kind, ref: row.ref }));
  }

  /** False when the topic already follows it. A source brings in what happens from `now` on, not what came before. */
  addSource(topicId: string, source: TopicSource, now = Date.now()): boolean {
    return (
      Number(
        this.sql
          .prepare('INSERT OR IGNORE INTO topic_sources (topic_id, kind, ref, created_at) VALUES (?, ?, ?, ?)')
          .run(topicId, source.kind, source.ref, now).changes,
      ) > 0
    );
  }

  /** The sources of this kind that active topics follow, with the project of their topic and when they were added. */
  followedSources(kind: TopicSourceKind): { topicId: string; projectId: string | null; ref: string; since: number }[] {
    const rows = this.sql
      .prepare(
        `SELECT topic_sources.topic_id, topics.project_id, topic_sources.ref, topic_sources.created_at
         FROM topic_sources JOIN topics ON topics.id = topic_sources.topic_id
         WHERE topic_sources.kind = ? AND topics.status = 'active' ORDER BY topics.rowid, topic_sources.rowid`,
      )
      .all(kind) as { topic_id: string; project_id: string | null; ref: string; created_at: number }[];
    return rows.map((row) => ({
      topicId: row.topic_id,
      projectId: row.project_id,
      ref: row.ref,
      since: row.created_at,
    }));
  }

  removeSource(topicId: string, source: TopicSource): boolean {
    return (
      Number(
        this.sql
          .prepare('DELETE FROM topic_sources WHERE topic_id = ? AND kind = ? AND ref = ?')
          .run(topicId, source.kind, source.ref).changes,
      ) > 0
    );
  }

  /** The active topics that follow `ref` as a source of this `kind` ([SPEC-TP-3]: the rules). */
  following(kind: TopicSourceKind, ref: string): Topic[] {
    const ids = this.sql
      .prepare(
        `SELECT topics.id FROM topic_sources JOIN topics ON topics.id = topic_sources.topic_id
         WHERE topic_sources.kind = ? AND topic_sources.ref = ? AND topics.status = 'active' ORDER BY topics.rowid`,
      )
      .all(kind, ref) as { id: string }[];
    return ids.map(({ id }) => this.getTopic(id) as Topic);
  }

  // Items

  /**
   * Stores an item before any classification. An item that has a reference already stored is not stored again: its
   * first copy is returned and `created` is false. The text is cut to the length an item keeps ([SPEC-TP-2]).
   */
  addItem(input: NewItem, now = Date.now()): { item: TopicItem; created: boolean } {
    const ref = input.sourceRef ?? null;
    const topicId = input.topicId ?? null;
    return this.db.transaction(() => {
      const id = randomUUID();
      const inserted = this.sql
        .prepare(
          `INSERT INTO topic_items
             (id, source, source_ref, project_id, session_id, author, text, url, occurred_at, collected_at, topic_id, attach_mode, attached_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .run(
          id,
          input.source,
          ref,
          input.projectId ?? null,
          input.sessionId ?? null,
          input.author ?? null,
          clipItemText(input.text),
          input.url ?? null,
          input.occurredAt,
          now,
          topicId,
          topicId === null ? null : (input.attachMode ?? 'manual'),
          topicId === null ? null : now,
        );
      if (Number(inserted.changes) === 0) {
        const existing = this.sql
          .prepare('SELECT * FROM topic_items WHERE source = ? AND source_ref = ?')
          .get(input.source, ref) as unknown as ItemRow;
        return { item: itemFromRow(existing), created: false };
      }
      if (topicId !== null) this.touch(topicId, now);
      return { item: this.getItem(id) as TopicItem, created: true };
    });
  }

  getItem(id: string): TopicItem | null {
    const row = this.sql.prepare('SELECT * FROM topic_items WHERE id = ?').get(id) as unknown as ItemRow | undefined;
    return row === undefined ? null : itemFromRow(row);
  }

  /** Every contribution of a topic, the most recent occurrence first. */
  topicItems(topicId: string): TopicItem[] {
    return (
      this.sql
        .prepare('SELECT * FROM topic_items WHERE topic_id = ? ORDER BY occurred_at DESC, rowid DESC')
        .all(topicId) as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /** The items waiting for a batch, the oldest first ([SPEC-TP-3]). */
  pendingItems(limit: number): TopicItem[] {
    return (
      this.sql
        .prepare(
          'SELECT * FROM topic_items WHERE topic_id IS NULL AND lot_id IS NULL ORDER BY collected_at ASC, rowid ASC LIMIT ?',
        )
        .all(limit) as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /** How many items wait for a batch. */
  pendingCount(): number {
    return (
      this.sql.prepare('SELECT COUNT(*) AS n FROM topic_items WHERE topic_id IS NULL AND lot_id IS NULL').get() as {
        n: number;
      }
    ).n;
  }

  /** « À classer »: the items attached to no topic, waiting for a batch or tried by one, the latest first. */
  unclassifiedItems(): TopicItem[] {
    return (
      this.sql
        .prepare('SELECT * FROM topic_items WHERE topic_id IS NULL ORDER BY collected_at DESC, rowid DESC')
        .all() as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /** The item joins the topic and leaves « À classer »; false when the item is gone or already attached. */
  attachItem(
    itemId: string,
    topicId: string,
    mode: AttachMode,
    score: number | null = null,
    now = Date.now(),
  ): boolean {
    return this.db.transaction(() => {
      const changes = this.sql
        .prepare(
          `UPDATE topic_items SET topic_id = ?, attach_mode = ?, score = ?, attached_at = ?, nearest_topic_id = NULL, nearest_score = NULL
           WHERE id = ? AND topic_id IS NULL`,
        )
        .run(topicId, mode, score, now, itemId).changes;
      if (Number(changes) === 0) return false;
      this.touch(topicId, now);
      return true;
    });
  }

  deleteItem(id: string): boolean {
    return Number(this.sql.prepare('DELETE FROM topic_items WHERE id = ?').run(id).changes) > 0;
  }

  /** Items « À classer »: those no topic holds, waiting for a batch or tried by one. */
  unclassifiedCount(): number {
    return (this.sql.prepare('SELECT COUNT(*) AS n FROM topic_items WHERE topic_id IS NULL').get() as { n: number }).n;
  }

  /** Contributions of each topic, and those that became its own after its owner last opened it (all of them if never). */
  counts(): Map<string, { items: number; unseen: number; bySource: Partial<Record<ItemSource, number>> }> {
    const rows = this.sql
      .prepare(
        `SELECT topic_items.topic_id AS id, COUNT(*) AS items,
                SUM(CASE WHEN topics.seen_at IS NULL OR COALESCE(topic_items.attached_at, topic_items.collected_at) > topics.seen_at
                         THEN 1 ELSE 0 END) AS unseen
         FROM topic_items JOIN topics ON topics.id = topic_items.topic_id GROUP BY topic_items.topic_id`,
      )
      .all() as { id: string; items: number; unseen: number }[];
    const sources = this.sql
      .prepare(
        'SELECT topic_id AS id, source, COUNT(*) AS items FROM topic_items WHERE topic_id IS NOT NULL GROUP BY topic_id, source',
      )
      .all() as { id: string; source: ItemSource; items: number }[];
    const bySource = new Map<string, Partial<Record<ItemSource, number>>>();
    for (const row of sources) bySource.set(row.id, { ...bySource.get(row.id), [row.source]: Number(row.items) });
    return new Map(
      rows.map((row) => [
        row.id,
        { items: Number(row.items), unseen: Number(row.unseen), bySource: bySource.get(row.id) ?? {} },
      ]),
    );
  }

  /** The sessions subscribed to each topic, the oldest subscription first. */
  subscribers(): Map<string, string[]> {
    const rows = this.sql
      .prepare('SELECT topic_id, session_id FROM topic_subscriptions ORDER BY created_at, rowid')
      .all() as { topic_id: string; session_id: string }[];
    const bySession = new Map<string, string[]>();
    for (const row of rows) bySession.set(row.topic_id, [...(bySession.get(row.topic_id) ?? []), row.session_id]);
    return bySession;
  }

  /**
   * One page of the chronology of a topic, newest first. `before` is the `next` of the page before: the date and the
   * position of its last item, so that items of the same moment are neither repeated nor skipped.
   */
  topicItemsPage(
    topicId: string,
    { before, limit, source }: { before: string | null; limit: number; source: ItemSource | null },
  ): TopicItemsPage {
    const [moment, position] = before === null ? [null, null] : before.split('.').map(Number);
    const rows = this.sql
      .prepare(
        `SELECT *, rowid AS position FROM topic_items WHERE topic_id = ?
           AND (? IS NULL OR source = ?)
           AND (? IS NULL OR occurred_at < ? OR (occurred_at = ? AND rowid < ?))
         ORDER BY occurred_at DESC, rowid DESC LIMIT ?`,
      )
      .all(topicId, source, source, moment, moment, moment, position, limit + 1) as unknown as (ItemRow & {
      position: number;
    })[];
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(itemFromRow),
      next: rows.length > limit && last !== undefined ? `${last.occurred_at}.${last.position}` : null,
    };
  }

  /**
   * [SPEC-TP-6] The contributions, the sources and the subscriptions of `fromId` pass to `intoId`; `fromId` is archived
   * with a link to it. The topic that receives counts a new contribution, so its synthesis is made again.
   */
  mergeTopics(fromId: string, intoId: string, now = Date.now()): Topic {
    return this.db.transaction(() => {
      const target = this.getTopic(intoId) as Topic;
      // What passes to the topic that receives is a contribution it has not read: its synthesis is made again.
      this.sql.prepare('UPDATE topic_items SET topic_id = ?, synthesized = 0 WHERE topic_id = ?').run(intoId, fromId);
      this.sql.prepare('UPDATE topic_items SET nearest_topic_id = ? WHERE nearest_topic_id = ?').run(intoId, fromId);
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO topic_sources (topic_id, kind, ref, created_at)
           SELECT ?, kind, ref, created_at FROM topic_sources WHERE topic_id = ?`,
        )
        .run(intoId, fromId);
      this.sql.prepare('DELETE FROM topic_sources WHERE topic_id = ?').run(fromId);
      // A session that follows the topic from now on starts at its synthesis as it stands, and keeps its date of subscription.
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO topic_subscriptions (topic_id, session_id, last_version, created_at)
           SELECT ?, session_id, ?, created_at FROM topic_subscriptions WHERE topic_id = ?`,
        )
        .run(intoId, target.synthesisVersion, fromId);
      this.sql.prepare('DELETE FROM topic_subscriptions WHERE topic_id = ?').run(fromId);
      this.sql
        .prepare("UPDATE topics SET status = 'archived', merged_into = ?, updated_at = ? WHERE id = ?")
        .run(intoId, now, fromId);
      this.touch(intoId, now);
      this.sql.prepare('UPDATE topics SET updated_at = ? WHERE id = ?').run(now, intoId);
      return this.getTopic(intoId) as Topic;
    });
  }

  /** Records that a batch looked at the items: they leave the waiting line, and stay « À classer » unless attached. */
  markTried(itemIds: string[], lotId: number): void {
    const mark = this.sql.prepare('UPDATE topic_items SET lot_id = ? WHERE id = ? AND topic_id IS NULL');
    for (const id of itemIds) mark.run(lotId, id);
  }

  /** The topic a tried item came closest to, and how close ([SPEC-TP-3]: under the threshold it stays « À classer »). */
  setNearest(itemId: string, topicId: string, score: number): void {
    this.sql
      .prepare('UPDATE topic_items SET nearest_topic_id = ?, nearest_score = ? WHERE id = ? AND topic_id IS NULL')
      .run(topicId, score, itemId);
  }

  /** Items tried by a batch that no proposal holds or refused, the latest first: what a batch may still gather. */
  leftoverItems(limit: number): TopicItem[] {
    return (
      this.sql
        .prepare(
          `SELECT * FROM topic_items WHERE topic_id IS NULL AND lot_id IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM topic_proposals, json_each(topic_proposals.item_ids)
               WHERE topic_proposals.status IN ('open', 'ignored') AND json_each.value = topic_items.id)
           ORDER BY collected_at DESC, rowid DESC LIMIT ?`,
        )
        .all(limit) as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /** The tried items older than `cutoff` that belong to `projectId` (null: to no project), for the retention. */
  unclassifiedBefore(projectId: string | null, cutoff: number): TopicItem[] {
    return (
      this.sql
        .prepare(
          'SELECT * FROM topic_items WHERE topic_id IS NULL AND lot_id IS NOT NULL AND project_id IS ? AND collected_at < ?',
        )
        .all(projectId, cutoff) as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /** Active topics whose last contribution (or creation) is before `cutoff`. */
  idleTopics(cutoff: number): Topic[] {
    return this.listTopics({ status: 'active' }).filter(
      (topic) => (topic.lastContributionAt ?? topic.createdAt) < cutoff,
    );
  }

  /** The items the proposals of these statuses hold. */
  proposedItemIds(...statuses: ProposalStatus[]): Set<string> {
    const ids = new Set<string>();
    for (const proposal of this.listProposals())
      if (statuses.includes(proposal.status)) for (const id of proposal.itemIds) ids.add(id);
    return ids;
  }

  /** Items attached by a rule (no batch) since `since`, for the lot that follows. */
  byRuleSince(since: number): number {
    return (
      this.sql
        .prepare(
          `SELECT COUNT(*) AS n FROM topic_items
           WHERE attach_mode IN ('thread', 'branch', 'session', 'file', 'task', 'meeting') AND attached_at > ?`,
        )
        .get(since) as { n: number }
    ).n;
  }

  /** A lot begins. */
  startLot(now: number): number {
    return Number(this.sql.prepare('INSERT INTO topic_lots (started_at) VALUES (?)').run(now).lastInsertRowid);
  }

  finishLot(
    id: number,
    stats: { items: number; byRule: number; classified: number; unclassified: number; proposals: number },
    now: number,
  ): void {
    this.sql
      .prepare(
        'UPDATE topic_lots SET finished_at = ?, items = ?, by_rule = ?, classified = ?, unclassified = ?, proposals = ? WHERE id = ?',
      )
      .run(now, stats.items, stats.byRule, stats.classified, stats.unclassified, stats.proposals, id);
  }

  /** A lot that failed: its items stay waiting, the cause shows in « Collecte et classement ». */
  failLot(id: number, error: string, now: number): void {
    this.sql.prepare('UPDATE topic_lots SET finished_at = ?, error = ? WHERE id = ?').run(now, error, id);
  }

  /** The lots a stop left running are told interrupted; returns how many. */
  interruptOpenLots(message: string, now: number): number {
    return Number(
      this.sql.prepare('UPDATE topic_lots SET finished_at = ?, error = ? WHERE finished_at IS NULL').run(now, message)
        .changes,
    );
  }

  /** When the lot before `lotId` that went through ended; 0 when there is none. */
  previousLotEnd(lotId: number): number {
    const row = this.sql
      .prepare(
        'SELECT MAX(finished_at) AS at FROM topic_lots WHERE id < ? AND error IS NULL AND finished_at IS NOT NULL',
      )
      .get(lotId) as { at: number | null };
    return row.at ?? 0;
  }

  /** The latest lots, the newest first. */
  lots(limit: number): TopicLot[] {
    return (
      this.sql.prepare('SELECT * FROM topic_lots ORDER BY id DESC LIMIT ?').all(limit) as unknown as LotRow[]
    ).map(lotFromRow);
  }

  createProposal(
    input: {
      projectId: string | null;
      title: string;
      description: string;
      itemIds: string[];
      score: number;
      status?: ProposalStatus;
    },
    now = Date.now(),
  ): TopicProposal {
    const id = randomUUID();
    this.sql
      .prepare(
        'INSERT INTO topic_proposals (id, project_id, title, description, item_ids, score, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        input.projectId,
        input.title,
        input.description,
        JSON.stringify(input.itemIds),
        input.score,
        input.status ?? 'open',
        now,
      );
    return this.getProposal(id) as TopicProposal;
  }

  getProposal(id: string): TopicProposal | null {
    const row = this.sql.prepare('SELECT * FROM topic_proposals WHERE id = ?').get(id) as unknown as
      ProposalRow | undefined;
    return row === undefined ? null : proposalFromRow(row);
  }

  /** The proposals, the newest first, of one status or of all. */
  listProposals(status: ProposalStatus | null = null): TopicProposal[] {
    return (
      this.sql
        .prepare('SELECT * FROM topic_proposals WHERE (? IS NULL OR status = ?) ORDER BY created_at DESC, rowid DESC')
        .all(status, status) as unknown as ProposalRow[]
    ).map(proposalFromRow);
  }

  /** [SPEC-SL-3] The proposals a direct message told the owner about: they are not told again. */
  markProposalsNotified(ids: readonly string[], at: number): void {
    const mark = this.sql.prepare('UPDATE topic_proposals SET notified_at = ? WHERE id = ? AND notified_at IS NULL');
    for (const id of ids) mark.run(at, id);
  }

  /** Settles an open proposal; false when it is gone or was settled already. */
  settleProposal(id: string, status: Exclude<ProposalStatus, 'open'>): boolean {
    return (
      Number(
        this.sql.prepare("UPDATE topic_proposals SET status = ? WHERE id = ? AND status = 'open'").run(status, id)
          .changes,
      ) > 0
    );
  }

  // Synthesis ([SPEC-TP-4])

  /** The active topics that hold a contribution no synthesis has read, the one waiting the longest first. */
  topicsToSynthesize(limit: number): Topic[] {
    const rows = this.sql
      .prepare(
        `SELECT topics.id AS id FROM topics JOIN topic_items ON topic_items.topic_id = topics.id
         WHERE topics.status = 'active' AND topic_items.synthesized = 0
         GROUP BY topics.id
         ORDER BY MIN(COALESCE(topic_items.attached_at, topic_items.collected_at)), topics.created_at, topics.rowid
         LIMIT ?`,
      )
      .all(limit) as { id: string }[];
    return rows.map((row) => this.getTopic(row.id) as Topic);
  }

  /** The contributions of a topic no synthesis has read, in the order they happened. */
  unreadItems(topicId: string, limit: number): TopicItem[] {
    return (
      this.sql
        .prepare('SELECT * FROM topic_items WHERE topic_id = ? AND synthesized = 0 ORDER BY occurred_at, rowid LIMIT ?')
        .all(topicId, limit) as unknown as ItemRow[]
    ).map(itemFromRow);
  }

  /**
   * Keeps a synthesis as the next version of the topic and marks the contributions it read, in one transaction. A
   * contribution edited since it was read stays unread, so the next synthesis reads it again. Null, and nothing
   * written, when the topic was deleted or archived while the agent worked.
   */
  saveSynthesis(topicId: string, build: SynthesisBuild, read: TopicItem[], now = Date.now()): number | null {
    return this.db.transaction(() => {
      const topic = this.getTopic(topicId);
      if (topic === null || topic.status !== 'active') return null;
      const mark = this.sql.prepare(
        'UPDATE topic_items SET synthesized = 1 WHERE id = ? AND topic_id = ? AND text = ?',
      );
      for (const item of read) mark.run(item.id, topicId, item.text);
      const covered = (
        this.sql
          .prepare('SELECT COUNT(*) AS n FROM topic_items WHERE topic_id = ? AND synthesized = 1')
          .get(topicId) as { n: number }
      ).n;
      const version = topic.synthesisVersion + 1;
      const content = JSON.stringify(build.synthesis);
      this.sql
        .prepare(
          'INSERT INTO topic_syntheses (topic_id, version, content, added, contributions, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(topicId, version, content, JSON.stringify(build.added), covered, now);
      this.sql
        .prepare('UPDATE topics SET synthesis = ?, synthesis_version = ?, updated_at = ? WHERE id = ?')
        .run(content, version, now, topicId);
      return version;
    });
  }

  /** The versions of the synthesis of a topic, the latest first. */
  synthesisVersions(topicId: string): SynthesisVersion[] {
    return (
      this.sql
        .prepare(
          'SELECT version, added, contributions, created_at FROM topic_syntheses WHERE topic_id = ? ORDER BY version DESC',
        )
        .all(topicId) as { version: number; added: string; contributions: number; created_at: number }[]
    ).map((row) => ({
      topicId,
      version: row.version,
      added: parseAdditions(row.added),
      contributions: row.contributions,
      createdAt: row.created_at,
    }));
  }

  /** The item a source stored under `ref`, if any. */
  findItem(source: ItemSource, ref: string): TopicItem | null {
    const row = this.sql
      .prepare('SELECT * FROM topic_items WHERE source = ? AND source_ref = ?')
      .get(source, ref) as unknown as ItemRow | undefined;
    return row === undefined ? null : itemFromRow(row);
  }

  /**
   * Replaces the text of an item (a note edited after it was collected), cut as every item text is. An attached item
   * counts as a new contribution of its topic, so the next synthesis reads it again.
   */
  setItemText(id: string, text: string, now = Date.now()): boolean {
    return this.db.transaction(() => {
      const changed =
        Number(
          this.sql.prepare('UPDATE topic_items SET text = ?, synthesized = 0 WHERE id = ?').run(clipItemText(text), id)
            .changes,
        ) > 0;
      if (changed)
        this.sql
          .prepare(
            'UPDATE topics SET last_contribution_at = ?, updated_at = ? WHERE id = (SELECT topic_id FROM topic_items WHERE id = ?)',
          )
          .run(now, now, id);
      return changed;
    });
  }

  // Sessions subscribed to a topic ([SPEC-TP-5])

  /** False when the session is already subscribed. `lastVersion`: the synthesis it has received. */
  subscribe(topicId: string, sessionId: string, lastVersion: number, now = Date.now()): boolean {
    return (
      Number(
        this.sql
          .prepare(
            'INSERT OR IGNORE INTO topic_subscriptions (topic_id, session_id, last_version, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(topicId, sessionId, lastVersion, now).changes,
      ) > 0
    );
  }

  unsubscribe(topicId: string, sessionId: string): boolean {
    return (
      Number(
        this.sql
          .prepare('DELETE FROM topic_subscriptions WHERE topic_id = ? AND session_id = ?')
          .run(topicId, sessionId).changes,
      ) > 0
    );
  }

  /** The active topics a session is subscribed to, the oldest subscription first. */
  subscribedTopics(sessionId: string): Topic[] {
    const ids = this.sql
      .prepare(
        `SELECT topics.id FROM topic_subscriptions JOIN topics ON topics.id = topic_subscriptions.topic_id
         WHERE topic_subscriptions.session_id = ? AND topics.status = 'active'
         ORDER BY topic_subscriptions.created_at, topic_subscriptions.rowid`,
      )
      .all(sessionId) as { id: string }[];
    return ids.map(({ id }) => this.getTopic(id) as Topic);
  }

  /** The sessions subscribed to a topic and the version of its synthesis each one has received, the oldest first. */
  subscribersOf(topicId: string): { sessionId: string; lastVersion: number; createdAt: number }[] {
    return (
      this.sql
        .prepare(
          'SELECT session_id, last_version, created_at FROM topic_subscriptions WHERE topic_id = ? ORDER BY created_at, rowid',
        )
        .all(topicId) as { session_id: string; last_version: number; created_at: number }[]
    ).map((row) => ({ sessionId: row.session_id, lastVersion: row.last_version, createdAt: row.created_at }));
  }

  /** The version of the synthesis the session has received from the topic, null when it is not subscribed. */
  receivedVersion(topicId: string, sessionId: string): number | null {
    const row = this.sql
      .prepare('SELECT last_version FROM topic_subscriptions WHERE topic_id = ? AND session_id = ?')
      .get(topicId, sessionId) as { last_version: number } | undefined;
    return row === undefined ? null : row.last_version;
  }

  /**
   * What the active topics a session is subscribed to hold that it has not received: the whole synthesis when it has
   * received nothing (version 0), else what the versions after the last one received added. A topic whose new versions
   * added nothing is listed with no additions, so that the session is still moved to its version. Nothing is marked
   * here: `markReceived` does it once the text is made.
   */
  pendingNews(sessionId: string): { topicId: string; version: number; topic: NewsTopic | null }[] {
    const rows = this.sql
      .prepare(
        `SELECT topics.id, topics.slug, topics.title, topics.synthesis, topics.synthesis_version, topic_subscriptions.last_version
         FROM topic_subscriptions JOIN topics ON topics.id = topic_subscriptions.topic_id
         WHERE topic_subscriptions.session_id = ? AND topics.status = 'active'
           AND topics.synthesis_version > topic_subscriptions.last_version
         ORDER BY topic_subscriptions.created_at, topic_subscriptions.rowid`,
      )
      .all(sessionId) as {
      id: string;
      slug: string;
      title: string;
      synthesis: string | null;
      synthesis_version: number;
      last_version: number;
    }[];
    return rows.map((row) => {
      const named = { slug: row.slug, title: row.title };
      if (row.last_version === 0) {
        const synthesis = parseSynthesis(row.synthesis);
        return {
          topicId: row.id,
          version: row.synthesis_version,
          topic: synthesis === null ? null : { ...named, kind: 'full', synthesis },
        };
      }
      const additions = (
        this.sql
          .prepare('SELECT added FROM topic_syntheses WHERE topic_id = ? AND version > ? ORDER BY version')
          .all(row.id, row.last_version) as { added: string }[]
      ).flatMap((version) => parseAdditions(version.added));
      return {
        topicId: row.id,
        version: row.synthesis_version,
        topic: additions.length === 0 ? null : { ...named, kind: 'news', additions },
      };
    });
  }

  /** The session has received the synthesis of each topic up to this version; never backwards. */
  markReceived(sessionId: string, received: { topicId: string; version: number }[]): void {
    const update = this.sql.prepare(
      'UPDATE topic_subscriptions SET last_version = ? WHERE topic_id = ? AND session_id = ? AND last_version < ?',
    );
    for (const { topicId, version } of received) update.run(version, topicId, sessionId, version);
  }

  // Notes of meetings ([SPEC-TP-2])

  getNote(eventKey: string): MeetingNote | null {
    const row = this.sql.prepare('SELECT * FROM meeting_notes WHERE event_key = ?').get(eventKey) as unknown as
      NoteRow | undefined;
    return row === undefined ? null : noteFromRow(row);
  }

  /** One note per meeting: writing again replaces the text and keeps the note, its id and its creation time. */
  saveNote(input: { eventKey: string; title: string; start: number; text: string }, now = Date.now()): MeetingNote {
    this.sql
      .prepare(
        `INSERT INTO meeting_notes (id, event_key, title, start, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (event_key) DO UPDATE SET title = excluded.title, start = excluded.start, text = excluded.text, updated_at = excluded.updated_at`,
      )
      .run(randomUUID(), input.eventKey, input.title, input.start, input.text, now, now);
    return this.getNote(input.eventKey) as MeetingNote;
  }

  private touch(topicId: string, now: number): void {
    this.sql.prepare('UPDATE topics SET last_contribution_at = ? WHERE id = ?').run(now, topicId);
  }
}
