import type { TaskGraph } from './graph.ts';

// [SPEC-DP-4] Where the Carte puts its cards and where its links go: plain numbers in pixels, at the zoom 100 %. Nothing
// here reads the page: a card has the same size whatever it holds, a column the same width, so the positions follow from
// the graph alone, and a change of zoom is a change of scale.

/** The size of a card. */
export const CARD = { width: 184, height: 54 } as const;

export const GRID = {
  /** Width of the column of the lane heads. */
  head: 140,
  /** Width of a column of cards, the room of its links included. */
  column: 240,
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

/** The path of a link from `(fromX, fromY)` to `(toX, toY)`: a curve that leaves sideways and enters sideways. */
export function linkPath(fromX: number, fromY: number, toX: number, toY: number): PlacedLink['d'] {
  const reach = Math.max(LEAST_REACH, Math.min(MOST_REACH, Math.abs(toX - fromX) / 2));
  const points = [fromX, fromY, fromX + reach, fromY, toX - reach, toY, toX, toY].map(round);
  return `M${points[0]} ${points[1]} C${points[2]} ${points[3]}, ${points[4]} ${points[5]}, ${points[6]} ${points[7]}`;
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
    const fromX = from.x + CARD.width;
    const fromY = from.y + CARD.height / 2;
    const toX = to.x;
    const toY = to.y + CARD.height / 2;
    links.push({
      id: link.id,
      d: linkPath(fromX, fromY, toX, toY),
      // The middle of a cubic curve with equal reaches at both ends is the middle of its two ends.
      mid: { x: round((fromX + toX) / 2), y: round((fromY + toY) / 2) },
    });
  }
  return { width: GRID.head + columns.length * GRID.column, height: top, columns, lanes, cards, links };
}
