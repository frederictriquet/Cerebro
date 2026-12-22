import { useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { clock } from '../calendar.ts';
import { DayCounts } from './DayCounts.tsx';
import {
  BAND_REFUSAL,
  dragAttributes,
  dragPayloadOf,
  dropProblem,
  dropTime,
  dropTop,
  type DragHandlers,
} from './drop-model.ts';
import {
  blockBox,
  DAY_FROM_HOUR,
  DAY_TO_HOUR,
  dayTitle,
  dayTracks,
  foldBlocks,
  gridColumns,
  hourMarks,
  type Block,
  type DayColumn,
  type FoldedGroup,
  type GridItem,
  type MoreBlock,
  type SpanBar,
} from './grid-model.ts';

// [SPEC-AG-6] The grid of the week or of the day: a column a day, the hours of the day in the middle (9 h to 20 h), the
// night above and the evening below in narrow bands that list what they hold in chips. Meetings are read-only; runs
// say where they stand; the sessions that no item started have a narrow strip at the right of the column. A block is a
// button: it picks the entry for the inspector. A run that has not started and a to-do item can be dragged to another
// hour of a day: the column draws where it would land, snapped to a quarter of an hour; the bands refuse a drop.
// [SPEC-AG-1] The events of 24 hours or more (a leave, a trip) are bands above the grid, over the days they cover.

const HOURS = DAY_TO_HOUR - DAY_FROM_HOUR;

function Chip({
  item,
  selected,
  drag,
  onSelect,
}: {
  item: GridItem;
  selected: boolean;
  drag?: DragHandlers;
  onSelect: (key: string) => void;
}) {
  return (
    <button
      type="button"
      {...dragAttributes(dragPayloadOf(item), drag)}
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
  drag,
  onSelect,
}: {
  block: Block;
  sided: boolean;
  selected: boolean;
  drag?: DragHandlers;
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
      {...dragAttributes(dragPayloadOf(item), drag)}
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

/** The « +N » that stands for the entries of a crowded column that no longer fit side by side. */
export function MoreButton({
  more,
  sided,
  onMore,
}: {
  more: MoreBlock;
  sided: boolean;
  onMore: (items: GridItem[]) => void;
}) {
  const box = blockBox(more, sided);
  // The « +N » of the strip of the sessions is at the right edge and grows to the left when its text needs more room
  // than the strip has (a column of 110 px has a strip of 22 px: « +15 » would be cut).
  const style: CSSProperties = more.side
    ? { top: `${more.top}%`, height: `${more.height}%`, right: 0, minWidth: `${box.width}%` }
    : { top: `${more.top}%`, height: `${more.height}%`, left: `${box.left}%`, width: `${box.width}%` };
  const label = `${more.items.length} entrées de plus : ${more.items.map((item) => item.title).join(', ')}`;
  return (
    <button
      type="button"
      className={`ag-more${more.side ? ' side' : ''}`}
      style={style}
      aria-label={label}
      title={label}
      onClick={() => onMore(more.items)}
    >
      {`+${more.items.length}`}
    </button>
  );
}

/**
 * The width of the element, in pixels, as it is laid out; unknown (infinite: nothing is folded) before the first
 * measure, and where nothing is laid out.
 */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const read = (): void => setWidth(element.clientWidth === 0 ? Infinity : element.clientWidth);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** The blocks of a column, folded into « +N » where the column is too narrow for the entries that overlap. */
export function ColumnBlocks({
  column,
  selected,
  drag,
  onSelect,
  onMore,
}: {
  column: DayColumn;
  selected: string | null;
  drag?: DragHandlers;
  onSelect: (key: string) => void;
  onMore: (group: FoldedGroup) => void;
}) {
  const { ref, width } = useWidth();
  const { blocks, more } = foldBlocks(column.blocks, column.sided, width);
  return (
    <div className="ag-blocks" ref={ref}>
      {blocks.map((block) => (
        <BlockButton
          key={block.item.key}
          block={block}
          sided={column.sided}
          selected={block.item.key === selected}
          drag={drag}
          onSelect={onSelect}
        />
      ))}
      {more.map((fold) => (
        <MoreButton
          key={fold.key}
          more={fold}
          sided={column.sided}
          onMore={(items) => onMore({ title: `${dayTitle(column.day)} : ${items.length} entrées de plus`, items })}
        />
      ))}
    </div>
  );
}

function Band({
  name,
  items,
  selected,
  drag,
  onSelect,
}: {
  name: string;
  items: GridItem[];
  selected: string | null;
  drag?: DragHandlers;
  onSelect: (key: string) => void;
}) {
  // A band lists what falls outside the hours: it takes a drop only to say so.
  const carried = drag?.active ?? null;
  return (
    <div
      className="ag-band"
      role="group"
      aria-label={name}
      onDragOver={carried === null ? undefined : (event) => event.preventDefault()}
      onDrop={
        drag === undefined || carried === null
          ? undefined
          : (event) => {
              event.preventDefault();
              drag.refuse(BAND_REFUSAL);
            }
      }
    >
      {items.map((item) => (
        <Chip key={item.key} item={item} selected={item.key === selected} drag={drag} onSelect={onSelect} />
      ))}
    </div>
  );
}

/** Where the pointer of a drag is in the hours of a column, as a time of that day. */
function dropAt(event: DragEvent<HTMLElement>, column: Pick<DayColumn, 'day'>): number {
  const box = event.currentTarget.getBoundingClientRect();
  return dropTime(column.day, box.height === 0 ? 0 : (event.clientY - box.top) / box.height);
}

export function AgendaGrid({
  columns,
  spans = [],
  selected,
  now,
  drag,
  onSelect,
  onMore = () => undefined,
}: {
  columns: DayColumn[];
  /** The events of 24 hours or more over the columns, one band each. */
  spans?: SpanBar[];
  selected: string | null;
  /** The clock of the screen: a drop on an hour that is over is drawn as refused. */
  now: number;
  /** Without it the grid takes no drag. */
  drag?: DragHandlers;
  onSelect: (key: string) => void;
  /** A « +N » was clicked: the entries it folds are to be listed. */
  onMore?: (group: FoldedGroup) => void;
}) {
  // The column and the hour where a drag is over the grid, for the line that says where a drop would land.
  const [hover, setHover] = useState<{ key: string; at: number } | null>(null);
  // Nothing is carried any more (dropped, cancelled): the line goes, so the next drag does not start with the old one.
  if (hover !== null && (drag === undefined || drag.active === null)) setHover(null);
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
      {spans.length === 0 ? null : (
        <>
          <div className="ag-label">Multi-jours</div>
          <div
            className="ag-spans"
            role="group"
            aria-label="Événements de plusieurs jours"
            style={{ gridTemplateColumns: dayTracks(columns) }}
          >
            {spans.map((bar) => (
              <div
                key={bar.key}
                className={`ag-span${bar.before ? ' before' : ''}${bar.after ? ' after' : ''}`}
                style={{ gridColumn: `${bar.first + 1} / ${bar.last + 2}`, gridRow: bar.row + 1 }}
                role="note"
                title={bar.label}
                aria-label={bar.label}
              >
                {bar.title}
              </div>
            ))}
          </div>
        </>
      )}
      <div className="ag-label">Nuit</div>
      {columns.map((column) => (
        <Band
          key={column.key}
          name={`Avant ${DAY_FROM_HOUR} h, ${column.weekday} ${column.date}`}
          items={column.night}
          selected={selected}
          drag={drag}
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
          onDragOver={(event) => {
            if (drag === undefined || drag.active === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            const at = dropAt(event, column);
            setHover((current) =>
              current?.key === column.key && current.at === at ? current : { key: column.key, at },
            );
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(null);
          }}
          onDrop={(event) => {
            if (drag === undefined || drag.active === null) return;
            event.preventDefault();
            drag.drop(drag.active, dropAt(event, column));
          }}
        >
          <ColumnBlocks column={column} selected={selected} drag={drag} onSelect={onSelect} onMore={onMore} />
          {drag === undefined || drag.active === null || hover === null || hover.key !== column.key ? null : (
            <div
              className={`ag-drop${dropProblem(drag.active, hover.at, now) === null ? '' : ' refused'}`}
              style={{ top: `${dropTop(column.day, hover.at)}%` }}
              role="presentation"
              aria-hidden="true"
            >
              <span className="ag-drop-hour">{clock(hover.at)}</span>
            </div>
          )}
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
          drag={drag}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
