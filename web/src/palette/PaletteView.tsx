import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { PALETTE_HINT, SUBMIT_HINT } from '../keys.ts';
import {
  FILTERS,
  highlight,
  type PaletteEntry,
  type PaletteFilter,
  type PaletteGroup,
  type PaletteSection,
} from './palette-model.ts';

// [SPEC-UI-11] The window of the palette as the mockup draws it: the field, the filters, the results by section, the keys.

const ICONS: Record<PaletteGroup, ReactNode> = {
  sessions: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="m7.5 10 3 2.5-3 2.5M12.5 15h4" />
    </>
  ),
  tasks: <path d="M4 7.2l1.6 1.6 3-3.2M4 13.2l1.6 1.6 3-3.2M4 19.2l1.6 1.6 3-3.2M12 7h8M12 13h8M12 19h8" />,
  topics: <path d="M9.5 4 8 20M16 4l-1.5 16M4.5 9h16M3.5 15h16" />,
  agenda: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  actions: <path d="M13 3 5.5 13.2H11L10 21l8-10.4h-5.6Z" />,
};

function Icon({ group }: { group: PaletteGroup }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[group]}
    </svg>
  );
}

export interface PaletteFeedback {
  tone: 'ok' | 'error';
  text: string;
}

export interface PaletteViewProps {
  /** Prefix of the ids of the rows: the field points at the highlighted one with it. */
  listId: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  query: string;
  filter: PaletteFilter;
  /** Matches of every group, shown on « Tout ». */
  allTotal: number;
  sections: readonly PaletteSection[];
  /** Words of the query, folded, to mark in the titles. */
  tokens: readonly string[];
  /** Index of the highlighted row among all rows, in the order of the sections. */
  active: number;
  busy: boolean;
  feedback: PaletteFeedback | null;
  /** What keeps a group from showing, one line each, told under the results. */
  notes: readonly string[];
  onQuery: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onFilter: (filter: PaletteFilter) => void;
  onHover: (index: number) => void;
  onPick: (entry: PaletteEntry) => void;
}

function Tail({ entry }: { entry: PaletteEntry }) {
  if (entry.submitKey) return <kbd className="palette-key">{SUBMIT_HINT}</kbd>;
  if (entry.tailStyle === 'pill') return <span className={`palette-tail pill ${entry.tone}`.trim()}>{entry.tail}</span>;
  return <span className="palette-tail">{entry.tail}</span>;
}

export function PaletteView({
  listId,
  inputRef,
  query,
  filter,
  allTotal,
  sections,
  tokens,
  active,
  busy,
  feedback,
  notes,
  onQuery,
  onKeyDown,
  onFilter,
  onHover,
  onPick,
}: PaletteViewProps) {
  const rows = sections.reduce((count, section) => count + section.entries.length, 0);
  let index = 0;
  return (
    <>
      {/* The title of the window is read by the screen readers (hidden title of the dialog): this one only draws it. */}
      <div className="palette-head" aria-hidden="true">
        <span className="palette-head-title">Palette</span>
        <kbd className="palette-key">{PALETTE_HINT}</kbd>
        <span className="palette-head-note">ouverte depuis n’importe quel écran</span>
      </div>
      <div className="palette-search">
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" />
        </svg>
        <input
          ref={inputRef}
          className="palette-input"
          type="text"
          role="combobox"
          aria-label="Rechercher, lancer, aller à"
          aria-expanded={rows > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={rows > 0 ? `${listId}-${active}` : undefined}
          placeholder="Rechercher, lancer, aller à…"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <span className="palette-scope">dans tous les projets</span>
      </div>
      {/* The mouse must not take the focus from the field: the arrows and Entrée act there. */}
      <div className="palette-filters" onMouseDown={(event) => event.preventDefault()}>
        <ChoiceGroup
          compact
          label="Filtrer les résultats"
          value={filter}
          options={FILTERS.map((item) => ({
            value: item.id,
            label:
              item.id === 'all' ? (
                <>
                  {item.label} <span className="palette-count">{allTotal}</span>
                </>
              ) : (
                item.label
              ),
          }))}
          onChange={onFilter}
        />
      </div>
      <div
        id={listId}
        className="palette-results"
        role="listbox"
        aria-label="Résultats"
        onMouseDown={(event) => event.preventDefault()}
      >
        {sections.map((section) => (
          <div key={section.group} role="group" aria-labelledby={`${listId}-${section.group}`}>
            <div className="palette-section" id={`${listId}-${section.group}`}>
              {section.label}
              <span className="palette-count">
                {section.total > section.entries.length
                  ? `${section.entries.length} sur ${section.total}`
                  : section.total}
              </span>
            </div>
            {section.entries.map((entry) => {
              const position = index;
              index += 1;
              return (
                <div
                  key={entry.id}
                  id={`${listId}-${position}`}
                  role="option"
                  aria-selected={position === active}
                  aria-disabled={busy ? true : undefined}
                  className={`palette-row${position === active ? ' on' : ''}${entry.group === 'actions' ? ' action' : ''}`}
                  title={entry.help === '' ? undefined : `${entry.title}\n${entry.help}`}
                  onMouseMove={() => {
                    if (position !== active) onHover(position);
                  }}
                  onClick={() => onPick(entry)}
                >
                  <span className="palette-icon">
                    <Icon group={entry.group} />
                  </span>
                  <span className="palette-text">
                    <span className="palette-title">
                      {entry.group === 'actions'
                        ? entry.title
                        : highlight(entry.title, tokens).map((segment, i) =>
                            segment.match ? <mark key={i}>{segment.text}</mark> : segment.text,
                          )}
                    </span>
                    <span className="palette-meta">{entry.meta}</span>
                  </span>
                  <Tail entry={entry} />
                </div>
              );
            })}
          </div>
        ))}
        {rows === 0 ? (
          <p className="palette-empty">
            {query.trim() === ''
              ? 'Aucune session, tâche ou réunion à proposer. Tapez pour chercher.'
              : `Aucun résultat pour « ${query.trim()} » dans ${FILTERS.find((item) => item.id === filter)?.label ?? 'Tout'}.`}
          </p>
        ) : null}
      </div>
      {busy ? (
        <p className="palette-feedback" role="status">
          Ajout au backlog en cours…
        </p>
      ) : feedback !== null ? (
        <p className={`palette-feedback ${feedback.tone}`} role={feedback.tone === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </p>
      ) : null}
      {notes.map((note) => (
        <p key={note} className="palette-note" role="status">
          {note}
        </p>
      ))}
      <div className="palette-foot">
        <span>
          <kbd className="palette-key">↑</kbd>
          <kbd className="palette-key">↓</kbd> choisir
        </span>
        <span>
          <kbd className="palette-key">Entrée</kbd> ouvrir
        </span>
        <span>
          <kbd className="palette-key">Tab</kbd> filtrer
        </span>
        <span>
          <kbd className="palette-key">Échap</kbd> fermer
        </span>
      </div>
    </>
  );
}
