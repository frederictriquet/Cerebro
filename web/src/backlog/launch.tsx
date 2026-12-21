import { useCallback, useState, type ReactNode } from 'react';
import type { Epic, SessionDefaults, Task } from '../../../shared/types.ts';
import { LaunchSessionDialog } from '../Dialog.tsx';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import type { BacklogScope } from './context.ts';
import { epicPrompt, taskLabel } from './tasks.ts';

/**
 * [SPEC-UI-6] What launching a task or an epic needs, whichever list shows it: the zone of errors, the dialogs of
 * « Traiter », the launches under way and the commands that run. `scopeFor` gives the lines and the inspector of one
 * project what they read from the backlog that shows them; `dialogs` goes once into the screen.
 */
export function useBacklogLaunch(): {
  error: string | null;
  setError: (message: string | null) => void;
  scopeFor: (projectId: string, projectTasks: Task[], epics: Epic[]) => BacklogScope;
  dialogs: ReactNode;
} {
  const { startTask, startCommandTask, startEpic } = useStore();
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<Task | null>(null);
  const [startingEpic, setStartingEpic] = useState<{ epic: Epic; prompt: string } | null>(null);
  const [launching, setLaunching] = useState<Set<string>>(() => new Set());
  const [commandActive, setCommandActiveSet] = useState<ReadonlySet<string>>(() => new Set());

  // The dialog closes on validation; the backlog keeps track of the launch.
  const launch = async (id: string, action: () => Promise<unknown>): Promise<void> => {
    setError(null);
    setLaunching((current) => new Set(current).add(id));
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, 'Lancement impossible'));
      throw err;
    } finally {
      setLaunching((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const setCommandActive = useCallback((taskId: string, active: boolean): void => {
    setCommandActiveSet((current) => {
      if (current.has(taskId) === active) return current;
      const next = new Set(current);
      if (active) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  }, []);

  const scopeFor = (projectId: string, projectTasks: Task[], epics: Epic[]): BacklogScope => ({
    projectId,
    projectTasks,
    epics,
    launching,
    commandActive,
    setCommandActive,
    // A command runs without a session: nothing to set before launching it. Its start goes through launch(), which
    // shows « Lancement… » and ignores a second click until the first has finished.
    startTask: (task) => {
      if (task.execution?.type !== 'command') setStarting(task);
      else if (!launching.has(task.id)) void launch(task.id, () => startCommandTask(task.id)).catch(() => {});
    },
    // An epic made of commands only starts without session settings.
    startEpic: (epic, prompt) => {
      const members = projectTasks.filter((t) => t.epicId === epic.id && t.status !== 'done');
      if (!members.every((t) => t.execution?.type === 'command')) setStartingEpic({ epic, prompt });
      else if (!launching.has(epic.id)) void launch(epic.id, () => startEpic(epic.id)).catch(() => {});
    },
    reportError: setError,
  });

  const dialogs = (
    <>
      {starting ? (
        <LaunchSessionDialog
          title={`Traiter : ${taskLabel(starting, 80)}`}
          projectId={starting.projectId}
          epicId={starting.epicId}
          initialPrompt={starting.text}
          onClose={() => setStarting(null)}
          onLaunch={async (spec) => {
            setStarting(null);
            await launch(starting.id, () => startTask(starting.id, spec));
          }}
        />
      ) : null}
      {startingEpic ? (
        <StartEpicDialog
          projectId={startingEpic.epic.projectId}
          epic={startingEpic.epic}
          initialPrompt={startingEpic.prompt}
          onClose={() => setStartingEpic(null)}
          onLaunch={async (spec) => {
            setStartingEpic(null);
            await launch(startingEpic.epic.id, () => startEpic(startingEpic.epic.id, spec));
          }}
        />
      ) : null}
    </>
  );
  return { error, setError, scopeFor, dialogs };
}

function StartEpicDialog({
  projectId,
  epic,
  initialPrompt,
  onClose,
  onLaunch,
}: {
  projectId: string;
  epic: Epic;
  initialPrompt: string;
  onClose: () => void;
  onLaunch: (spec: SessionDefaults & { singleSession: boolean }) => Promise<void>;
}) {
  const [singleSession, setSingleSession] = useState(false);
  const promptFor = useCallback(() => epicPrompt(epic, singleSession), [epic, singleSession]);
  return (
    <LaunchSessionDialog
      title={`Traiter l'epic : ${epic.title.slice(0, 80)}`}
      projectId={projectId}
      epicId={epic.id}
      initialPrompt={initialPrompt}
      promptFor={promptFor}
      onClose={onClose}
      onLaunch={(spec) => onLaunch({ ...spec, singleSession })}
    >
      <label className="task-command-check">
        <input type="checkbox" checked={singleSession} onChange={(event) => setSingleSession(event.target.checked)} />
        <span>
          Même session LLM pour tout l’epic — conserve la même conversation d’une étape à l’autre (l’éventuelle étape de
          review reste dans une session dédiée).
        </span>
      </label>
    </LaunchSessionDialog>
  );
}
