import type { ReactNode } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup, type Choice } from '../ChoiceGroup.tsx';
import { Help } from '../Help.tsx';
import { LlmSelector, type LlmSelection } from '../LlmSelector.tsx';
import { useStore, type ProjectPatch } from '../store.tsx';
import { useDraft, useProjectSave } from './use-autosave.ts';

// [SPEC-UI-9] The controls of the cards that save by themselves. Each one owns its save: what it shows comes from the
// project of the store (the server's copy, replaced only by the answer of a save), a refused save is told right under
// the control, and the control is off while its save runs.

/** Why a save was refused, under the control that asked for it. */
export function SaveError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p className="form-error setting-error" role="alert">
      {message}
    </p>
  );
}

/**
 * One setting of a card, on one line as in the mockup ([SPEC-UI-6]): its label in a narrow column, its control or
 * controls at the right (switches that go together share the line, a number comes with its unit), what it does in
 * and why a save was refused. What it does ([SPEC-UI-1]: `hint`) opens from its label, hovered or focused, and is not
 * written under the line. The control goes under the label only when it does not fit in the width that is left: the
 * style decides, from the width of the control.
 */
export function Setting({
  label,
  hint,
  error,
  unit,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error: string | null;
  unit?: string;
  children: ReactNode;
}) {
  return (
    <div className="setting">
      <span className="field-label">{hint ? <Help text={hint}>{label}</Help> : label}</span>
      <div className="setting-control">
        {children}
        {unit === undefined ? null : <span className="unit">{unit}</span>}
      </div>
      <SaveError message={error} />
    </div>
  );
}

/** A number typed in a field, saved when the field is left; `parse` says null for what it refuses. */
export function NumberSetting({
  label,
  field,
  hint,
  unit,
  stored,
  parse,
  message,
  save,
}: {
  label: string;
  field: string;
  hint: string;
  /** What the number counts, said right after the field: « s », « j », « min ». */
  unit?: string;
  stored: string;
  parse: (text: string) => number | null;
  message: string;
  save: (value: number) => Promise<unknown>;
}) {
  const { run, busy, error, setError } = useAsyncAction(save, { fallback: 'Enregistrement impossible' });
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <Setting label={label} hint={hint} unit={unit} error={error}>
      <input
        className="threshold-field"
        aria-label={label}
        data-field={field}
        inputMode="decimal"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            const value = parse(text);
            if (value === null) {
              setError(message);
              return false;
            }
            return run(value);
          })
        }
      />
    </Setting>
  );
}

/** A choice saved at the click. */
export function ProjectChoice<T extends string>({
  projectId,
  label,
  hint,
  value,
  options,
  toPatch,
}: {
  projectId: string;
  label: string;
  hint?: ReactNode;
  value: T;
  options: Choice<T>[];
  toPatch: (value: T) => ProjectPatch;
}) {
  const { run, busy, error } = useProjectSave(projectId);
  return (
    <Setting label={label} hint={hint} error={error}>
      <ChoiceGroup
        compact
        label={label}
        value={value}
        options={options}
        disabled={busy}
        onChange={(next) => {
          if (next !== value) void run(toPatch(next));
        }}
      />
    </Setting>
  );
}

/** A switch saved at the click, alone behind its `field` label or with the switches of the `Setting` around it. */
export function ProjectToggle({
  projectId,
  label,
  title,
  checked,
  toPatch,
  field,
  hint,
}: {
  projectId: string;
  label: string;
  title?: string;
  checked: boolean;
  toPatch: (checked: boolean) => ProjectPatch;
  field?: string;
  hint?: ReactNode;
}) {
  const { run, busy, error } = useProjectSave(projectId);
  const box = (
    <>
      <label className="slack-toggle" title={title}>
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(event) => void run(toPatch(event.target.checked))}
        />
        {label}
      </label>
      <SaveError message={error} />
    </>
  );
  if (field === undefined) return box;
  return (
    <Setting label={field} hint={hint} error={null}>
      {box}
    </Setting>
  );
}

/** Agent, model and effort, saved at each click; `children` join the same row (a mode, for instance). */
export function ProjectLlm({
  projectId,
  label,
  hint,
  value,
  toPatch,
  children,
}: {
  projectId: string;
  label?: string;
  hint?: ReactNode;
  value: LlmSelection;
  toPatch: (selection: LlmSelection) => ProjectPatch;
  children?: ReactNode;
}) {
  const { agents } = useStore();
  const { run, busy, error } = useProjectSave(projectId);
  const { agent, model, effort } = value;
  return (
    <div className="setting-group">
      {label ? <h4 className="settings-sub">{hint ? <Help text={hint}>{label}</Help> : label}</h4> : null}
      <LlmSelector
        agents={agents}
        value={{ agent, model, effort }}
        disabled={busy}
        onChange={(selection) => void run(toPatch(selection))}
      >
        {children}
      </LlmSelector>
      <SaveError message={error} />
    </div>
  );
}

/** A free text, saved when the field is left; the field shows the server's value again once the save is over. */
export function ProjectText({
  projectId,
  label,
  hint,
  stored,
  rows,
  placeholder,
  toPatch,
}: {
  projectId: string;
  label: string;
  hint?: ReactNode;
  stored: string;
  rows: number;
  placeholder?: string;
  toPatch: (text: string) => ProjectPatch;
}) {
  const { run, busy, error } = useProjectSave(projectId);
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <Setting label={label} hint={hint} error={error}>
      <textarea
        aria-label={label}
        rows={rows}
        value={draft}
        disabled={busy}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => leave((text) => run(toPatch(text)))}
      />
    </Setting>
  );
}
