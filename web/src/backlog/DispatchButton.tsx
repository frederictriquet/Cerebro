import { dispatchGlobalItem } from '../api.ts';
import { useGlobalBacklog } from './global-context.ts';

// [SPEC-UI-6] « Dispatcher » (a task) or « Dispatcher l'epic »: moves the item into the backlog of the target project.
// Disabled, with the reason, while no project is chosen.
export function DispatchButton({
  kind,
  id,
  label,
  hint,
}: {
  kind: 'tasks' | 'epics';
  id: string;
  label: string;
  hint?: string;
}) {
  const { target, act } = useGlobalBacklog();
  return (
    <button
      type="button"
      className="btn primary"
      disabled={target === ''}
      title={target === '' ? 'Choisissez un projet cible' : hint}
      onClick={() => act(() => dispatchGlobalItem(kind, id, target), 'Dispatch impossible')}
    >
      {label}
    </button>
  );
}
