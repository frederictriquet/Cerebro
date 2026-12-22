import type { ReactNode } from 'react';
import type { TriageKey } from './list-model.ts';

// [SPEC-PL-1] The marks of the verdicts, as the mockup draws them: a robot for what an agent can do alone, a person for
// what waits for the owner, a link for what waits for another task.
const PATHS: Record<TriageKey, ReactNode> = {
  autonomous: (
    <>
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 4v4" />
      <circle cx="12" cy="3.5" r="1" />
      <path d="M9 13.5v1M15 13.5v1" />
      <path d="M2 13v3M22 13v3" />
    </>
  ),
  human: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c.6-4.2 3.8-7 8-7s7.4 2.8 8 7" />
    </>
  ),
  prerequisite: (
    <>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
    </>
  ),
};

export function TriageIcon({ kind }: { kind: TriageKey }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[kind]}
    </svg>
  );
}
