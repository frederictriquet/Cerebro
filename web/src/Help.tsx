import { useId, type ReactNode } from 'react';

/**
 * [SPEC-UI-1] The help of a label, a card, a section or a column: what explains how a thing works is not written under
 * it, it opens when the label is hovered or focused (`help-tips.ts`). The text stays in the page, read by the screen
 * readers through `aria-describedby`; the label shows a dotted underline and the help cursor. Values, states, errors and
 * messages of absence are not help: they stay visible.
 */
export function Help({ text, children, className }: { text: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <span
      className={className === undefined ? 'help' : `help ${className}`}
      data-help
      tabIndex={0}
      aria-describedby={id}
    >
      {children}
      <span id={id} className="help-tip" role="tooltip" popover="manual">
        {text}
      </span>
    </span>
  );
}
