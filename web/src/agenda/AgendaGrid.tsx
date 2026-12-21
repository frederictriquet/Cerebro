import type { CSSProperties } from 'react';
import { DayCounts } from './DayCounts.tsx';
import {
  blockBox,
  DAY_FROM_HOUR,
  DAY_TO_HOUR,
  gridColumns,
  hourMarks,
  type Block,
  type DayColumn,
  type GridItem,
} from './grid-model.ts';

// [SPEC-AG-6] The grid of the week or of the day: a column a day, the hours of the day in the middle (9 h to 20 h), the
// night above and the evening below in narrow bands that list what they hold in chips. Meetings are read-only; runs
// say where they stand; the sessions that no item started have a narrow strip at the right of the column. A block is a
// button: it picks the entry for the inspector.

const HOURS = DAY_TO_HOUR - DAY_FROM_HOUR;

function Chip({ item, selected, onSelect }: { item: GridItem; selected: boolean; onSelect: (key: string) => void }) {
  return (
    <button
      type="button"
      className={`ag-chip ${item.tone}${item.past ? ' past' : ''}${selected ? ' sel' : ''}`}
      aria-pressed={selected}
      aria-label={item.label}
      title={item.label}
      onClick={() => onSelect(item.key)}
    >
      <span className="ag-chip-hour">{item.at}</span> {item.title}
    </button>
  );
}

function BlockButton({
  block,
  sided,
  selected,
  onSelect,
}: {
  block: Block;
  sided: boolean;
  selected: boolean;
  onSelect: (key: string) => void;
}) {
  const { item } = block;
  const box = blockBox(block, sided);
  const style: CSSProperties = {
    top: `${block.top}%`,
    height: `${block.height}%`,
    left: `${box.left}%`,
    width: `${box.width}%`,
  };
  return (
    <button
      type="button"
      className={`ag-ev ${item.tone}${block.side ? ' side' : ''}${item.past ? ' past' : ''}${selected ? ' sel' : ''}${block.compact ? ' xs' : ''}`}
      style={style}
      aria-pressed={selected}
      aria-label={item.label}
      title={item.label}
      onClick={() => onSelect(item.key)}
    >
      <span className="ag-ev-title">{item.title}</span>
      {block.compact || item.meta === '' ? null : <span className="ag-ev-meta">{item.meta}</span>}
    </button>
  );
}

function Band({
  name,
  items,
  selected,
  onSelect,
}: {
  name: string;
  items: GridItem[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="ag-band" role="group" aria-label={name}>
      {items.map((item) => (
        <Chip key={item.key} item={item} selected={item.key === selected} onSelect={onSelect} />
      ))}
    </div>
  );
}

export function AgendaGrid({
  columns,
  selected,
  onSelect,
}: {
  columns: DayColumn[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const style = { gridTemplateColumns: gridColumns(columns), '--hours': HOURS } as CSSProperties;
  return (
    <div
      className={`agenda-grid${columns.length === 1 ? ' single' : ''}`}
      style={style}
      role="group"
      aria-label="Grille de l’agenda"
    >
      <div className="ag-corner" aria-hidden="true" />
      {columns.map((column) => (
        <div key={column.key} className={`ag-head${column.today ? ' today' : ''}${column.weekend ? ' weekend' : ''}`}>
          <span className="ag-day">
            {column.weekday} {column.date}
          </span>
          <DayCounts className="ag-counts" column={column} />
        </div>
      ))}
      <div className="ag-label">Nuit</div>
      {columns.map((column) => (
        <Band
          key={column.key}
          name={`Avant ${DAY_FROM_HOUR} h, ${column.weekday} ${column.date}`}
          items={column.night}
          selected={selected}
          onSelect={onSelect}
        />
      ))}
      <div className="ag-hours" aria-hidden="true">
        {hourMarks().map((mark) => (
          <span key={mark.hour} className="ag-hour" style={{ top: `${mark.top}%` }}>
            {mark.hour} h
          </span>
        ))}
      </div>
      {columns.map((column) => (
        <div
          key={column.key}
          className={`ag-col${column.today ? ' today' : ''}${column.weekend ? ' weekend' : ''}`}
          role="group"
          aria-label={`${column.weekday} ${column.date}`}
        >
          {column.blocks.map((block) => (
            <BlockButton
              key={block.item.key}
              block={block}
              sided={column.sided}
              selected={block.item.key === selected}
              onSelect={onSelect}
            />
          ))}
          {column.nowTop === null ? null : (
            <div className="ag-now" style={{ top: `${column.nowTop}%` }} role="presentation" aria-hidden="true" />
          )}
        </div>
      ))}
      <div className="ag-label">Soirée</div>
      {columns.map((column) => (
        <Band
          key={column.key}
          name={`Après ${DAY_TO_HOUR} h, ${column.weekday} ${column.date}`}
          items={column.evening}
          selected={selected}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
