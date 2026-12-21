import { useLayoutEffect, useRef, type RefObject } from 'react';

// [SPEC-DP-3] In the scope « Tous » every project is a table of its own, and the columns State, Triage, Due date and Execution
// of a table are as wide as its content: the headers of one project would sit elsewhere than those of the next. The
// project sections share one width per column instead, the widest content found in any of the sections on screen. A
// project alone has one table, and keeps the width of its content.

/** The columns that share a width: the property that carries it, the position of the header and the cells to measure. */
export const SHARED_COLUMNS = [
  { property: '--col-state', head: 3, cells: 'td.task-state' },
  { property: '--col-triage', head: 4, cells: 'td.task-triage' },
  { property: '--col-due', head: 5, cells: 'td.task-due' },
  { property: '--col-execution', head: 6, cells: 'td.task-execution' },
] as const;

/**
 * The width the sections share for a column: the widest cell, up to the 64th of a pixel a browser lays out in (so that
 * the widest section keeps exactly the width of its content, whatever the rounding of the measure); null when there is
 * no cell.
 */
export function sharedWidth(widths: readonly number[]): number | null {
  if (widths.length === 0) return null;
  return Math.ceil(widths.reduce((widest, width) => Math.max(widest, width), 0) * 64) / 64;
}

/** Reads the width a cell takes when its column is as wide as its content: the content and the padding. */
function naturalWidths(): (cell: Element) => number {
  const range = document.createRange();
  return (cell) => {
    range.selectNodeContents(cell);
    const style = getComputedStyle(cell);
    return range.getBoundingClientRect().width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  };
}

/**
 * The shared width of each of `SHARED_COLUMNS` over the tables of the Liste under `root`: the headers and the cells of
 * every table that is shown. `widthOf` reads the width a cell takes; it is replaced in the tests.
 */
export function measureSharedColumns(
  root: ParentNode,
  widthOf: (cell: Element) => number = naturalWidths(),
): (number | null)[] {
  const tables = [...root.querySelectorAll('.task-table')].filter((table) => table.getClientRects().length > 0);
  return SHARED_COLUMNS.map(({ head, cells }) =>
    sharedWidth(
      tables.flatMap((table) => {
        const header = table.querySelectorAll('thead th')[head];
        return [...(header === undefined ? [] : [header]), ...table.querySelectorAll(cells)].map(widthOf);
      }),
    ),
  );
}

/**
 * The ref of the element that holds the tables of the project sections. It carries the shared widths as properties
 * (`--col-state`, ...) that the columns read, and is measured again whenever its content or the window changes.
 */
export function useSharedColumns(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (root === null) return undefined;
    const widthOf = naturalWidths();
    let last: (number | null)[] = [];
    const apply = (): void => {
      const widths = measureSharedColumns(root, widthOf);
      SHARED_COLUMNS.forEach(({ property }, index) => {
        const width = widths[index] ?? null;
        if (width === (last[index] ?? null)) return;
        if (width === null) root.style.removeProperty(property);
        else root.style.setProperty(property, `${width}px`);
      });
      last = widths;
    };
    apply();
    // The rows arrive, change and go as the store and the runs do, which no render of this component tells.
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', apply);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, []);
  return ref;
}
