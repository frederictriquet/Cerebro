import { useId, type ReactNode } from 'react';
import './home.css';

/**
 * [SPEC-UI-4] A panel of the home: a bordered column of the grid with its header (title, count, tools) and a body that
 * scrolls on its own, so that the panels present fill the height of the screen.
 */
export function HomePanel({
  title,
  count,
  sub,
  tools,
  className,
  children,
}: {
  title: string;
  count?: number;
  /** A faint line after the title: what the panel is sorted by, the state of what it shows. */
  sub?: ReactNode;
  tools?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className={`home-panel${className === undefined ? '' : ` ${className}`}`} aria-labelledby={titleId}>
      <header className="home-panel-head">
        <h2 id={titleId}>
          {title}
          {count !== undefined && count > 0 ? <span className="count">{count}</span> : null}
        </h2>
        {sub === undefined ? null : <span className="home-panel-sub">{sub}</span>}
        {tools === undefined ? null : <div className="home-panel-tools">{tools}</div>}
      </header>
      <div className="home-panel-body">{children}</div>
    </section>
  );
}
