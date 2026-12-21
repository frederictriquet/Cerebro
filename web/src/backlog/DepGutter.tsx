import type { CSSProperties } from 'react';
import { FIRST_LANE_X, lanePitch, NODE_X, type Gutter, type GutterCell as Cell, type LaneMark } from './gutter.ts';
import './backlog.css';

// [SPEC-DP-3] The « Dép. » gutter of the Liste, drawn cell by cell: each row of the table carries the part of every lane
// that runs through it, so that rows of unequal heights need no measure. Lanes are vertical lines that overlap the
// borders between rows by 1 px (no gap); an end of a link is a short horizontal stub from the node of the row to the
// lane, with an arrowhead on the row that waits. Decoration: the text of the row says the same (`aria-hidden`).

const NODE_RADIUS = 4;

// The middle of the row, `shift` px lower (higher when negative).
const middleOf = (shift: number): string =>
  shift === 0 ? '50%' : shift < 0 ? `calc(50% - ${-shift}px)` : `calc(50% + ${shift}px)`;

function Lane({ mark, pitch }: { mark: LaneMark; pitch: number }) {
  const x = FIRST_LANE_X + mark.lane * pitch;
  const style: CSSProperties = {
    left: x,
    top: mark.part === 'first' ? middleOf(mark.offset) : '-1px',
    bottom: mark.part === 'last' ? middleOf(-mark.offset) : '-1px',
  };
  const stub: CSSProperties = {
    left: NODE_X + NODE_RADIUS,
    width: x - NODE_X - NODE_RADIUS,
    top: middleOf(mark.offset),
  };
  return (
    <>
      <span className={`dep-lane ${mark.state}`} data-lane={mark.lane} data-part={mark.part} style={style} />
      {mark.part === 'through' ? null : (
        <span className={`dep-stub ${mark.state} ${mark.role}`} data-lane={mark.lane} style={stub} />
      )}
    </>
  );
}

function Cell({
  cell,
  pitch,
  shape = 'task',
}: {
  cell: Cell;
  pitch: number;
  /** A header of epic, folded, stands for the tasks it hides: a square node. */
  shape?: 'task' | 'epic';
}) {
  return (
    <td className="dep-gutter" aria-hidden="true">
      {cell.marks.map((mark) => (
        <Lane key={`${mark.lane}${mark.part}`} mark={mark} pitch={pitch} />
      ))}
      {cell.node ? <span className={`dep-node ${shape}`} style={{ left: NODE_X }} /> : null}
      {cell.external === null ? null : (
        <span
          className={`dep-external ${cell.external}`}
          title={
            cell.external === 'blocking'
              ? 'Attend une tâche d’un autre projet'
              : 'Dépend d’une tâche terminée d’un autre projet'
          }
        />
      )}
    </td>
  );
}

/** The gutter cell of a row that is in the model: a task line, the header of an epic, a header of group. */
export function GutterCell({ gutter, row, shape }: { gutter: Gutter; row: string; shape?: 'task' | 'epic' }) {
  return <Cell cell={gutter.cell(row)} pitch={lanePitch(gutter.lanes)} shape={shape} />;
}

/** The gutter cell of a row that is not in the model (the note under an epic): the lanes that run under `after`. */
export function GutterGap({ gutter, after }: { gutter: Gutter; after: string }) {
  return <Cell cell={{ marks: gutter.gap(after), node: false, external: null }} pitch={lanePitch(gutter.lanes)} />;
}
