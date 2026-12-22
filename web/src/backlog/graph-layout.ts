import type { TaskGraph } from './graph.ts';

// [SPEC-DP-4] Where the Carte puts its cards and where its links go: plain numbers in pixels, at the zoom 100 %. Nothing
// here reads the page: a card has the same height whatever it holds, a column the same width, so the positions follow from
// the graph alone and from the room the frame gives (when it has more than the columns need, they share it, as the
// mockup's grid does), and a change of zoom is a change of scale.

/** The size of a card at its narrowest: its width grows with the column when the frame has room. */
export const CARD = { width: 204, height: 46 } as const;

export const GRID = {
  /** Width of the column of the lane heads. */
  head: 132,
  /** The least width of a column of cards, the room of its links included. */
  column: 264,
  /** Height of the row of the level headers. */
  levelHead: 28,
  /** Room above and below the cards of a lane. */
  pad: 6,
  /** Room between two cards of the same level in a lane. */
  gap: 6,
  /** The least height of the lane of an epic: its head holds a title, a line of facts and a bar. */
  epicLane: 84,
  /** What the name of the project adds to it, in « Tous ». */
  projectLine: 14,
} as const;

/** The least the controls of a link leave it at each end, so that a short link still leaves and enters sideways. */
const LEAST_REACH = 36;
const MOST_REACH = 120;
/** The same, for a link between cards of one column, which leaves and enters from above and below. */
const LEAST_DROP = 14;
const MOST_DROP = 60;

export interface PlacedCard {
  id: string;
  /** The top left corner. */
  x: number;
  y: number;
}

export interface PlacedLane {
  key: string;
  y: number;
  height: number;
}

export interface PlacedColumn {
  level: number;
  afterCycle: boolean;
  x: number;
  width: number;
}

export interface PlacedLink {
  id: string;
  /** The SVG path, from the right edge of the task waited for to the left edge of the one that waits. */
  d: string;
  /** The middle of the link, where the mark of another project goes. */
  mid: { x: number; y: number };
}

export interface MapLayout {
  /** The width of a card: `CARD.width`, or more when the columns share the room of a wide frame. */
  cardWidth: number;
  width: number;
  height: number;
  columns: PlacedColumn[];
  lanes: PlacedLane[];
  /** By task id. The tasks of the strip « Hors graphe » have no place here. */
  cards: ReadonlyMap<string, PlacedCard>;
  links: PlacedLink[];
}

const round = (value: number): number => Math.round(value * 10) / 10;

/** A curve from `(fromX, fromY)` to `(toX, toY)` that leaves and enters sideways, toward the right or toward the left. */
export function linkPath(fromX: number, fromY: number, toX: number, toY: number): PlacedLink['d'] {
  const sign = toX >= fromX ? 1 : -1;
  const reach = sign * Math.max(LEAST_REACH, Math.min(MOST_REACH, Math.abs(toX - fromX) / 2));
  const points = [fromX, fromY, fromX + reach, fromY, toX - reach, toY, toX, toY].map(round);
  return `M${points[0]} ${points[1]} C${points[2]} ${points[3]}, ${points[4]} ${points[5]}, ${points[6]} ${points[7]}`;
}

/** The same between two cards of one column: it leaves and enters from above and below. */
export function dropPath(fromX: number, fromY: number, toX: number, toY: number): PlacedLink['d'] {
  const sign = toY >= fromY ? 1 : -1;
  const drop = sign * Math.max(LEAST_DROP, Math.min(MOST_DROP, Math.abs(toY - fromY) / 2));
  const points = [fromX, fromY, fromX, fromY + drop, toX, toY - drop, toX, toY].map(round);
  return `M${points[0]} ${points[1]} C${points[2]} ${points[3]}, ${points[4]} ${points[5]}, ${points[6]} ${points[7]}`;
}

/**
 * The path of a link from the card of the task waited for to the card of the one that waits. Forward (to a later column):
 * from the right edge to the left edge. Backward, which a finished prerequisite allows since it holds nothing back: from
 * the left edge to the right edge, so the arrow still points at the task that waits. Within a column: from the bottom of
 * the upper card to the top of the lower one, or the other way round.
 */
function route(from: PlacedCard, to: PlacedCard, cardWidth: number): Pick<PlacedLink, 'd' | 'mid'> {
  const fromMid = from.y + CARD.height / 2;
  const toMid = to.y + CARD.height / 2;
  const middle = (a: number, b: number): number => round((a + b) / 2);
  if (to.x === from.x) {
    const down = to.y >= from.y;
    const fromY = down ? from.y + CARD.height : from.y;
    const toY = down ? to.y : to.y + CARD.height;
    const x = from.x + cardWidth / 2;
    // The middle of a cubic curve with equal reaches at both ends is the middle of its two ends.
    return { d: dropPath(x, fromY, x, toY), mid: { x: round(x), y: middle(fromY, toY) } };
  }
  const forward = to.x > from.x;
  const fromX = forward ? from.x + cardWidth : from.x;
  const toX = forward ? to.x : to.x + cardWidth;
  return { d: linkPath(fromX, fromMid, toX, toMid), mid: { x: middle(fromX, toX), y: middle(fromMid, toMid) } };
}

/** The width of a column when the frame is `room` px wide at 100 %: the columns share it, none under `GRID.column`. */
export function columnWidth(columns: number, room: number | undefined): number {
  if (room === undefined || columns === 0) return GRID.column;
  return Math.max(GRID.column, Math.floor((room - GRID.head) / columns));
}

/** The frame the map is drawn in, at the zoom 100 %: what the columns and the lanes may stretch to. */
export interface MapRoom {
  width: number;
  height: number;
}

/**
 * [SPEC-DP-4] The place of every card of the lanes, the lanes and the columns, and the path of every link between them.
 * `room`: the frame at the zoom 100 %, when the columns may widen and the lanes grow to fill it, the cards staying
 * centred in their lane as the mockup's grid does.
 */
export function layoutGraph(graph: TaskGraph, room?: MapRoom): MapLayout {
  const wide = columnWidth(graph.columns.length, room?.width);
  const cardWidth = wide - (GRID.column - CARD.width);
  const columns = graph.columns.map((column, index): PlacedColumn => ({
    level: column.level,
    afterCycle: column.afterCycle,
    x: GRID.head + index * wide,
    width: wide,
  }));
  const columnOf = new Map(columns.map((column) => [column.level, column]));

  // The cards of one level of a lane pile up, in the order of the lane.
  const stacks = graph.lanes.map((lane) => {
    const stacked = new Map<number, number>();
    const rowOf = new Map<string, number>();
    for (const node of lane.nodes) {
      if (!columnOf.has(node.level)) continue;
      const row = stacked.get(node.level) ?? 0;
      stacked.set(node.level, row + 1);
      rowOf.set(node.task.id, row);
    }
    const rows = Math.max(1, ...stacked.values());
    const natural = GRID.pad * 2 + rows * CARD.height + (rows - 1) * GRID.gap;
    // The head of an epic lane holds a title, its facts and a bar, and the name of the project in « Tous ».
    const head = lane.kind === 'epic' ? GRID.epicLane + (lane.projectName === null ? 0 : GRID.projectLine) : 0;
    return { rowOf, rows, height: Math.max(natural, head) };
  });
  const drawn = stacks.reduce<number>((sum, stack) => sum + stack.height, GRID.levelHead);
  const extra = room === undefined || stacks.length === 0 ? 0 : Math.max(0, room.height - drawn) / stacks.length;

  const cards = new Map<string, PlacedCard>();
  const lanes: PlacedLane[] = [];
  let top = GRID.levelHead;
  graph.lanes.forEach((lane, at) => {
    const stack = stacks[at];
    if (stack === undefined) return;
    const height = stack.height + extra;
    // The pile is centred in the lane, whatever the lane's height.
    const pile = stack.rows * CARD.height + (stack.rows - 1) * GRID.gap;
    const start = top + (height - pile) / 2;
    for (const node of lane.nodes) {
      const column = columnOf.get(node.level);
      const row = stack.rowOf.get(node.task.id);
      if (column === undefined || row === undefined) continue;
      cards.set(node.task.id, {
        id: node.task.id,
        x: column.x + (column.width - cardWidth) / 2,
        y: round(start + row * (CARD.height + GRID.gap)),
      });
    }
    lanes.push({ key: lane.key, y: round(top), height: round(height) });
    top += height;
  });

  const links: PlacedLink[] = [];
  for (const link of graph.links) {
    const from = cards.get(link.from);
    const to = cards.get(link.to);
    if (from === undefined || to === undefined) continue;
    links.push({ id: link.id, ...route(from, to, cardWidth) });
  }
  return { cardWidth, width: GRID.head + columns.length * wide, height: round(top), columns, lanes, cards, links };
}
