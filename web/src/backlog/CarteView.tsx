import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Session, Task } from '../../../shared/types.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useStoredFlag } from '../storage.ts';
import { useStore } from '../store.tsx';
import { ToggleGroup } from '../ToggleGroup.tsx';
import {
  cardLine,
  criticalPathLabel,
  laneNote,
  levelLabel,
  stripLabel,
  unlockLabel,
  unlockNote,
} from './carte-labels.ts';
import { zoomLabel, zoomStep, ZOOM_LEVELS, type MapOptions } from './carte-state.ts';
import { CartePanels, revealCard } from './CartePanels.tsx';
import { todayIso } from './due.ts';
import { epicChoices } from './epic-choices.ts';
import type { GraphLane, GraphLink, GraphNode, MapPick, TaskGraph } from './graph.ts';
import {
  CARD,
  GRID,
  layoutGraph,
  type MapLayout,
  type MapRoom,
  type PlacedLane,
  type PlacedLink,
} from './graph-layout.ts';
import { LaunchPill } from './LaunchPill.tsx';
import { epicFilter } from './list-model.ts';
import { openBlockers, taskCode, taskPill, taskTitle } from './tasks.ts';
import { projectThreshold, triageCell } from './triage-cell.ts';
import { TriageMark } from './TriageMark.tsx';
import './backlog.css';
import './carte.css';

/** Where this browser keeps whether the strip « Hors graphe » is open: by machine, since the origin is the machine's. */
const STRIP_KEY = 'cerebro.mapStrip';
/** Distance from the top of a card to the top of the lane name whose first line is level with the title of that card (measured: centers within 0.5 px). */
const CARD_FIRST_LINE = 7;

type MapToggle = 'critical' | 'done' | 'others';

// [SPEC-DP-4] The Carte of the Tâches space: a lane per epic, a column per level, a card per task, and the links between
// them under the cards, in one panel as the mockup draws it: two bars (the views, the layout, the epic, the zoom; then what
// to show and the state of the automatic launch), the map filling the height, the panels and the legend under it. Each
// card is a button; the inspector of what is picked is the space's.
export function CarteView({
  graph,
  layout,
  options,
  onOptions,
  pick,
  onPick,
  allProjects,
  projectId,
  head,
}: {
  graph: TaskGraph;
  /** The layout at its narrowest; the map widens its columns when the frame has more room. */
  layout: MapLayout;
  options: MapOptions;
  onOptions: (options: MapOptions) => void;
  /** What the inspector shows, picked out on the map. */
  pick: MapPick | null;
  onPick: (pick: MapPick) => void;
  /** The scope « Tous »: the lanes carry their project, there is no « Autres projets ». */
  allProjects: boolean;
  /** The project of the map (none for « Tous »): its epics fill the « Epic » filter, its queue the launch pill. */
  projectId?: string;
  /** The first thing of the first bar: the choice of the view, when the space does not hold it elsewhere. */
  head?: ReactNode;
}) {
  const { sessions, projects, epics, tasks } = useStore();
  const sessionById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const projectName = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const [stripOpen, setStripOpen] = useStoredFlag(STRIP_KEY, false, ['open', 'closed']);
  const pickedTask = pick?.selection.kind === 'task' ? pick.selection.id : null;
  const pickedEpic = pick?.selection.kind === 'epic' ? pick.selection.id : null;
  // What the last click on a card, a lane head or a row of a panel picked. The card it names comes into view in the
  // frame once the view is drawn again, not at the click: the pick can show the inspector, which narrows the frame (it
  // takes the whole width until then), and a card at the right of the frame would be hidden by it.
  const root = useRef<HTMLElement | null>(null);
  const clicked = useRef<string | null>(null);
  const choose = (next: MapPick): void => {
    clicked.current = next.selection.id;
    onPick(next);
  };
  useEffect(() => {
    if (pickedTask !== null && clicked.current === pickedTask) revealCard(root.current, pickedTask);
    clicked.current = null;
  }, [pickedTask]);
  // A row of a panel picks its card, which comes into view like any card picked on the map.
  const pickFromPanel = (task: Task): void => {
    choose({ projectId: task.projectId, selection: { kind: 'task', id: task.id } });
  };

  const pressed = new Set<MapToggle>();
  if (options.critical) pressed.add('critical');
  if (options.hideDone) pressed.add('done');
  if (options.showOthers) pressed.add('others');
  const toggles: { value: MapToggle; label: string; title: string }[] = [
    {
      value: 'critical',
      label: 'Chemin critique',
      title: 'Mettre en évidence la plus longue chaîne de tâches ouvertes',
    },
    { value: 'done', label: `Terminées masquées (${graph.done})`, title: 'Masquer les tâches terminées' },
  ];
  if (!allProjects) {
    toggles.push({
      value: 'others',
      label: `Autres projets (${graph.others})`,
      title: 'Montrer les prérequis et les délégations d’autres projets',
    });
  }
  const toggle = (value: MapToggle): void => {
    if (value === 'critical') onOptions({ ...options, critical: !options.critical });
    else if (value === 'done') onOptions({ ...options, hideDone: !options.hideDone });
    else onOptions({ ...options, showOthers: !options.showOthers });
  };
  // [SPEC-DP-4] « Epic »: the lanes of one epic only. A project's map only: « Tous » has an epic per project.
  const ownEpics = projectId === undefined ? [] : epics.filter((candidate) => candidate.projectId === projectId);

  const empty = layout.cards.size === 0;
  const summary = criticalPathLabel(graph);
  return (
    <section className={`carte${allProjects ? '' : ' fill'}`} aria-label="Carte des dépendances" ref={root}>
      <div className="list-toolbar">
        {head === undefined ? null : (
          <>
            {head}
            <span className="list-vsep" aria-hidden="true" />
          </>
        )}
        <div className="list-chips">
          <span className="list-chip on static" title="Une ligne par epic">
            Couloirs : epics
          </span>
          <span className="list-chip on static" title="Une colonne par niveau de dépendances">
            Colonnes : niveaux
          </span>
          {ownEpics.length > 0 ? (
            <>
              <span className="meta list-epic-label">Epic</span>
              <ChoiceGroup<string>
                label="Epic"
                compact
                value={epicFilter({ epic: options.epic }, ownEpics)}
                options={epicChoices(ownEpics)}
                onChange={(next) => onOptions({ ...options, epic: next })}
              />
            </>
          ) : null}
        </div>
        <div className="list-end">
          <div className="carte-zoom" role="group" aria-label="Zoom">
            <button
              type="button"
              className="btn"
              aria-label="Zoom arrière"
              disabled={options.zoom <= (ZOOM_LEVELS[0] ?? 1)}
              onClick={() => onOptions({ ...options, zoom: zoomStep(options.zoom, -1) })}
            >
              −
            </button>
            <button
              type="button"
              className="btn carte-zoom-value"
              title="Revenir à 100 %"
              onClick={() => onOptions({ ...options, zoom: 1 })}
            >
              {zoomLabel(options.zoom)}
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Zoom avant"
              disabled={options.zoom >= (ZOOM_LEVELS[ZOOM_LEVELS.length - 1] ?? 1)}
              onClick={() => onOptions({ ...options, zoom: zoomStep(options.zoom, 1) })}
            >
              +
            </button>
          </div>
        </div>
      </div>
      <div className="list-toolbar">
        <span className="meta">Afficher</span>
        <div className="list-chips">
          <ToggleGroup<MapToggle> label="Afficher" compact pressed={pressed} options={toggles} onToggle={toggle} />
        </div>
        {projectId === undefined ? null : (
          <div className="list-end">
            <LaunchPill projectId={projectId} />
          </div>
        )}
      </div>
      {empty ? (
        <p className="empty-hint">
          Aucune tâche liée à afficher sur la carte.
          {graph.done > 0 && options.hideDone ? ' Les tâches terminées sont masquées.' : ''}
        </p>
      ) : (
        <Canvas
          graph={graph}
          layout={layout}
          options={options}
          pickedEpic={pickedEpic}
          pickedTask={pickedTask}
          sessionById={sessionById}
          projectName={projectName}
          projects={projects}
          tasks={tasks}
          onPick={choose}
        />
      )}
      {graph.unlinked.length > 0 ? (
        <section className="carte-strip" aria-label="Hors graphe">
          <button
            type="button"
            className="carte-strip-head"
            aria-expanded={stripOpen}
            onClick={() => setStripOpen(!stripOpen)}
          >
            <span aria-hidden="true">{stripOpen ? '▾' : '▸'}</span>
            {stripLabel(graph.unlinked.length)}
            <span className="meta">tâches sans lien et sans epic</span>
          </button>
          {stripOpen ? (
            <div className="carte-strip-cards">
              {graph.unlinked.map((node) => (
                <button
                  key={node.task.id}
                  type="button"
                  className={`carte-strip-card${node.open ? '' : ' done'}`}
                  aria-current={pickedTask === node.task.id ? 'true' : undefined}
                  title={taskTitle(node.task.text)}
                  onClick={() =>
                    onPick({ projectId: node.task.projectId, selection: { kind: 'task', id: node.task.id } })
                  }
                >
                  <span className="carte-card-code">{taskCode(node.task)}</span>
                  <span className="carte-strip-title">{taskTitle(node.task.text)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      {empty ? null : (
        <CartePanels graph={graph} pickedTask={pickedTask} projectName={projectName} onSelect={pickFromPanel} />
      )}
      <Legend summary={summary} />
    </section>
  );
}

// The frame of the map: it scrolls both ways and measures itself, so that the columns share a wide frame instead of leaving
// the right of it empty. The zoom is a scale of the canvas: the room asked of the layout is the frame's width at 100 %.
function Canvas({
  graph,
  layout: narrow,
  options,
  pickedEpic,
  pickedTask,
  sessionById,
  projectName,
  projects,
  tasks,
  onPick,
}: {
  graph: TaskGraph;
  layout: MapLayout;
  options: MapOptions;
  pickedEpic: string | null;
  pickedTask: string | null;
  sessionById: ReadonlyMap<string, Session>;
  projectName: ReadonlyMap<string, string>;
  projects: readonly { id: string; automationSettings?: { threshold: number } }[];
  tasks: readonly Task[];
  onPick: (pick: MapPick) => void;
}) {
  const frame = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<MapRoom | null>(null);
  useEffect(() => {
    const element = frame.current;
    if (element === null) return undefined;
    const measure = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setSize((last) => (last?.width === next.width && last.height === next.height ? last : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(
    () =>
      size === null
        ? narrow
        : layoutGraph(graph, { width: size.width / options.zoom, height: size.height / options.zoom }),
    [graph, narrow, size, options.zoom],
  );
  const today = todayIso();
  return (
    <div className="carte-scroll" ref={frame}>
      <div className="carte-sizer" style={{ width: layout.width * options.zoom, height: layout.height * options.zoom }}>
        <Bands layout={layout} zoom={options.zoom} />
        <div
          className="carte-canvas"
          style={{ width: layout.width, height: layout.height, transform: `scale(${options.zoom})` }}
        >
          <Columns layout={layout} />
          <Links graph={graph} layout={layout} options={options} pickedTask={pickedTask} />
          {graph.lanes.map((lane, at) => (
            <Lane
              key={lane.key}
              lane={lane}
              placed={layout.lanes[at]}
              layout={layout}
              options={options}
              selectedEpic={pickedEpic}
              selectedTask={pickedTask}
              sessionById={sessionById}
              projectName={projectName}
              projects={projects}
              tasks={tasks}
              today={today}
              onPick={onPick}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

// The bands of the lanes, as wide as the frame when the map is narrower than it: they are not scaled with the canvas, their
// places are.
function Bands({ layout, zoom }: { layout: MapLayout; zoom: number }) {
  return (
    <>
      {layout.lanes.map((lane, at) => (
        <div
          key={lane.key}
          className={`carte-band${at % 2 === 1 ? ' odd' : ''}`}
          style={{ top: lane.y * zoom, height: lane.height * zoom }}
        />
      ))}
    </>
  );
}

// The vertical rules of the columns and the headers of the levels, under the cards.
function Columns({ layout }: { layout: MapLayout }) {
  return (
    <>
      {layout.columns.map((column) => (
        <div
          key={column.level}
          className="carte-column"
          style={{ left: column.x, width: column.width, height: layout.height }}
        >
          <span className="carte-level" style={{ height: GRID.levelHead }}>
            {levelLabel(column)}
          </span>
        </div>
      ))}
    </>
  );
}

// What the links of a kind are drawn with: the stroke from the stylesheet, the arrowhead of the same colour.
function linkKind(link: GraphLink, critical: boolean): string {
  if (critical) return 'critical';
  if (link.kind === 'delegation') return 'delegation';
  return link.state;
}

const KINDS = ['satisfied', 'blocking', 'delegation', 'critical'] as const;

function Links({
  graph,
  layout,
  options,
  pickedTask,
}: {
  graph: TaskGraph;
  layout: MapLayout;
  options: MapOptions;
  pickedTask: string | null;
}) {
  const linkById = new Map(graph.links.map((link) => [link.id, link]));
  const drawn = layout.links.flatMap((placed) => {
    const link = linkById.get(placed.id);
    return link === undefined ? [] : [{ placed, link, kind: linkKind(link, options.critical && link.critical) }];
  });
  // The strongest last, so that it stays on top where links cross.
  drawn.sort(
    (a, b) => KINDS.indexOf(a.kind as (typeof KINDS)[number]) - KINDS.indexOf(b.kind as (typeof KINDS)[number]),
  );
  return (
    <svg className="carte-links" width={layout.width} height={layout.height} aria-hidden="true">
      <defs>
        {KINDS.map((kind) => (
          <marker
            key={kind}
            id={`carte-arrow-${kind}`}
            className={`carte-arrow ${kind}`}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0 0.5 L7 4 L0 7.5 z" />
          </marker>
        ))}
      </defs>
      {drawn.map(({ placed, link, kind }) => (
        <LinkShape key={placed.id} placed={placed} link={link} kind={kind} touching={isTouching(link, pickedTask)} />
      ))}
    </svg>
  );
}

function isTouching(link: GraphLink, taskId: string | null): boolean {
  return taskId !== null && (link.from === taskId || link.to === taskId);
}

function LinkShape({
  placed,
  link,
  kind,
  touching,
}: {
  placed: PlacedLink;
  link: GraphLink;
  kind: string;
  touching: boolean;
}) {
  return (
    <g className={`carte-link-group${touching ? ' touching' : ''}`}>
      <path className={`carte-link ${kind}`} d={placed.d} markerEnd={`url(#carte-arrow-${kind})`} />
      {link.otherProject ? (
        <rect
          className={`carte-diamond ${link.state}`}
          x={placed.mid.x - 3.5}
          y={placed.mid.y - 3.5}
          width="7"
          height="7"
          transform={`rotate(45 ${placed.mid.x} ${placed.mid.y})`}
        />
      ) : null}
    </g>
  );
}

function Lane({
  lane,
  placed,
  layout,
  options,
  selectedEpic,
  selectedTask,
  sessionById,
  projectName,
  projects,
  tasks,
  today,
  onPick,
}: {
  lane: GraphLane;
  /** Where the lane is, as `layoutGraph` placed it. */
  placed: PlacedLane | undefined;
  layout: MapLayout;
  options: MapOptions;
  selectedEpic: string | null;
  selectedTask: string | null;
  sessionById: ReadonlyMap<string, Session>;
  projectName: ReadonlyMap<string, string>;
  projects: readonly { id: string; automationSettings?: { threshold: number } }[];
  tasks: readonly Task[];
  today: string;
  onPick: (pick: MapPick) => void;
}) {
  const note = laneNote(lane, today);
  const heading = (
    <>
      {lane.projectName !== null ? <span className="carte-lane-project">{lane.projectName}</span> : null}
      <span className="carte-lane-title">{lane.title}</span>
      {note === '' ? null : <span className="carte-lane-note">{note}</span>}
      {lane.kind === 'epic' ? (
        <span className="carte-lane-bar" aria-hidden="true">
          <span style={{ width: `${lane.total === 0 ? 0 : (lane.done / lane.total) * 100}%` }} />
        </span>
      ) : null}
    </>
  );
  const top = placed?.y ?? 0;
  // The name of the lane starts at the first line of its first card.
  const firstCard = Math.min(
    ...lane.nodes.map((node) => layout.cards.get(node.task.id)?.y ?? Number.POSITIVE_INFINITY),
  );
  const lead = Number.isFinite(firstCard) ? Math.max(4, firstCard - top + CARD_FIRST_LINE) : 4;
  const box = { top, left: 0, width: GRID.head, height: placed?.height ?? 0, '--lead': `${lead}px` } as CSSProperties;
  return (
    <div
      role="group"
      aria-label={lane.projectName === null ? lane.title : `${lane.projectName} · ${lane.title}`}
      className="carte-lane"
    >
      {lane.epicId !== null && lane.projectId !== null ? (
        <button
          type="button"
          className="carte-lane-head"
          style={box}
          aria-current={selectedEpic === lane.epicId ? 'true' : undefined}
          title={lane.title}
          onClick={() =>
            lane.epicId !== null && lane.projectId !== null
              ? onPick({ projectId: lane.projectId, selection: { kind: 'epic', id: lane.epicId } })
              : undefined
          }
        >
          {heading}
        </button>
      ) : (
        <div className="carte-lane-head" style={box}>
          {heading}
        </div>
      )}
      {lane.nodes.map((node) => {
        const at = layout.cards.get(node.task.id);
        return at === undefined ? null : (
          <Card
            key={node.task.id}
            node={node}
            left={at.x}
            top={at.y}
            critical={options.critical && node.critical}
            selected={selectedTask === node.task.id}
            session={node.task.sessionId === null ? undefined : sessionById.get(node.task.sessionId)}
            projectName={node.external ? projectName.get(node.task.projectId) : undefined}
            width={layout.cardWidth}
            threshold={projectThreshold(projects, node.task.projectId)}
            blockers={openBlockers(node.task, tasks)}
            today={today}
            onPick={onPick}
          />
        );
      })}
    </div>
  );
}

function Card({
  node,
  left,
  top,
  width,
  critical,
  selected,
  session,
  projectName,
  threshold,
  blockers,
  today,
  onPick,
}: {
  node: GraphNode;
  left: number;
  top: number;
  width: number;
  critical: boolean;
  selected: boolean;
  session: Session | undefined;
  /** For a task of another project, in « Autres projets ». */
  projectName: string | undefined;
  /** The confidence its project asks for before a task leaves alone. */
  threshold: number | null;
  /** The open tasks it waits for. */
  blockers: readonly Task[];
  today: string;
  onPick: (pick: MapPick) => void;
}) {
  const { task } = node;
  const pill = taskPill(task, session, node.blocked);
  // [SPEC-PL-1] The line under the title says what the « Triage » column of the list says: the verdict and its
  // confidence, what the task waits for, or where its session stands.
  const line = cardLine(task, pill, triageCell(task, threshold, blockers), today);
  const title = taskTitle(task.text);
  const unlocks = node.open && node.unlocks > 0 ? unlockLabel(node.unlocks) : null;
  const classes = ['carte-card', `tone-${line.tone}`, critical ? 'critical' : '', node.cyclic ? 'cyclic' : '']
    .filter((name) => name !== '')
    .join(' ');
  return (
    <button
      type="button"
      className={classes}
      style={{ left, top, width, height: CARD.height }}
      data-card={task.id}
      aria-current={selected ? 'true' : undefined}
      aria-label={[
        `${title} (${taskCode(task)})`,
        line.text,
        unlocks,
        projectName === undefined ? null : `projet ${projectName}`,
        node.cyclic ? 'dans un cycle' : null,
      ]
        .filter((part) => part !== null)
        .join(', ')}
      title={title}
      onClick={() => onPick({ projectId: task.projectId, selection: { kind: 'task', id: task.id } })}
    >
      <span className="carte-card-code">{taskCode(task)}</span>
      <span className="carte-card-title">{title}</span>
      <span className="carte-card-mark" aria-hidden="true">
        <TriageMark tone={line.tone} />
      </span>
      <span className="carte-card-meta">
        {projectName === undefined ? null : <span className="carte-card-project">{projectName}</span>}
        {line.text}
        {node.cyclic ? ' · ⟲ cycle' : ''}
        {node.open && node.unlocks > 0 ? <span className="carte-card-note">{unlockNote(node.unlocks)}</span> : null}
      </span>
    </button>
  );
}

function Legend({ summary }: { summary: string | null }) {
  const swatch = (kind: string) => (
    <svg className="carte-swatch" width="30" height="10" aria-hidden="true">
      <path className={`carte-link ${kind}`} d="M1 5 H29" />
    </svg>
  );
  return (
    <footer className="carte-legend">
      <ul>
        <li>
          <i className="carte-dot triage-autonomous" />
          autonome
        </li>
        <li>
          <i className="carte-dot triage-human" />
          humain
        </li>
        <li>
          <i className="carte-dot triage-prerequisite" />
          prérequis
        </li>
        <li>
          <i className="carte-dot started" />
          en cours
        </li>
        <li>
          <i className="carte-dot triage-running" />
          en analyse
        </li>
        <li>
          <i className="carte-dot waiting" />
          en attente
        </li>
        <li>
          <i className="carte-dot review" />à valider
        </li>
        <li>{swatch('blocking')}bloquante</li>
        <li>{swatch('satisfied')}satisfaite</li>
        <li>{swatch('critical')}chemin critique</li>
        <li>{swatch('delegation')}délégation</li>
        <li>
          <i className="carte-diamond-key" />
          autre projet
        </li>
      </ul>
      {summary === null ? null : <span className="carte-summary">{summary}</span>}
    </footer>
  );
}
