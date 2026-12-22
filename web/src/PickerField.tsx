import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { errorMessage } from './format.ts';
import './picker-field.css';
import type { PickerItem } from './picker.ts';
import { SearchPicker } from './SearchPicker.tsx';

// [SPEC-UI-15] The two ways a drop-down list becomes a search field on the desktop. The matches are listed in the
// layout, right under the control, never in a floating menu.

// Escape closes the field and nothing around it: stopPropagation keeps it from the handlers of the page, and
// preventDefault from the native request to close a modal window (`<dialog>`) that holds the field.
const closeOnEscape =
  (open: boolean, close: () => void) =>
  (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    event.preventDefault();
    close();
  };

/**
 * A choice that applies at once: a button says what is chosen (« Epic : Sans epic »), a click opens the search
 * field and its matches below it, picking one closes them. Without `value`, the button only carries the label, for a
 * field that adds something (« Ajouter une dépendance… ») instead of showing a state.
 */
export function PickerField<T extends PickerItem>({
  label,
  value,
  items,
  onPick,
  placeholder,
  emptyText,
  disabled = false,
  title,
}: {
  /** Caption and accessible name of the field. */
  label: string;
  /** What is chosen now, as written on the button. */
  value?: string;
  items: readonly T[];
  onPick: (item: T) => void;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="picker-field" onKeyDown={closeOnEscape(open, () => setOpen(false))}>
      <button
        type="button"
        className="btn picker-field-button"
        aria-expanded={open}
        disabled={disabled}
        title={title}
        onClick={() => setOpen((current) => !current)}
      >
        {value === undefined ? (
          label
        ) : (
          <>
            <span className="meta">{label} :</span> <span className="picker-field-value">{value}</span>
          </>
        )}
      </button>
      {open ? (
        <SearchPicker
          items={items}
          label={label}
          placeholder={placeholder}
          emptyText={emptyText}
          autoFocus
          onPick={(item) => {
            setOpen(false);
            onPick(item);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A choice followed by an action that writes somewhere else (give a task to a session, hand an item to another
 * project): the opener shows the search field, picking an item shows it beside the confirming button, so that a click
 * on a list row never acts alone.
 */
export function PickAndConfirm<T extends PickerItem>({
  opener,
  openerIcon,
  label,
  items,
  confirmLabel,
  failure,
  placeholder,
  emptyText,
  onConfirm,
  onError,
}: {
  /** Button that opens the search field: « Rattacher à une session… ». */
  opener: string;
  /** An icon that stands for the words of the button: they stay in its tooltip and its accessible name. */
  openerIcon?: ReactNode;
  /** Accessible name of the search field. */
  label: string;
  items: readonly T[];
  /** Button that performs the action once an item is picked: « Rattacher ». */
  confirmLabel: string;
  /** Message shown when the action fails without a message of its own. */
  failure: string;
  placeholder?: string;
  emptyText?: string;
  onConfirm: (item: T) => Promise<void>;
  /** Receives the message of a failure, null before each attempt; the caller shows it. */
  onError: (message: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  if (items.length === 0) return null;
  const close = (): void => {
    setOpen(false);
    setChosen(null);
  };
  const confirm = async (): Promise<void> => {
    if (busy || chosen === null) return;
    setBusy(true);
    onError(null);
    try {
      await onConfirm(chosen);
      close();
    } catch (cause) {
      onError(errorMessage(cause, failure));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button
        type="button"
        className={openerIcon === undefined ? 'btn' : 'btn icon-gesture'}
        aria-label={openerIcon === undefined ? undefined : opener}
        title={openerIcon === undefined ? undefined : opener}
        onClick={() => setOpen(true)}
      >
        {openerIcon ?? opener}
      </button>
    );
  return (
    <div className="picker-confirm" onKeyDown={closeOnEscape(true, close)}>
      {chosen === null ? (
        <SearchPicker
          items={items}
          label={label}
          placeholder={placeholder}
          emptyText={emptyText}
          autoFocus
          onPick={setChosen}
        />
      ) : (
        <div className="picker-chosen">
          <span className="picker-chosen-label">{chosen.label}</span>
          {chosen.detail === undefined ? null : <span className="meta">{chosen.detail}</span>}
        </div>
      )}
      <div className="row-actions">
        {chosen === null ? null : (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void confirm()}>
            {confirmLabel}
          </button>
        )}
        {chosen === null ? null : (
          <button type="button" className="btn" disabled={busy} onClick={() => setChosen(null)}>
            Changer
          </button>
        )}
        <button type="button" className="btn" onClick={close}>
          Annuler
        </button>
      </div>
    </div>
  );
}
