import type { TodayAgenda } from '../agenda/useTodayAgenda.ts';
import { useTodayAgenda } from '../agenda/useTodayAgenda.ts';
import { pluralize } from '../format.ts';
import { href, scopeHash } from '../route.ts';

/**
 * [SPEC-UI-1] [SPEC-AG-6] « Planificateur : N exécutions restantes aujourd'hui » in the status bar, next to the
 * extensions: the runs of the Agenda that still have to start today, all projects together. It leads to the Agenda.
 */
export function PlannerItem() {
  return <PlannerView reading={useTodayAgenda(null)} />;
}

/**
 * Nothing before the first reading and on a machine without a planner (an earlier version has no agenda route); a failed
 * reading is written in the bar, in the place of a number that may be out of date, and the Agenda says why.
 */
export function PlannerView({
  reading,
}: {
  reading: Pick<TodayAgenda, 'remaining' | 'planningUnavailable' | 'failure'>;
}) {
  const { remaining, planningUnavailable, failure } = reading;
  if (planningUnavailable) return null;
  const agenda = href(scopeHash(null, 'agenda'));
  if (failure !== null) {
    return (
      <a
        className="status-item status-button planner failing"
        href={agenda}
        title={`Lecture de l’agenda impossible : ${failure}. Ouvrir l’Agenda.`}
      >
        Planificateur : <b>lecture impossible</b>
      </a>
    );
  }
  if (remaining === null) return null;
  return (
    <a
      className="status-item status-button planner"
      href={agenda}
      title="Exécutions de l’Agenda qui n’ont pas encore démarré aujourd’hui, tous projets : ouvrir l’Agenda"
    >
      Planificateur :{' '}
      <b>
        {remaining} {pluralize(remaining, 'exécution restante', 'exécutions restantes')}
      </b>{' '}
      aujourd’hui
    </a>
  );
}
