/** One child of a row that wraps, as the browser laid it out (pixels from the top-left corner of the row). */
export interface RowItem {
  top: number;
  bottom: number;
  right: number;
  /** What the item stands for, for instance how many gauges it holds. */
  weight: number;
  /** The first item only: its own parts, when it may show some of them and not the others. */
  parts?: readonly RowItem[];
}

/**
 * [SPEC-UI-1] What a one-line row does not show: the weight of the items pushed to a later line, or cut at the right
 * edge of the row. The status bar keeps whole gauges and says how many it left out instead of cutting them.
 *
 * The first item is the exception: it always has its place, and when it is wider than the row it shrinks to it and
 * wraps its parts the way the row wraps its items. It keeps the parts that fit whole on its first line, and each part
 * it wraps counts for its own weight.
 */
export function hiddenWeight(items: readonly RowItem[], width: number): number {
  const first = items[0];
  if (first === undefined) return 0;
  let hidden = 0;
  items.forEach((item, index) => {
    if (index === 0 && item.parts !== undefined) {
      for (const part of item.parts) {
        if (part.top >= first.bottom - 1 || part.right > first.right + 1) hidden += part.weight;
      }
      return;
    }
    if (item.top > first.top + 1 || item.right > width + 1) hidden += item.weight;
  });
  return hidden;
}

function measure(element: HTMLElement): RowItem {
  return {
    top: element.offsetTop,
    bottom: element.offsetTop + element.offsetHeight,
    right: element.offsetLeft + element.offsetWidth,
    weight: Number(element.dataset.weight ?? 1),
  };
}

/**
 * The items of a row element, from the layout the browser computed. Children report their weight in `data-weight`, and
 * so do the parts of the first one that can be shown without the others.
 */
export function rowItems(row: HTMLElement): RowItem[] {
  return Array.from(row.children, (child, index) => {
    const element = child as HTMLElement;
    const item = measure(element);
    if (index !== 0) return item;
    const parts = Array.from(element.querySelectorAll<HTMLElement>('[data-weight]'), measure);
    return parts.length === 0 ? item : { ...item, parts };
  });
}
