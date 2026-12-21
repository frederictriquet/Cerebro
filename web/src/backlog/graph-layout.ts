import type { TaskGraph } from './graph.ts';

// [SPEC-DP-4] Where the Carte puts its cards and where its links go: plain numbers in pixels, at the zoom 100 %. Nothing
// here reads the page: a card has the same size whatever it holds, a column the same width, so the positions follow from
// the graph alone, and a change of zoom is a change of scale.

/** The size of a card. */
export const CARD = { width: 204, height: 58 } as const;

export const GRID = {
  /** Width of the column of the lane heads. */
  head: 140,
  /** Width of a column of cards, the room of its links included. */
  column: 264,
  /** Height of the row of the level headers. */
  levelHead: 34,
  /** Room above and below the cards of a lane. */
  pad: 10,
  /** Room between two cards of the same level in a lane. */
  gap: 8,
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
function route(from: PlacedCard, to: PlacedCard): Pick<PlacedLink, 'd' | 'mid'> {
  const fromMid = from.y + CARD.height / 2;
  const toMid = to.y + CARD.height / 2;
  const middle = (a: number, b: number): number => round((a + b) / 2);
  if (to.x === from.x) {
    const down = to.y >= from.y;
    const fromY = down ? from.y + CARD.height : from.y;
    const toY = down ? to.y : to.y + CARD.height;
    const x = from.x + CARD.width / 2;
    // The middle of a cubic curve with equal reaches at both ends is the middle of its two ends.
    return { d: dropPath(x, fromY, x, toY), mid: { x: round(x), y: middle(fromY, toY) } };
  }
  const forward = to.x > from.x;
  const fromX = forward ? from.x + CARD.width : from.x;
  const toX = forward ? to.x : to.x + CARD.width;
  return { d: linkPath(fromX, fromMid, toX, toMid), mid: { x: middle(fromX, toX), y: middle(fromMid, toMid) } };
}

/** [SPEC-DP-4] The place of every card of the lanes, the lanes and the columns, and the path of every link between them. */
export function layoutGraph(graph: TaskGraph): MapLayout {
  const columns = graph.columns.map((column, index): PlacedColumn => ({
    level: column.level,
    afterCycle: column.afterCycle,
    x: GRID.head + index * GRID.column,
    width: GRID.column,
  }));
  const columnOf = new Map(columns.map((column) => [column.level, column]));

  const cards = new Map<string, PlacedCard>();
  const lanes: PlacedLane[] = [];
  let top = GRID.levelHead;
  for (const lane of graph.lanes) {
    // The cards of one level of a lane pile up, in the order of the lane.
    const stacked = new Map<number, number>();
    for (const node of lane.nodes) {
      const column = columnOf.get(node.level);
      if (column === undefined) continue;
      const row = stacked.get(node.level) ?? 0;
      stacked.set(node.level, row + 1);
      cards.set(node.task.id, {
        id: node.task.id,
        x: column.x + (column.width - CARD.width) / 2,
        y: top + GRID.pad + row * (CARD.height + GRID.gap),
      });
    }
    const rows = Math.max(1, ...stacked.values());
    const height = GRID.pad * 2 + rows * CARD.height + (rows - 1) * GRID.gap;
    lanes.push({ key: lane.key, y: top, height });
    top += height;
  }

  const links: PlacedLink[] = [];
  for (const link of graph.links) {
    const from = cards.get(link.from);
    const to = cards.get(link.to);
    if (from === undefined || to === undefined) continue;
    links.push({ id: link.id, ...route(from, to) });
  }
  return { width: GRID.head + columns.length * GRID.column, height: top, columns, lanes, cards, links };
}
