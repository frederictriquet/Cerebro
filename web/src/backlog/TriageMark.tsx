import type { RowStatus } from './triage-cell.ts';
import { TriageIcon } from './TriageIcon.tsx';

/** The mark before the text of the « Triage » cell: the icon of a verdict, else a dot (hollow when it waits, dotted when it is being analysed). */
export function TriageMark({ tone }: { tone: RowStatus['tone'] }) {
  if (tone === 'autonomous' || tone === 'human' || tone === 'prerequisite') return <TriageIcon kind={tone} />;
  const shape = tone === 'running' ? ' dotted' : tone === 'todo' || tone === 'none' || tone === 'done' ? ' hollow' : '';
  return <i className={`triage-mark${shape}`} aria-hidden="true" />;
}
