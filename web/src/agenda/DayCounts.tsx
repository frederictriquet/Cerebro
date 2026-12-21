import { Fragment } from 'react';
import { dayCountParts, type DayColumn } from './grid-model.ts';

/** [SPEC-AG-6] The counts of a day, « 2 réu. · 7 exéc. · 1 à faire »: each one stays whole when the line wraps. */
export function DayCounts({
  column,
  className,
}: {
  column: Pick<DayColumn, 'meetings' | 'runs' | 'todos'>;
  className: string;
}) {
  return (
    <span className={className}>
      {dayCountParts(column).map((part, index) => (
        <Fragment key={part}>
          {index === 0 ? null : ' · '}
          <span className="day-count">{part}</span>
        </Fragment>
      ))}
    </span>
  );
}
