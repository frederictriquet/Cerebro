import { ChoiceGroup } from '../ChoiceGroup.tsx';
import type { TasksView } from './tasks-view.ts';

// [SPEC-UI-6] The choice between the views of the Tâches space, in the head of the space and over the projects of « Tous ».
export function TasksViewToggle({ view, onChange }: { view: TasksView; onChange: (view: TasksView) => void }) {
  return (
    <ChoiceGroup<TasksView>
      label="Vue"
      compact
      value={view}
      options={[
        { value: 'pipeline', label: 'Pipeline', title: 'Les tâches dans les colonnes où elles attendent' },
        { value: 'list', label: 'Liste', title: 'Les tâches en liste (G puis T)' },
        { value: 'map', label: 'Carte', title: 'Les dépendances en carte (G puis C)' },
      ]}
      onChange={onChange}
    />
  );
}
