/**
 * [SPEC-UI-4] Scrolls `body` so that `row` stands a third of the way down its visible height: what came before it stays
 * in view above, what comes after has the room below. « Aujourd'hui » opens on the line of the current hour this way.
 */
export function scrollToRow(row: Pick<Element, 'getBoundingClientRect'>, body: HTMLElement): void {
  const offset = row.getBoundingClientRect().top - body.getBoundingClientRect().top;
  body.scrollTop = Math.max(0, body.scrollTop + offset - body.clientHeight / 3);
}
