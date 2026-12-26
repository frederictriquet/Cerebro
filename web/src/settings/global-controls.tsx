import type { ReactNode } from 'react';
import { ChoiceGroup, type Choice } from '../ChoiceGroup.tsx';
import { Help } from '../Help.tsx';
import { LlmSelector, type LlmSelection } from '../LlmSelector.tsx';
import { useStore, type ProjectPatch } from '../store.tsx';
import { SaveError } from './controls.tsx';
import { isSharedValue, MIXED, type CommonLlm, type CommonValue, type ToggleState } from './global-model.ts';
import {
  formatGlobalSaveError,
  useGlobalDraft,
  useGlobalSave,
  type GlobalProjectPatch,
  type GlobalSaveFailure,
} from './use-autosave.ts';
import type { Project } from '../../../shared/types.ts';

export { formatGlobalSaveError, useGlobalDraft, useGlobalSave, type GlobalProjectPatch, type GlobalSaveFailure };

// [SPEC-UI-9] Global counterparts of `controls.tsx` for scope « Tous »: each control shows the value shared across all
// projects of the machine (paused included), leaves everything unselected with « valeurs différentes selon les projets »
// when projects disagree, and writes immediately to every project on click or blur through `useGlobalSave`.

export const MIXED_VALUES_NOTE = 'valeurs différentes selon les projets';

/** Mention shown under a global control when at least two projects disagree on its value. */
export function MixedNote({ mixed }: { mixed: boolean }) {
  if (!mixed) return null;
  return <p className="state-note setting-mixed">{MIXED_VALUES_NOTE}</p>;
}

/** One line of a global card: label on the first line (with its tooltip help), control at its right, mixed note and error below. */
export function GlobalSetting({
  label,
  hint,
  mixed = false,
  error,
  unit,
  children,
}: {
  label: string;
  hint?: ReactNode;
  mixed?: boolean;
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
      <MixedNote mixed={mixed} />
      <SaveError message={error} />
    </div>
  );
}

/** A number typed in a global field, saved to every project when the field is left; untouched mixed fields send nothing. */
export function GlobalNumberSetting({
  label,
  ariaLabel,
  field,
  hint,
  unit,
  inputMode = 'decimal',
  stored,
  parse,
  message,
  toPatch,
}: {
  label: string;
  ariaLabel?: string;
  field?: string;
  hint?: ReactNode;
  unit?: string;
  inputMode?: 'decimal' | 'numeric';
  stored: CommonValue<string>;
  parse: (text: string) => number | null;
  message: string;
  toPatch: (value: number, project: Project) => ProjectPatch;
}) {
  const { run, busy, error, setError } = useGlobalSave();
  const { draft, setDraft, leave } = useGlobalDraft(stored);
  return (
    <GlobalSetting label={label} hint={hint} unit={unit} mixed={stored === MIXED} error={error}>
      <input
        className="threshold-field"
        aria-label={ariaLabel ?? label}
        data-field={field}
        inputMode={inputMode}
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
            return run((project) => toPatch(value, project));
          })
        }
      />
    </GlobalSetting>
  );
}

/** A button-group choice saved immediately to every project at the click; unselected when projects disagree. */
export function GlobalChoice<T extends string>({
  label,
  hint,
  value,
  options,
  toPatch,
}: {
  label: string;
  hint?: ReactNode;
  value: CommonValue<T>;
  options: Choice<T>[];
  toPatch: (value: T, project: Project) => ProjectPatch;
}) {
  const { run, busy, error } = useGlobalSave();
  const shared = isSharedValue(value);
  return (
    <GlobalSetting label={label} hint={hint} mixed={value === MIXED} error={error}>
      <ChoiceGroup
        compact
        label={label}
        value={shared ? value : null}
        options={options}
        disabled={busy}
        onChange={(next) => {
          if (!shared || next !== value) void run((project) => toPatch(next, project));
        }}
      />
    </GlobalSetting>
  );
}

/** A switch saved immediately to every project at the click; unchecked with the mixed mention when projects disagree. */
export function GlobalToggle({
  label,
  title,
  checked,
  toPatch,
  field,
  hint,
}: {
  label: string;
  title?: string;
  checked: ToggleState;
  toPatch: (checked: boolean, project: Project) => ProjectPatch;
  field?: string;
  hint?: ReactNode;
}) {
  const { run, busy, error } = useGlobalSave();
  const mixed = checked === MIXED;
  const toggle = (
    <label className="slack-toggle" title={title}>
      <input
        type="checkbox"
        checked={checked === true}
        disabled={busy}
        onChange={(event) => {
          // Read now: the patches are computed later, once React has put the box back to its stored state.
          const next = event.target.checked;
          void run((project) => toPatch(next, project));
        }}
      />
      {label}
    </label>
  );
  if (field !== undefined) {
    return (
      <GlobalSetting label={field} hint={hint} mixed={mixed} error={error}>
        {toggle}
      </GlobalSetting>
    );
  }
  return (
    <>
      {toggle}
      <MixedNote mixed={mixed} />
      <SaveError message={error} />
    </>
  );
}

/** Agent, model and effort across all projects, saved immediately at each click; independent mixed fields stay unchecked. */
export function GlobalLlm({
  label,
  hint,
  value,
  toPatch,
  children,
}: {
  label?: string;
  hint?: ReactNode;
  value: CommonLlm;
  toPatch: (selection: Partial<LlmSelection>, project: Project) => ProjectPatch;
  children?: ReactNode;
}) {
  const { agents } = useStore();
  const { run, busy, error } = useGlobalSave();
  const { agent, model, effort } = value;
  const selection: Partial<LlmSelection> = {
    ...(isSharedValue(agent) ? { agent } : {}),
    ...(isSharedValue(model) ? { model } : {}),
    ...(isSharedValue(effort) ? { effort } : {}),
  };
  const mixed = agent === MIXED || model === MIXED || effort === MIXED;
  return (
    <div className="setting-group">
      {label ? <h4 className="settings-sub">{hint ? <Help text={hint}>{label}</Help> : label}</h4> : null}
      <LlmSelector
        agents={agents}
        value={selection}
        disabled={busy}
        onChange={(next) => void run((project) => toPatch(next, project))}
      >
        {children}
      </LlmSelector>
      <MixedNote mixed={mixed} />
      <SaveError message={error} />
    </div>
  );
}

/** Free text across all projects, saved when the field is left; an untouched mixed field stays empty and sends nothing. */
export function GlobalText({
  label,
  hint,
  stored,
  rows,
  placeholder,
  toPatch,
}: {
  label: string;
  hint?: ReactNode;
  stored: CommonValue<string>;
  rows: number;
  placeholder?: string;
  toPatch: (text: string, project: Project) => ProjectPatch;
}) {
  const { run, busy, error } = useGlobalSave();
  const { draft, setDraft, leave } = useGlobalDraft(stored);
  return (
    <GlobalSetting label={label} hint={hint} mixed={stored === MIXED} error={error}>
      <textarea
        aria-label={label}
        rows={rows}
        value={draft}
        disabled={busy}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => leave((text) => run((project) => toPatch(text, project)))}
      />
    </GlobalSetting>
  );
}
