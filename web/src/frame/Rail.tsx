import type { ReactNode } from 'react';
import { awaitsAnswer, scopeAnswers } from '../backlog/decision-signal.ts';
import { plural } from '../format.ts';
import { usePipeline } from '../pipeline/usePipeline.ts';
import { href, type Route } from '../route.ts';
import { useStore } from '../store.tsx';
import { useTopicNews } from '../topics/useTopicNews.ts';
import { useCopiesToIntegrate } from '../worktrees/CopiesToIntegrate.tsx';
import { railHash, routeRailItem, scopeAttention, type RailItem } from './scope.ts';

// [SPEC-UI-1] Vertical rail of spaces. Badges: the sessions to deal with on Sessions, what waits for the owner's answer on Tâches,
// the copies to integrate on Git, the followed topics with news on Topics.
// `hint` is the shortcut of [SPEC-UI-11], shown in the tooltip.
const ITEMS: readonly { id: RailItem; label: string; hint?: string }[] = [
  { id: 'home', label: 'Accueil' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'tasks', label: 'Tâches', hint: 'G puis T' },
  { id: 'agenda', label: 'Agenda', hint: 'G puis A' },
  { id: 'topics', label: 'Topics' },
  { id: 'git', label: 'Git', hint: 'G puis G' },
  { id: 'council', label: 'Council' },
  { id: 'stats', label: 'Stats' },
];
const SETTINGS: { id: RailItem; label: string } = { id: 'settings', label: 'Réglages' };

// Outline of a gear: eight teeth around a circle.
const GEAR_PATH = (() => {
  const teeth = 8;
  const corners: string[] = [];
  for (let tooth = 0; tooth < teeth; tooth += 1) {
    for (const [offset, radius] of [
      [-16, 7.4],
      [-9, 9.6],
      [9, 9.6],
      [16, 7.4],
    ] as const) {
      const angle = (((tooth * 360) / teeth + offset) * Math.PI) / 180;
      corners.push(`${(12 + radius * Math.cos(angle)).toFixed(2)} ${(12 + radius * Math.sin(angle)).toFixed(2)}`);
    }
  }
  return `M${corners.join('L')}Z`;
})();

const ICONS: Record<RailItem, ReactNode> = {
  home: <path d="M3.5 11 12 4l8.5 7M5.5 9.8V20h4.5v-5.5h4V20h4.5V9.8" />,
  sessions: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="m7.5 10 3 2.5-3 2.5M12.5 15h4" />
    </>
  ),
  tasks: <path d="M4 7.2l1.6 1.6 3-3.2M4 13.2l1.6 1.6 3-3.2M4 19.2l1.6 1.6 3-3.2M12 7h8M12 13h8M12 19h8" />,
  agenda: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  topics: <path d="M9.5 4 8 20M16 4l-1.5 16M4.5 9h16M3.5 15h16" />,
  git: (
    <>
      <circle cx="6" cy="5.5" r="2" />
      <circle cx="6" cy="18.5" r="2" />
      <circle cx="18" cy="9" r="2" />
      <path d="M6 7.5v9M18 11c0 4-6 3.5-11 6.3" />
    </>
  ),
  council: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <circle cx="17" cy="9" r="2.3" />
      <path d="M16 14.2c2.8-.4 5 1.4 5 4.3" />
    </>
  ),
  stats: <path d="M5 20V11M12 20V4M19 20v-6" />,
  settings: (
    <>
      <path d={GEAR_PATH} />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
};

function RailLink({
  item,
  projectId,
  current,
  badge,
  onNavigate,
}: {
  item: { id: RailItem; label: string; hint?: string };
  projectId: string | null;
  current: RailItem;
  /** `text` replaces the number (« ! » for a reading that failed). */
  badge?: { count: number; tone: 'waiting' | 'idle'; label: string; text?: string };
  onNavigate: () => void;
}) {
  const active = item.id === current;
  return (
    <a
      className={`rail-item${active ? ' on' : ''}`}
      href={href(railHash(projectId, item.id))}
      aria-current={active ? 'page' : undefined}
      title={item.hint === undefined ? item.label : `${item.label} (${item.hint})`}
      onClick={onNavigate}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {ICONS[item.id]}
      </svg>
      <span>{item.label}</span>
      {badge !== undefined && (badge.count > 0 || badge.text !== undefined) ? (
        <span
          className={`rail-badge ${badge.tone}`}
          role="status"
          aria-label={badge.label}
          title={badge.text === undefined ? undefined : badge.label}
        >
          {badge.text ?? badge.count}
        </span>
      ) : null}
    </a>
  );
}

/**
 * Rail of spaces: the badge of Sessions counts the sessions that stop for the user in the scope, the badge of Git the
 * copies of the scope that are ready to integrate.
 */
export function Rail({
  route,
  projectId,
  onNavigate,
}: {
  route: Route;
  projectId: string | null;
  onNavigate: () => void;
}) {
  const { sessions, questions } = useStore();
  const current = routeRailItem(route);
  const { total, waiting } = scopeAttention(sessions, projectId);
  const { copies } = useCopiesToIntegrate(projectId);
  const sessionsBadge = {
    count: total,
    tone: waiting > 0 ? ('waiting' as const) : ('idle' as const),
    label: `${total} ${total > 1 ? 'sessions à traiter' : 'session à traiter'}`,
  };
  const gitBadge = {
    count: copies.length,
    tone: 'idle' as const,
    label: plural(copies.length, 'copie à intégrer', 'copies à intégrer'),
  };
  // [SPEC-PL-3] Tâches: the number of « Attend ta réponse » in the scope; nothing is drawn while it is zero.
  const { count: answers } = scopeAnswers(usePipeline(projectId).view, questions, projectId);
  const tasksBadge = { count: answers, tone: 'waiting' as const, label: `${answers} ${awaitsAnswer(answers)}` };
  // [SPEC-TP-7] Topics: the followed topics of the scope that received contributions since they were last read.
  const news = useTopicNews(projectId);
  const topicsBadge =
    news.error === null
      ? {
          count: news.count,
          tone: 'idle' as const,
          label: plural(news.count, 'topic suivi enrichi', 'topics suivis enrichis'),
        }
      : { count: 0, tone: 'waiting' as const, label: news.error, text: '!' };
  return (
    <nav className="rail" id="rail" aria-label="Espaces">
      {ITEMS.map((item) => (
        <RailLink
          key={item.id}
          item={item}
          projectId={projectId}
          current={current}
          badge={
            item.id === 'sessions'
              ? sessionsBadge
              : item.id === 'git'
                ? gitBadge
                : item.id === 'tasks'
                  ? tasksBadge
                  : item.id === 'topics'
                    ? topicsBadge
                    : undefined
          }
          onNavigate={onNavigate}
        />
      ))}
      <span className="rail-spacer" />
      <RailLink item={SETTINGS} projectId={projectId} current={current} onNavigate={onNavigate} />
    </nav>
  );
}
