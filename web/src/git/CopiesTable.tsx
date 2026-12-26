import type { WorktreeView } from '../../../shared/worktrees.ts';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { useIntegrations } from '../integrations/context.ts';
import { copyHold } from './copy-hold.ts';
import { href } from '../route.ts';
import {
  branchName,
  copyHash,
  copyTitle,
  journey,
  type MergeStepState,
  type WorktreeActions,
} from '../worktrees/model.ts';
import { copyAction, copyConflicts, copyDiff, copyState, cycleMarks, runCopyAction, type CycleMark } from './copies.ts';

const MARK: Record<MergeStepState, string> = { done: '✓', todo: '●', blocked: '✕', waiting: '○' };

/** The four steps of the journey as marks: done, to do, blocked, waiting. */
export function CycleMarks({ marks }: { marks: readonly CycleMark[] }) {
  return (
    <span className="git-cycle">
      {marks.map((mark) => (
        <span key={mark.key} className={`git-mark ${mark.state}`} title={mark.title}>
          <span aria-hidden="true">{MARK[mark.state]}</span>
          <span className="sr-only">{mark.title}. </span>
        </span>
      ))}
    </span>
  );
}

export const INSPECTOR_ID = 'git-copy-inspector';

function CopyRow({
  view,
  showProject,
  selected,
  locked,
  actions,
  onChanged,
}: {
  view: WorktreeView;
  showProject: boolean;
  selected: boolean;
  locked: boolean;
  actions: WorktreeActions;
  onChanged: () => void;
}) {
  const { pending } = useIntegrations();
  const plan = journey(view);
  const state = copyState(view, plan);
  const diff = copyDiff(view);
  const conflicts = copyConflicts(view);
  const hold = copyHold(view, pending);
  // What holds the integration is under the row, with the button that lifts it: the row does not offer it twice.
  const next = copyAction(view, locked);
  const action = hold !== null && !hold.keepsAction && next?.kind !== 'commit' ? null : next;
  const title = copyTitle(view);
  const hash = copyHash(view);
  const branch = branchName(view.branch ?? view.expectedBranch);
  return (
    <>
      <tr className={`git-copy${selected ? ' selected' : ''}${hold === null ? '' : ' held'}`}>
        <td title={title}>
          {hash !== null ? (
            <a className="git-copy-title" href={href(hash)}>
              {title}
            </a>
          ) : (
            <span className="git-copy-title">{title}</span>
          )}
        </td>
        {showProject ? (
          <td className="git-optional" title={view.projectName}>
            {view.projectName}
            {view.projectExists ? '' : ' (projet retiré)'}
          </td>
        ) : null}
        <td className="git-optional">
          <code className="git-branch" title={branch}>
            {branch}
          </code>
        </td>
        <td>
          <CycleMarks marks={cycleMarks(view, plan)} />
        </td>
        <td>
          <span className={`pill git-copy-state ${state.tone}`} title={state.title}>
            {state.text}
          </span>
        </td>
        <td className="git-num" title={diff.title}>
          {diff.parts.length === 0
            ? diff.text
            : diff.parts.map((part, index) => (
                <span key={part} className="git-diff-part">
                  {index > 0 ? <span className="git-diff-sep"> · </span> : null}
                  {part}
                </span>
              ))}
        </td>
        <td className={`git-conflicts ${conflicts.tone}`} title={conflicts.title}>
          {conflicts.text}
        </td>
        <td className="git-actions-cell">
          {action?.hash !== undefined ? (
            <a className={`btn${action.primary ? ' primary' : ''}`} title={action.title} href={href(action.hash)}>
              {action.label}
            </a>
          ) : action ? (
            <button
              type="button"
              className={`btn${action.primary ? ' primary' : ''}${action.danger ? ' danger-ghost' : ''}`}
              disabled={action.disabled}
              title={action.title}
              onClick={() => runCopyAction(view, action, actions)}
            >
              {action.label}
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            aria-expanded={selected}
            aria-controls={INSPECTOR_ID}
            title={selected ? 'Fermer l’inspecteur de la copie' : 'Ouvrir l’inspecteur de la copie'}
            onClick={() => actions.toggle(view.id)}
          >
            {selected ? 'Fermer' : 'Diff'}
          </button>
        </td>
      </tr>
      {hold === null ? null : (
        <tr className="git-hold-row">
          <td colSpan={showProject ? 8 : 7}>
            <IntegrationHold
              copy={hold.copy}
              run={hold.run}
              since={hold.since}
              hold={hold.hold}
              onDone={onChanged}
              onInspect={() => actions.open(view.id)}
            />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * [SPEC-UI-8] « Copies de travail »: one row per copy of a task or a session, with the four steps of its journey as
 * marks, where it stands, the files changed since its creation and the files in conflict. The next action is in the
 * row; the inspector holds the rest.
 */
export function CopiesTable({
  copies,
  showProject,
  selectedId,
  locked,
  actions,
  onChanged,
}: {
  copies: readonly WorktreeView[];
  showProject: boolean;
  selectedId: string | null;
  /** Another Git action of the panel is running. */
  locked: boolean;
  actions: WorktreeActions;
  /** Something changed on a copy from its block « Intégration ». */
  onChanged: () => void;
}) {
  return (
    <div className="st-wrap">
      <table className="st-table git-table git-copies" aria-label="Copies de travail">
        <colgroup>
          <col />
          {showProject ? <col className="git-col-project git-optional" /> : null}
          <col className="git-col-copy-branch git-optional" />
          <col className="git-col-cycle" />
          <col className="git-col-copy-state" />
          <col className="git-col-diff" />
          <col className="git-col-conflicts" />
          <col className="git-col-copy-actions" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Tâche ou session</th>
            {showProject ? (
              <th scope="col" className="git-optional">
                Projet
              </th>
            ) : null}
            <th scope="col" className="git-optional">
              Branche
            </th>
            <th scope="col">Cycle</th>
            <th scope="col">État</th>
            <th scope="col" className="git-num">
              Diff
            </th>
            <th scope="col">Conflits</th>
            <th scope="col" className="git-actions-cell">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {copies.map((view) => (
            <CopyRow
              key={view.id}
              view={view}
              showProject={showProject}
              selected={view.id === selectedId}
              locked={locked}
              actions={actions}
              onChanged={onChanged}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
