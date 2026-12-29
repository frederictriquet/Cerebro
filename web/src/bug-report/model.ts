import {
  BUG_REPORT_TEXT_MAX,
  reportedUrl,
  type BugReportResult,
  type BugReportTarget,
} from '../../../shared/bug-report.ts';
import { plural } from '../format.ts';

/** [SPEC-BR-5] The address of the page as the report gives it: with the machine displayed, without the access token. */
export function pageUrl(location: Pick<Location, 'href' | 'origin'>): string {
  return reportedUrl(location.href) ?? `${location.origin}/`;
}

/** [SPEC-BR-5] The session is on the machine that serves the interface: not `href()`, which adds the machine displayed. */
export function localSessionHash(sessionId: string): string {
  return `#/s/${encodeURIComponent(sessionId)}`;
}

export interface DeliveryNote {
  failed: boolean;
  text: string;
}

/** [SPEC-BR-8] What the dot of the button stands for: reports that wait, or a delivery that failed. */
export function deliveryNote(target: BugReportTarget | null): DeliveryNote | null {
  if (target === null) return null;
  if (target.deliveryError !== null) return { failed: true, text: `Livraison en échec : ${target.deliveryError}` };
  if (target.waiting === 0) return null;
  return {
    failed: false,
    text: `${plural(target.waiting, 'rapport attend', 'rapports attendent')} la fin du tour de la session`,
  };
}

/** [SPEC-BR-4] What became of the report just sent. A report that waited has left once no report waits any more. */
export function sentText(result: BugReportResult, waiting: number): string {
  if (!result.delivered)
    return waiting === 0 ? 'Rapport remis à la session' : 'Session occupée : le rapport partira à la fin du tour';
  switch (result.session) {
    case 'existing':
      return 'Envoyé à la session';
    case 'resumed':
      return 'Session reprise avec le rapport';
    case 'created':
      return 'Nouvelle session ouverte';
  }
}

/** Why the text cannot be sent, when it is not simply empty. */
export function textError(text: string): string | null {
  return text.length <= BUG_REPORT_TEXT_MAX
    ? null
    : `Texte trop long : ${text.length.toLocaleString('fr-FR')} caractères, ${BUG_REPORT_TEXT_MAX.toLocaleString('fr-FR')} au plus`;
}
