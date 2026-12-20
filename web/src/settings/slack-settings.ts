import {
  WATCH_DELIVERIES,
  WATCH_ENDED_DELIVERIES,
  type Project,
  type ProjectSlackSettings,
  type WatchDelivery,
  type WatchEndedDelivery,
} from '../../../shared/types.ts';

// [SPEC-UI-9] What Cerebro posts to Slack for one project: the machine's settings, nothing, or the project's own.

export type SlackChoice = 'machine' | 'off' | 'custom';
export type Posting = Omit<ProjectSlackSettings, 'mode'>;

/** Starting values of an own setting while the machine's are not known. */
export const FALLBACK_POSTING: Posting = {
  waiting: true,
  idle: false,
  agentMessages: true,
  watchDeliveryLive: ['inject'],
  watchDeliveryEnded: ['dm'],
};

export function postingOf(settings: Posting): Posting {
  const { waiting, idle, agentMessages, watchDeliveryLive, watchDeliveryEnded } = settings;
  return { waiting, idle, agentMessages, watchDeliveryLive, watchDeliveryEnded };
}

export function slackChoice(own: ProjectSlackSettings | null): SlackChoice {
  return own === null ? 'machine' : own.mode;
}

/** Short label of the Slack setting of a project, for the machine panel that lists the projects with their own. */
export function projectSlackLabel(project: Pick<Project, 'slackSettings'>): string | null {
  if (project.slackSettings === null) return null;
  return project.slackSettings.mode === 'off' ? 'coupé' : 'personnalisé';
}

export type SlackChange =
  | { kind: 'choice'; choice: SlackChoice }
  | { kind: 'alert'; key: 'waiting' | 'idle' | 'agentMessages'; on: boolean }
  | { kind: 'live'; mode: WatchDelivery; on: boolean }
  | { kind: 'ended'; mode: WatchEndedDelivery; on: boolean };

// Canonical order of the modes, whatever the order of the clicks.
function withMode<T extends string>(all: readonly T[], current: readonly T[], mode: T, on: boolean): T[] {
  return all.filter((candidate) => (candidate === mode ? on : current.includes(candidate)));
}

/**
 * The setting to save after one change of the card; null: the project follows the machine. `machine` holds the
 * machine's values, from which an own setting starts. A change that would leave no way to deliver a watched message
 * to a running session leaves the setting as it is.
 */
export function nextProjectSlack(
  own: ProjectSlackSettings | null,
  machine: Posting | null,
  change: SlackChange,
): ProjectSlackSettings | null {
  const base = own === null ? postingOf(machine ?? FALLBACK_POSTING) : postingOf(own);
  if (change.kind === 'choice') return change.choice === 'machine' ? null : { mode: change.choice, ...base };
  const mode = own?.mode ?? 'custom';
  switch (change.kind) {
    case 'alert': {
      const posting: Posting = { ...base };
      posting[change.key] = change.on;
      return { mode, ...posting };
    }
    case 'live': {
      const live = withMode(WATCH_DELIVERIES, base.watchDeliveryLive, change.mode, change.on);
      return live.length === 0 ? own : { mode, ...base, watchDeliveryLive: live };
    }
    case 'ended':
      return {
        mode,
        ...base,
        watchDeliveryEnded: withMode(WATCH_ENDED_DELIVERIES, base.watchDeliveryEnded, change.mode, change.on),
      };
  }
}
