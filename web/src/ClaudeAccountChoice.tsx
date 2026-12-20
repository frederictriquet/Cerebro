import { ChoiceGroup } from './ChoiceGroup.tsx';
import { claudeAccountChoices } from './claude-account-choices.ts';
import { useMachineSettings } from './frame/MachineSettings.tsx';
import { useNow } from './polling.tsx';
import type { ClaudeAccountInfo } from '../../shared/types.ts';

/**
 * [SPEC-UI-10] « Compte Claude » of the new-session window: « Auto » and each account with its load, read from the
 * quotas the status bar polls (one read for the whole frame).
 */
export function ClaudeAccountChoice({
  accounts,
  value,
  disabled,
  onChange,
}: {
  accounts: readonly ClaudeAccountInfo[];
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const { usage } = useMachineSettings();
  const now = useNow();
  return (
    <div className="tuning">
      <span className="field-label">Compte Claude</span>
      <ChoiceGroup
        compact
        label="Compte Claude"
        value={value}
        disabled={disabled}
        options={claudeAccountChoices(accounts, usage.usage, now)}
        onChange={onChange}
      />
    </div>
  );
}
