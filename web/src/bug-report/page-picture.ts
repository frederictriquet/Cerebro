// [SPEC-BR-3] The page drawn from its own content, as a picture. The browser's screen capture asks for a permission each
// time, and none of them can remember the answer; drawing the page asks nothing. The document is copied with its state,
// put in an SVG image with its style sheets, and that image is painted on a canvas.

const SVG = 'http://www.w3.org/2000/svg';

/** The characters that XML refuses: a terminal can hold some, and one is enough for the whole image to be refused. */
const NOT_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f\u{fffe}\u{ffff}]|\p{Surrogate}/gu;

export function draw(source: CanvasImageSource, width: number, height: number, background?: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('le navigateur ne peut pas dessiner l’image');
  if (background !== undefined) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

type Styled = HTMLElement | SVGElement;

function setStyle(element: Styled, values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values)) element.style.setProperty(name, value, 'important');
}

/**
 * The style sheets of the page, as they were written: read back from the browser, a rule loses a border whose colour is a
 * variable and whose width is set apart. Those of another origin, which are not ours, cannot be read.
 */
async function pageRules(): Promise<string> {
  const own = Array.from(document.styleSheets).filter(
    ({ href, disabled }) => !disabled && (href === null || new URL(href).origin === window.location.origin),
  );
  const texts = await Promise.all(
    own.map(async (sheet) => {
      if (sheet.href !== null) {
        const response = await fetch(sheet.href);
        if (!response.ok) throw new Error(`feuille de style illisible (${response.status})`);
        return response.text();
      }
      const written = sheet.ownerNode?.textContent ?? '';
      return written === '' ? Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n') : written;
    }),
  );
  // The image is painted at the first instant of its animations: what fades in would be missing.
  return [...texts, '*, ::before, ::after { animation: none !important; transition: none !important }'].join('\n');
}

/** What the picture cannot show says so in its place. */
function standIn(original: HTMLElement, copy: HTMLElement, name: string): void {
  const { width, height } = original.getBoundingClientRect();
  const box = copy.ownerDocument.createElement('div');
  box.className = copy.className;
  box.textContent = `${name} : absent de la capture`;
  setStyle(box, { width: `${width}px`, height: `${height}px`, overflow: 'hidden', color: 'var(--muted)' });
  copy.replaceWith(box);
}

/** An image of a picture must be inside it: it is drawn again, no larger than it is shown. */
function copyImage(original: HTMLImageElement, copy: HTMLImageElement, density: number): void {
  const { naturalWidth, naturalHeight } = original;
  const { width, height } = original.getBoundingClientRect();
  if (width === 0 || height === 0) return;
  try {
    if (naturalWidth === 0 || naturalHeight === 0) throw new Error('image non chargée');
    const scale = Math.min(1, density * Math.max(width / naturalWidth, height / naturalHeight));
    copy.src = draw(original, naturalWidth * scale, naturalHeight * scale).toDataURL();
    copy.removeAttribute('srcset');
  } catch {
    // Not loaded, or of another origin: the picture tells it.
    standIn(original, copy, original.alt === '' ? 'Image' : original.alt);
  }
}

/** What the user typed or chose is not in the attributes that a copy keeps. */
function copyField(original: Element, copy: Element): void {
  if (original instanceof HTMLTextAreaElement) copy.textContent = original.value;
  else if (original instanceof HTMLOptionElement) copy.toggleAttribute('selected', original.selected);
  else if (original instanceof HTMLInputElement && original.type !== 'file') {
    copy.setAttribute('value', original.value);
    copy.toggleAttribute('checked', original.checked);
  }
}

const TICK = encodeURIComponent(
  `<svg xmlns="${SVG}" viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="#fff" stroke-width="2"/></svg>`,
);

/** Firefox draws the native boxes of an image as empty fields, ticked or not: they are drawn here. */
function copyBox(original: Element, copy: Styled, style: CSSStyleDeclaration): void {
  if (!(original instanceof HTMLInputElement) || !['checkbox', 'radio'].includes(original.type)) return;
  if (style.appearance === 'none') return;
  const mark =
    original.type === 'radio'
      ? 'radial-gradient(circle, #fff 35%, transparent 40%)'
      : `url("data:image/svg+xml,${TICK}") center / contain no-repeat`;
  setStyle(copy, {
    appearance: 'none',
    'box-sizing': 'border-box',
    padding: '0',
    width: style.width,
    height: style.height,
    border: '1px solid var(--muted)',
    'border-radius': original.type === 'radio' ? '50%' : '3px',
    background: original.checked ? `${mark} var(--accent)` : 'transparent',
  });
}

/** An image has no scrollbar, or one that is at the top: what it takes from the content is left empty. */
function copyScrollbars(original: Element, copy: Styled, style: CSSStyleDeclaration): void {
  if (!(original instanceof HTMLElement) || !/auto|scroll/.test(style.overflow)) return;
  const borders = (from: string, to: string): number => parseFloat(from) + parseFloat(to);
  const right = original.offsetWidth - original.clientWidth - borders(style.borderLeftWidth, style.borderRightWidth);
  const bottom = original.offsetHeight - original.clientHeight - borders(style.borderTopWidth, style.borderBottomWidth);
  setStyle(copy, { 'scrollbar-width': 'none' });
  // Under one pixel, it is the rounding of a border.
  if (right >= 1) setStyle(copy, { 'padding-right': `${parseFloat(style.paddingRight) + right}px` });
  if (bottom >= 1) setStyle(copy, { 'padding-bottom': `${parseFloat(style.paddingBottom) + bottom}px` });
}

/**
 * An image cannot be scrolled. The element is made longer by what is scrolled, moved back as much, and what goes over
 * its edge is cut: its content keeps its own layout.
 */
function copyScroll(original: Element, copy: Styled, style: CSSStyleDeclaration): void {
  const { scrollTop: y, scrollLeft: x } = original;
  if (original === document.documentElement || (x === 0 && y === 0)) return;
  const plus = (value: string, more: number): string => `${parseFloat(value) + more}px`;
  if (style.position === 'absolute' || style.position === 'fixed')
    setStyle(copy, { top: style.top, left: style.left, bottom: 'auto', right: 'auto' });
  setStyle(copy, {
    flex: 'none',
    width: plus(style.width, x),
    height: plus(style.height, y),
    'max-width': 'none',
    'max-height': 'none',
    'margin-top': plus(style.marginTop, -y),
    'margin-left': plus(style.marginLeft, -x),
    'clip-path': `inset(${y}px 0 0 ${x}px)`,
  });
}

/** Where the scroll holds the sticky elements, as a shift from the place they would have without it. */
function stickyShifts(elements: Styled[]): { x: number; y: number }[] {
  const held = elements.map((element) => element.getBoundingClientRect());
  const attributes = elements.map((element) => element.getAttribute('style'));
  // Put back before the browser paints: nothing of it is seen.
  try {
    for (const element of elements) setStyle(element, { position: 'relative', inset: 'auto' });
    return elements.map((element, index) => {
      const free = element.getBoundingClientRect();
      return { x: held[index].left - free.left, y: held[index].top - free.top };
    });
  } finally {
    elements.forEach((element, index) => {
      const attribute = attributes[index];
      if (attribute === null) element.removeAttribute('style');
      else element.setAttribute('style', attribute);
    });
  }
}

/** The copy of the document as it is shown now. `hidden`: selector of what the picture leaves out. */
function copyPage(hidden: string, density: number): HTMLElement {
  const page = document.implementation.createHTMLDocument('').importNode(document.documentElement, true);
  const copies = Array.from(page.querySelectorAll<Styled>('*'));
  const sticky: { original: Styled; copy: Styled }[] = [];
  document.documentElement.querySelectorAll<Styled>('*').forEach((original, index) => {
    const copy = copies[index];
    const style = getComputedStyle(original);
    if (style.display === 'none') return;
    copyField(original, copy);
    copyBox(original, copy, style);
    copyScrollbars(original, copy, style);
    copyScroll(original, copy, style);
    if (style.position === 'sticky') sticky.push({ original, copy });
    if (original instanceof HTMLImageElement) copyImage(original, copy as HTMLImageElement, density);
    if (original instanceof HTMLIFrameElement)
      standIn(original, copy as HTMLElement, original.title === '' ? 'Cadre' : original.title);
  });
  stickyShifts(sticky.map(({ original }) => original)).forEach(({ x, y }, index) =>
    setStyle(sticky[index].copy, { position: 'relative', inset: `${y}px auto auto ${x}px` }),
  );
  for (const element of page.querySelectorAll('script, style')) element.textContent = '';
  for (const element of page.querySelectorAll(hidden)) element.toggleAttribute('hidden', true);
  return page;
}

/** The page as it is at the call, as large as the screen shows it, without what matches `hidden`. */
export async function pagePicture(hidden: string): Promise<HTMLCanvasElement> {
  const { innerWidth: width, innerHeight: height, devicePixelRatio: density, scrollX, scrollY } = window;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  // The root of the image, which the `rem` units refer to.
  svg.style.fontSize = getComputedStyle(document.documentElement).fontSize;
  const content = document.createElementNS(SVG, 'foreignObject');
  content.setAttribute('x', String(-scrollX));
  content.setAttribute('y', String(-scrollY));
  content.setAttribute('width', String(width));
  content.setAttribute('height', String(height));
  content.style.overflow = 'visible';
  // Before the first wait: the page must not change under the copy.
  const page = copyPage(hidden, density);
  const background = getComputedStyle(document.body).backgroundColor;
  const rules = page.ownerDocument.createElement('style');
  rules.textContent = await pageRules();
  page.querySelector('head')?.replaceChildren(rules);
  content.append(page);
  svg.append(content);
  const markup = new XMLSerializer().serializeToString(svg).replace(NOT_XML, '\u{fffd}');
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('le navigateur n’a pas pu dessiner la page'));
    // Not a `blob:` address: Chrome would then refuse to give the pixels of the canvas back.
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });
  return draw(image, width * density, height * density, background);
}
