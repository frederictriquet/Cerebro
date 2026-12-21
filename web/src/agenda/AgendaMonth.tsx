import { DayCounts } from './DayCounts.tsx';
import { dayCounts, dayTitle, type DayColumn } from './grid-model.ts';
import { sameMonth } from './period.ts';

// [SPEC-AG-6] The month: a box a day, in whole weeks, with the number of meetings and of executions of the day. A box
// is a button that opens the day; the days around the month are dimmed.

const monthShort = (day: number): string => new Date(day).toLocaleDateString('fr-FR', { month: 'short' });

export function AgendaMonth({
  columns,
  anchor,
  onPickDay,
}: {
  columns: DayColumn[];
  /** The day the screen is on: its month is the one shown. */
  anchor: number;
  onPickDay: (day: number) => void;
}) {
  return (
    <div className="agenda-month" role="group" aria-label="Mois de l’agenda">
      {columns.slice(0, 7).map((column) => (
        <div key={column.key} className={`am-head${column.weekend ? ' weekend' : ''}`}>
          {column.weekday}
        </div>
      ))}
      {columns.map((column) => {
        const counts = dayCounts(column);
        return (
          <button
            key={column.key}
            type="button"
            className={`am-cell${column.today ? ' today' : ''}${column.weekend ? ' weekend' : ''}${sameMonth(column.day, anchor) ? '' : ' outside'}`}
            aria-label={`${dayTitle(column.day)} : ${counts === '' ? 'rien de prévu' : counts}`}
            aria-current={column.today ? 'date' : undefined}
            onClick={() => onPickDay(column.day)}
          >
            <span className="am-date">{column.date === 1 ? `1 ${monthShort(column.day)}` : column.date}</span>
            <DayCounts className="am-counts" column={column} />
          </button>
        );
      })}
    </div>
  );
}
