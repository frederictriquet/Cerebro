import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GlobalBacklog as GlobalBacklogData } from '../../../shared/backlog.ts';
import { getGlobalBacklog } from '../api.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { errorMessage, plural } from '../format.ts';
import { projectPickerItems } from '../picker.ts';
import { PickerField } from '../PickerField.tsx';
import { usePolling } from '../polling.tsx';
import { readStored, writeStored } from '../storage.ts';
import { useStore } from '../store.tsx';
import { GlobalBacklogContext, type GlobalScope } from './global-context.ts';
import { GlobalComposer } from './GlobalComposer.tsx';
import { GlobalEpicInspector, GlobalTaskInspector } from './GlobalInspectors.tsx';
import { GlobalEpicGroup, GlobalTaskLine } from './GlobalLines.tsx';
import { focusGlobalTask, globalBacklogList, pickSelection, type Selection } from './list-model.ts';
import './backlog.css';

const TARGET_KEY = 'cerebro.global-backlog-target';
const REFRESH_MS = 15_000;

// [SPEC-UI-6] The Tâches space of the scope « Tous »: the global backlog, ideas without project, as a list with an
// inspector like the one of a project. « Dispatcher » moves an idea, or an epic with its tasks, into the backlog of
// the project chosen in « Projet cible », where it becomes a task (or an epic and its tasks).
export function GlobalBacklog() {
  const { projects } = useStore();
  const [data, setData] = useState<GlobalBacklogData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storedTarget, setStoredTarget] = useState(() => readStored(TARGET_KEY) ?? '');
  const [picked, setPicked] = useState<Selection | null>(null);

  const fetchBacklog = useCallback(() => getGlobalBacklog(), []);
  const reload = usePolling(fetchBacklog, REFRESH_MS, {
    onData: (value) => {
      setData(value);
      setError(null);
    },
    onError: (err) => setError(errorMessage(err, 'Chargement impossible')),
  });

  const act: GlobalScope['act'] = (fn, fallback) => {
    setError(null);
    void fn()
      .then(reload)
      .catch((err: unknown) => setError(errorMessage(err, fallback)));
  };

  const target = projects.some((p) => p.id === storedTarget) ? storedTarget : '';
  const activeProjects = projects.filter((project) => !project.paused);
  const pausedProjects = projects.filter((project) => project.paused);
  const epics = useMemo(() => data?.epics ?? [], [data]);
  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const list = useMemo(() => globalBacklogList(tasks, epics), [tasks, epics]);
  const selection = pickSelection(list, picked);
  const selectedGroup = selection?.kind === 'epic' ? list.groups.find((g) => g.epic.id === selection.id) : undefined;
  const selectedTask = selection?.kind === 'task' ? tasks.find((t) => t.id === selection.id) : undefined;
  const scope: GlobalScope = { epics, target, act, reload, reportError: setError };

  // [SPEC-UI-11] « Open » on a task of the global backlog in the palette: the list picks it once it has read the
  // backlog. A project task asked for while this space was still on screen is left for the project that holds it.
  const focus = usePendingFocus('tasks');
  useEffect(() => {
    const target = focus === null ? null : focusGlobalTask(tasks, focus.key);
    if (focus === null || target === null) return;
    consumeFocus(focus.seq);
    setPicked(target);
  }, [focus, tasks]);

  return (
    <GlobalBacklogContext.Provider value={scope}>
      <section className="backlog-space" aria-label="Backlog global">
        <header className="space-head">
          <h1>Tâches</h1>
          {data !== null ? (
            <span className="space-count">
              {plural(list.total, 'tâche en attente de dispatch', 'tâches en attente de dispatch')}
            </span>
          ) : null}
          <PickerField
            label="Projet cible"
            value={projects.find((project) => project.id === target)?.name ?? 'Choisir un projet…'}
            items={projectPickerItems([...activeProjects, ...pausedProjects])}
            placeholder="Rechercher un projet…"
            onPick={(item) => {
              setStoredTarget(item.id);
              writeStored(TARGET_KEY, item.id);
            }}
          />
        </header>
        <GlobalComposer />
        {error ? (
          <p className="form-error space-error" role="alert">
            {error}
          </p>
        ) : null}
        {data !== null && list.groups.length === 0 && list.loose.length === 0 ? (
          <p className="empty-hint">
            Aucune idée en attente. Notez-les ici, puis dispatchez-les dans le projet qui doit les traiter.
          </p>
        ) : (
          <div className="space-split">
            <ul className="backlog-list">
              {list.groups.map((group) => (
                <GlobalEpicGroup key={group.epic.id} group={group} selection={selection} onSelect={setPicked} />
              ))}
              {list.groups.length > 0 && list.loose.length > 0 ? (
                <li className="backlog-loose-head">
                  <h2>Sans epic</h2>
                </li>
              ) : null}
              {list.loose.length > 0 ? (
                <li className="backlog-loose">
                  <ul className="task-lines">
                    {list.loose.map((task) => (
                      <GlobalTaskLine
                        key={task.id}
                        task={task}
                        selected={selection?.kind === 'task' && selection.id === task.id}
                        onSelect={() => setPicked({ kind: 'task', id: task.id })}
                      />
                    ))}
                  </ul>
                </li>
              ) : null}
            </ul>
            {selectedGroup || selectedTask ? (
              <aside className="space-inspector" aria-label={selectedGroup ? 'Epic' : 'Tâche'}>
                {selectedGroup ? (
                  <GlobalEpicInspector
                    key={selectedGroup.epic.id}
                    epic={selectedGroup.epic}
                    taskCount={selectedGroup.shown.length}
                  />
                ) : null}
                {selectedTask ? <GlobalTaskInspector key={selectedTask.id} task={selectedTask} /> : null}
              </aside>
            ) : null}
          </div>
        )}
      </section>
    </GlobalBacklogContext.Provider>
  );
}
