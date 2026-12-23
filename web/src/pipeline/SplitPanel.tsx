import { useState } from 'react';
import { useStore } from '../store.tsx';
import { taskTitle } from '../backlog/tasks.ts';
import { latestResult, splitView, TRIGGER_LABELS } from '../backlog/decision-model.ts';
import { useTaskDecision } from '../backlog/useTaskDecision.ts';
import { formatDateTime, plural, relativeTime } from '../format.ts';
import { Help } from '../Help.tsx';
import { useNow } from '../polling.tsx';
import { elapsed } from './pipeline-model.ts';
import { isEditable, SubtasksEditor } from './SubtasksEditor.tsx';

// [SPEC-PL-10] « Découpage » of the task picked on the Pipeline: what the analysis found, the sub-tasks with what each
// waits for, the chains, what starts without the owner, the files it expects to touch, and « Modifier ».
export function SplitPanel({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  if (taskId === null)
    return (
      <section className="pl-panel pl-split" aria-label="Découpage">
        <header className="pl-ph">
          <h3>Découpage</h3>
        </header>
        <p className="pl-empty">Choisis une carte pour lire le découpage de sa tâche.</p>
      </section>
    );
  return <Split key={taskId} taskId={taskId} onClose={onClose} />;
}

function Split({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const { tasks } = useStore();
  const task = tasks.find((entry) => entry.id === taskId);
  const { decision, error, retry } = useTaskDecision(taskId);
  const [editing, setEditing] = useState(false);
  const now = useNow();
  if (task === undefined)
    return (
      <section className="pl-panel pl-split" aria-label="Découpage">
        <header className="pl-ph">
          <h3>Découpage</h3>
        </header>
        <p className="pl-empty">Cette tâche n’existe plus.</p>
      </section>
    );
  const explained = decision === null ? null : latestResult(decision.analyses);
  const canEdit = decision !== null && task.status !== 'done' && decision.subtasks.some(isEditable);
  const split = decision === null ? null : splitView(decision.subtasks, decision.questions);
  const asked = decision === null ? 0 : decision.questions.filter((question) => question.status === 'open').length;
  const actions = decision === null ? 0 : decision.subtasks.filter((subtask) => subtask.status !== 'cancelled').length;
  return (
    <section className="pl-panel pl-split" aria-label="Découpage">
      <header className="pl-ph">
        <h3>Découpage</h3>
        <span className="pl-id">{task.id.slice(0, 4)}</span>
        <span className="pl-sub2" title={taskTitle(task.text)}>
          {taskTitle(task.text)}
        </span>
        <span className="pl-tools">
          {decision === null ? null : <span className="pl-cnt">{actions}</span>}
          {canEdit && !editing ? (
            <button type="button" className="btn sm" onClick={() => setEditing(true)}>
              Modifier
            </button>
          ) : null}
          <button type="button" className="btn sm" onClick={onClose}>
            Fermer
          </button>
        </span>
      </header>
      <div className="pl-pb">
        {task.subtasksEditedAt === null ? null : (
          <p className="pl-note">
            Découpage modifié à la main le {formatDateTime(task.subtasksEditedAt)} : les analyses suivantes le gardent.
          </p>
        )}
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}{' '}
            <button type="button" className="btn sm" onClick={retry}>
              Réessayer
            </button>
          </p>
        )}
        {decision === null && error === null ? <p className="pl-empty">Lecture de l’analyse…</p> : null}
        {decision === null || split === null ? null : (
          <>
            {explained === null ? null : (
              <dl className="pl-kv">
                <dt>Analyse</dt>
                <dd>
                  {[
                    TRIGGER_LABELS[explained.trigger],
                    relativeTime(explained.finishedAt ?? explained.createdAt, now),
                    explained.model,
                    explained.startedAt !== null && explained.finishedAt !== null
                      ? elapsed(explained.finishedAt - explained.startedAt)
                      : null,
                  ]
                    .filter((part) => part !== null)
                    .join(' · ')}
                </dd>
                <dt>Résultat</dt>
                <dd>
                  {[
                    plural(decision.subtasks.length, 'sous-tâche', 'sous-tâches'),
                    asked === 0 ? 'aucune question' : plural(asked, 'question ouverte', 'questions ouvertes'),
                  ].join(' · ')}
                </dd>
                {explained.result === null || explained.result.files.length === 0 ? null : (
                  <>
                    <dt>Fichiers prévus</dt>
                    <dd className="pl-mono" title={explained.result.files.join(', ')}>
                      {explained.result.files.join(', ')}
                    </dd>
                  </>
                )}
                <dt>Sans toi</dt>
                <dd>{split.withoutYou}</dd>
              </dl>
            )}
            {editing ? (
              <SubtasksEditor taskId={taskId} subtasks={decision.subtasks} onClose={() => setEditing(false)} />
            ) : decision.subtasks.length === 0 ? (
              <p className="pl-empty">Aucune sous-tâche : la tâche n’a pas été découpée.</p>
            ) : (
              <>
                <table className="pl-table">
                  <thead>
                    <tr>
                      <th />
                      <th>Sous-tâche</th>
                      <th>Prérequis</th>
                      <th>Statut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {split.rows.map((row) => (
                      <tr key={row.id}>
                        <td className="pl-id">{row.short}</td>
                        <td>
                          <span className="pl-trunc" title={row.title}>
                            {row.title}
                          </span>
                        </td>
                        <td>
                          {row.needs.map((need) => (
                            <span key={need.text} className={`pl-pill ${need.tone}`}>
                              {need.text}
                            </span>
                          ))}
                        </td>
                        <td className={row.statusTone === 'w' ? 'pl-status w' : 'pl-status'}>{row.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {split.chain.length === 0 ? null : (
                  <div className="pl-chain">
                    <span className="pl-faint">Chaîne</span>
                    {split.chain.map((link, index) => (
                      <span key={link.short} className="pl-link">
                        {index === 0 ? null : <span className="pl-vsep" aria-hidden="true" />}
                        {link.after.map((name, at) => (
                          <span key={name}>
                            {at === 0 ? null : <span className="pl-faint">+</span>}
                            <span className="pl-node">{name}</span>
                          </span>
                        ))}
                        <span className="pl-faint">→</span>
                        <span className={link.owner ? 'pl-node w' : 'pl-node'}>{link.short}</span>
                      </span>
                    ))}
                  </div>
                )}
                <p className="pl-plan">
                  <b>Plan</b> {split.plan}
                </p>
                <div className="pl-sec pl-secpad">
                  <Help text="Statuts repris des sous-tâches de session : À faire, En cours, Bloquée, Terminée, Annulée. « Bloquée » nomme son prérequis.">
                    Prérequis repérés à l’analyse
                  </Help>
                </div>
                <div className="pl-legend" aria-label="Légende des prérequis">
                  <span className="pl-pill warn">ta réponse ou ton action</span>
                  <span className="pl-pill info">une autre tâche ou sous-tâche</span>
                  <span className="pl-pill">place, quota ou heure posée</span>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
