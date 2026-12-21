import { PickerField } from '../PickerField.tsx';
import { epicIdOfPick, epicPickerItems, epicValueLabel } from './pickers.ts';

/** The epic of a task, chosen in a search field; `value` and `onChange` use '' for « Sans epic ». */
export function EpicChoice({
  epics,
  value,
  maxTitle = 60,
  onChange,
}: {
  epics: readonly { id: string; title: string }[];
  value: string;
  maxTitle?: number;
  onChange: (id: string) => void;
}) {
  if (epics.length === 0) return null;
  return (
    <PickerField
      label="Epic"
      value={epicValueLabel(epics, value, maxTitle)}
      items={epicPickerItems(epics, maxTitle)}
      placeholder="Rechercher un epic…"
      onPick={(item) => onChange(epicIdOfPick(item))}
    />
  );
}
