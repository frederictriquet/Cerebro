import { ChoiceGroup } from './ChoiceGroup.tsx';
import { MODE_CHIP, MODE_DESCRIPTION } from './format.ts';
import { ModeText } from './ModeIcon.tsx';
import { MODE_CHOICES, normalizeMode, type Mode, type ModeChoice } from '../../shared/types.ts';

/** The modes a session can start in, as one choice. A stored « default » shows as the default mode, « auto ». */
export function ModeChoiceGroup({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value?: Mode | null;
  disabled?: boolean;
  onChange: (mode: ModeChoice) => void;
}) {
  return (
    <ChoiceGroup
      compact
      label={label}
      value={value === null || value === undefined ? null : normalizeMode(value)}
      disabled={disabled}
      options={MODE_CHOICES.map((mode) => ({
        value: mode,
        label: <ModeText mode={mode} text={MODE_CHIP[mode]} />,
        title: MODE_DESCRIPTION[mode],
        danger: mode === 'bypass',
      }))}
      onChange={onChange}
    />
  );
}
