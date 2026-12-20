/** One child of a row that wraps, as the browser laid it out (pixels from the top-left corner of the row). */
export interface RowItem {
  top: number;
  right: number;
  /** What the item stands for, for instance how many gauges it holds. */
  weight: number;
}

/**
 * [SPEC-UI-1] What a one-line row does not show: the weight of the items pushed to a later line, or cut at the right
 * edge of the row. The status bar keeps whole gauges and says how many it left out instead of cutting them.
 */
export function hiddenWeight(items: readonly RowItem[], width: number): number {
  const first = items[0];
  if (first === undefined) return 0;
  let hidden = 0;
  for (const item of items) {
    if (item.top > first.top + 1 || item.right > width + 1) hidden += item.weight;
  }
  return hidden;
}

/** The items of a row element, from the layout the browser computed. Children report their weight in `data-weight`. */
export function rowItems(row: HTMLElement): RowItem[] {
  return Array.from(row.children, (child) => {
    const element = child as HTMLElement;
    return {
      top: element.offsetTop,
      right: element.offsetLeft + element.offsetWidth,
      weight: Number(element.dataset.weight ?? 1),
    };
  });
}
