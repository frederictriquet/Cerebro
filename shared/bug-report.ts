import { boolean, isRecord, literal, nullable, number, object, parser, string, type Parser } from './parse.ts';

// [SPEC-BR-9] [SPEC-BR-10] A report on a fault of Cerebro: what the widget sends, what the routes answer, and the message
// the agent receives.

export const BUG_REPORT_TEXT_MAX = 20_000;
export const BUG_REPORT_URL_MAX = 4_000;

/** Image named by the token « [Image #n] » of the text; `path` comes from `POST /api/projects/:id/attachments`. */
export interface BugReportImage {
  n: number;
  path: string;
}

export interface BugReport {
  url: string;
  text: string;
  /** Path of the screenshot, uploaded like the other images. */
  screenshot: string | null;
  images: BugReportImage[];
}

/**
 * `GET /api/bug-reports`: where a report would go. `error` says why it cannot, `project` is then null.
 * `waiting`: the reports not delivered yet; `deliveryError`: why, when it is more than a session at work.
 */
export interface BugReportTarget {
  project: { id: string; name: string } | null;
  error: string | null;
  sessionId: string | null;
  waiting: number;
  deliveryError: string | null;
}

/** `POST /api/bug-reports`. `delivered`: false when the report waits. `resumeError`: why the session known so far was replaced by a new one. */
export interface BugReportResult {
  sessionId: string;
  session: 'existing' | 'resumed' | 'created';
  delivered: boolean;
  resumeError: string | null;
}

export const parseBugReportTarget: Parser<BugReportTarget> = parser(
  object<BugReportTarget>({
    project: nullable(object<{ id: string; name: string }>({ id: string, name: string })),
    error: nullable(string),
    sessionId: nullable(string),
    waiting: number,
    deliveryError: nullable(string),
  }),
);

export const parseBugReportResult: Parser<BugReportResult> = parser(
  object<BugReportResult>({
    sessionId: string,
    session: literal('existing', 'resumed', 'created'),
    delivered: boolean,
    resumeError: nullable(string),
  }),
);

/** [SPEC-BR-5] The address of the page without the access token of Cerebro (`/?token=…`); null when it is not http(s). */
export function reportedUrl(value: string): string | null {
  if (value.length > BUG_REPORT_URL_MAX || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.searchParams.has('token')) url.searchParams.delete('token');
  return url.href;
}

/**
 * [SPEC-BR-9] The text as it can be typed into a terminal: a `\r` would send the message before its end, an escape
 * would act as a key.
 */
function typable(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** The body of `POST /api/bug-reports`, or why it is refused. The files themselves are checked by the server. */
export function parseBugReport(body: unknown): { ok: true; report: BugReport } | { ok: false; message: string } {
  const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });
  if (!isRecord(body)) return refuse('Rapport { url, text, screenshot, images } attendu');
  const url = typeof body.url === 'string' ? reportedUrl(body.url) : null;
  if (url === null) return refuse(`url : adresse http ou https de ${BUG_REPORT_URL_MAX} caractères au plus attendue`);
  if (typeof body.text !== 'string' || body.text.length > BUG_REPORT_TEXT_MAX)
    return refuse(`text : texte de 1 à ${BUG_REPORT_TEXT_MAX} caractères attendu`);
  const text = typable(body.text).trim();
  if (text === '') return refuse('Décris le problème : le texte est vide');
  const { screenshot } = body;
  if (screenshot !== null && typeof screenshot !== 'string')
    return refuse('screenshot : chemin de la capture ou null attendu');
  if (!Array.isArray(body.images)) return refuse('images : liste de { n, path } attendue');
  const images: BugReportImage[] = [];
  for (const image of body.images as unknown[]) {
    if (!isRecord(image) || !Number.isSafeInteger(image.n) || (image.n as number) < 1 || typeof image.path !== 'string')
      return refuse('images : chaque image attend { n: entier ≥ 1, path: chemin }');
    if (images.some((known) => known.n === image.n))
      return refuse(`images : [Image #${String(image.n)}] est en double`);
    images.push({ n: image.n as number, path: image.path });
  }
  images.sort((left, right) => left.n - right.n);
  return { ok: true, report: { url, text, screenshot, images } };
}

const two = (value: number): string => String(value).padStart(2, '0');

/** [SPEC-BR-9] What the agent receives, as the prompt of its session or typed into it. */
export function bugReportMessage(report: BugReport, at: Date): string {
  const paths = new Map(report.images.map((image) => [image.n, image.path]));
  const date = `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()} ${two(at.getHours())}:${two(at.getMinutes())}`;
  return [
    `[Signalement de bug sur Cerebro, ${date}]`,
    `URL de la page : ${report.url}`,
    `Capture d’écran : ${report.screenshot ?? 'aucune'}`,
    'Description :',
    report.text.replace(/\[Image #(\d+)\]/g, (token, n: string) => paths.get(Number(n)) ?? token),
    ...(report.images.length === 0 ? [] : ['Images jointes :', ...report.images.map((image) => `- ${image.path}`)]),
    'Reproduis ce défaut, corrige-le dans ce projet, puis vérifie qu’il a disparu.',
  ].join('\n');
}
