import { useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { filterPickerItems, type PickerItem } from './picker.ts';

// [SPEC-UI-15] Choice among many items without a drop-down list: a search field and the matches listed below it.

export function SearchPicker<T extends PickerItem>({
  items,
  label,
  placeholder = 'Rechercher…',
  emptyText = 'Aucun résultat.',
  autoFocus = false,
  onPick,
}: {
  items: readonly T[];
  /** Accessible name of the field. */
  label: string;
  placeholder?: string;
  emptyText?: string;
  autoFocus?: boolean;
  onPick: (item: T) => void;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const matches = useMemo(() => filterPickerItems(items, query), [items, query]);
  const current = Math.min(cursor, Math.max(0, matches.length - 1));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (matches.length === 0) return;
      setCursor((current + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = matches[current];
      if (item !== undefined) onPick(item);
    }
  };

  return (
    <div className="search-picker">
      <input
        type="search"
        className="search-picker-input"
        role="combobox"
        aria-label={label}
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={matches[current] === undefined ? undefined : `${listId}-${matches[current].id}`}
        placeholder={placeholder}
        value={query}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setQuery(event.target.value);
          setCursor(0);
        }}
        onKeyDown={onKeyDown}
      />
      {matches.length === 0 ? (
        <p className="empty-hint">{emptyText}</p>
      ) : (
        <ul id={listId} className="search-picker-list" role="listbox" aria-label={label}>
          {matches.map((item, index) => (
            <li
              key={item.id}
              id={`${listId}-${item.id}`}
              role="option"
              aria-selected={index === current}
              className={`search-picker-item${index === current ? ' current' : ''}`}
              style={item.color ? ({ '--project-color': item.color } as CSSProperties) : undefined}
              onMouseEnter={() => setCursor(index)}
              onClick={() => onPick(item)}
            >
              {item.color === undefined ? null : (
                <span className={`search-picker-dot${item.color ? '' : ' none'}`} aria-hidden="true" />
              )}
              <span className="search-picker-label">{item.label}</span>
              {item.detail === undefined ? null : <span className="search-picker-detail">{item.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
