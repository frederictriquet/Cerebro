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
        options={claudeAccountChoices(accounts, usage.usage, now).map((choice) => ({
          value: choice.value,
          title: choice.title,
          // The load in the alert color once the account is full: it shows before the click. One element holds the
          // name and the load: the button lays out its children as flex items, which drop the space before the load.
          label:
            choice.load === null ? (
              choice.name
            ) : (
              <span>
                {choice.name} ·{' '}
                <span className={`account-load${choice.saturated ? ' saturated' : ''}`}>{choice.load} %</span>
              </span>
            ),
        }))}
        onChange={onChange}
      />
    </div>
  );
}
