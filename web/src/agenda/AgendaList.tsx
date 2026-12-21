import type { ListDay } from './grid-model.ts';

// [SPEC-AG-6] The list: the meetings, the runs, the to-do items and the sessions of the week in time order, a heading
// a day. A row is a button: it picks the entry for the inspector.

export function AgendaList({
  days,
  selected,
  onSelect,
}: {
  days: ListDay[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  if (days.length === 0)
    return (
      <p className="empty-hint" role="status">
        Rien de prévu sur cette période.
      </p>
    );
  return (
    <div className="agenda-list" role="group" aria-label="Liste de l’agenda">
      {days.map((day) => (
        <section key={day.key} className={`al-day${day.today ? ' today' : ''}`} aria-label={day.title}>
          <h3 className="al-title">
            {day.title}
            {day.today ? <span className="al-today">Aujourd’hui</span> : null}
          </h3>
          <ul className="al-rows">
            {day.items.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  className={`al-row ${item.tone}${item.past ? ' past' : ''}${item.key === selected ? ' sel' : ''}`}
                  aria-pressed={item.key === selected}
                  aria-label={item.label}
                  onClick={() => onSelect(item.key)}
                >
                  <span className="al-hour">{item.at}</span>
                  <span className="al-name">{item.title}</span>
                  <span className="al-meta">{item.meta}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
