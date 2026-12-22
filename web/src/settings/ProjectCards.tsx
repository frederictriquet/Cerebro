import { useState, type FormEvent } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { CouncilSettingsDialog } from '../CouncilSettingsDialog.tsx';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { ModeChoiceGroup } from '../ModeChoiceGroup.tsx';
import { PathInput } from '../PathInput.tsx';
import { PersonasDialog } from '../PersonasDialog.tsx';
import { go } from '../route.ts';
import { useStore, type ProjectPatch } from '../store.tsx';
import { WorkspaceModeControl } from '../WorkspaceModeControl.tsx';
import { ProjectChoice, ProjectLlm, ProjectText, ProjectToggle, SaveError, Setting } from './controls.tsx';
import {
  formatThreshold,
  identityChange,
  NO_COLOR_FIELD,
  parseRegenerablePaths,
  parseThreshold,
  PROJECT_COLORS,
  regenerablePathsText,
} from './general.ts';
import { useDraft, useProjectAction, useProjectSave } from './use-autosave.ts';
import { neverAnalyzedOpenTasks } from '../../../shared/analysis.ts';
import { normalizeMode, type Mode, type ModeChoice, type Project } from '../../../shared/types.ts';

// [SPEC-UI-9] The cards of the project column. Each control saves by itself, except the name and the folder.

/** Name and folder keep their « Enregistrer »: « Parcourir » rewrites the field at every folder it crosses. */
function ProjectIdentity({ project }: { project: Project }) {
  const { run, busy, error, setError } = useProjectSave(project.id);
  const [name, setName] = useState(project.name);
  const [path, setPath] = useState(project.path);
  const [seen, setSeen] = useState({ name: project.name, path: project.path });
  // After a save the form shows what the server kept: it expands and normalizes the folder.
  if (seen.name !== project.name || seen.path !== project.path) {
    setSeen({ name: project.name, path: project.path });
    setName(project.name);
    setPath(project.path);
  }
  const change = identityChange(project, name, path);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (change.kind === 'invalid') setError(change.message);
    else if (change.kind === 'patch') void run(change.patch);
  };
  return (
    <form className="setting edit-project" onSubmit={submit}>
      <label>
        Nom
        <input required value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        Dossier
        <PathInput required value={path} onChange={setPath} />
      </label>
      <div className="row-actions">
        <button type="submit" className="btn primary" disabled={busy || change.kind === 'unchanged'}>
          Enregistrer
        </button>
      </div>
      <SaveError message={error} />
    </form>
  );
}

function ProjectColor({ project }: { project: Project }) {
  const { run, busy, error } = useProjectSave(project.id);
  const { draft, setDraft, leave } = useDraft(project.color ?? NO_COLOR_FIELD);
  return (
    <Setting label="Couleur" error={error}>
      <div className="color-swatches">
        {PROJECT_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            className={project.color === swatch ? 'color-swatch selected' : 'color-swatch'}
            style={{ background: swatch }}
            title={swatch}
            aria-label={`Couleur ${swatch}`}
            disabled={busy}
            onClick={() => void run({ color: swatch })}
          />
        ))}
        <input
          type="color"
          className="color-custom"
          title="Couleur personnalisée"
          aria-label="Couleur personnalisée"
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => leave((color) => run({ color }))}
        />
        <button
          type="button"
          className={project.color === null ? 'color-swatch none selected' : 'color-swatch none'}
          title="Aucune couleur"
          aria-label="Aucune couleur"
          disabled={busy}
          onClick={() => void run({ color: null })}
        />
      </div>
    </Setting>
  );
}

function PinSetting({ project }: { project: Project }) {
  const { setProjectPinned } = useStore();
  const { run, busy, error } = useProjectAction(
    project.id,
    (pinned: boolean) => setProjectPinned(project.id, pinned),
    'Modification de l’épingle impossible',
  );
  return (
    <>
      <label
        className="slack-toggle"
        title="Basculer sur la machine du projet depuis le sélecteur ouvre ce projet. Remplace l’épingle actuelle de la machine."
      >
        <input
          type="checkbox"
          checked={project.pinned}
          disabled={busy}
          onChange={(event) => void run(event.target.checked)}
        />
        épinglé
      </label>
      <SaveError message={error} />
    </>
  );
}

function PauseSetting({ project }: { project: Project }) {
  const { setProjectPaused } = useStore();
  const { run, busy, error } = useProjectAction(
    project.id,
    (paused: boolean) => setProjectPaused(project.id, paused),
    'Modification de la mise en pause impossible',
  );
  return (
    <>
      <label
        className="slack-toggle"
        title="Retire le projet des onglets actifs et coupe le git fetch automatique ; la mise en pause ramène à l’accueil."
      >
        <input
          type="checkbox"
          checked={project.paused}
          disabled={busy}
          onChange={(event) => {
            const paused = event.target.checked;
            void run(paused).then((ok) => {
              if (ok && paused) go('#/');
            });
          }}
        />
        en pause
      </label>
      <SaveError message={error} />
    </>
  );
}

export function GeneralCard({ project, onOpenCode }: { project: Project; onOpenCode: () => void }) {
  return (
    <>
      <ProjectIdentity project={project} />
      <ProjectColor project={project} />
      <Setting
        label="Onglet"
        hint="Épinglé : projet ouvert en basculant sur cette machine depuis le sélecteur, un seul par machine. En pause : masqué des onglets actifs et exclu du git fetch périodique."
        error={null}
      >
        <PinSetting project={project} />
        <PauseSetting project={project} />
      </Setting>
      <div className="row-actions indent">
        <button type="button" className="btn" onClick={onOpenCode} title="Ouvrir le projet dans VS Code">
          VS Code
        </button>
      </div>
    </>
  );
}

function ModeTuning({
  label,
  mode,
  projectId,
  toPatch,
}: {
  label: string;
  mode: Mode;
  projectId: string;
  toPatch: (mode: ModeChoice) => ProjectPatch;
}) {
  const { run, busy, error } = useProjectSave(projectId);
  return (
    <div className="tuning">
      <span className="field-label">Mode</span>
      <ModeChoiceGroup label={label} value={mode} disabled={busy} onChange={(next) => void run(toPatch(next))} />
      <SaveError message={error} />
    </div>
  );
}

export function SessionsCard({ project }: { project: Project }) {
  const defaults = project.sessionDefaults;
  return (
    <>
      <ProjectLlm projectId={project.id} value={defaults} toPatch={(selection) => ({ sessionDefaults: selection })}>
        <ModeTuning
          label="Mode des sessions"
          mode={defaults.mode}
          projectId={project.id}
          toPatch={(mode) => ({ sessionDefaults: { mode } })}
        />
      </ProjectLlm>
      <ProjectText
        projectId={project.id}
        label="Prompt"
        stored={defaults.prompt}
        rows={3}
        hint="Texte proposé au départ dans « Nouvelle session »."
        toPatch={(prompt) => ({ sessionDefaults: { prompt } })}
      />
      <Setting label="Dossier" stacked error={null}>
        <WorkspaceModeControl project={project} />
      </Setting>
      <p className="hint">
        Le formulaire « Nouvelle session » enregistre ses choix ici à chaque clic : les deux écrans partagent ces
        valeurs.
      </p>
    </>
  );
}

export function CommitCard({ project }: { project: Project }) {
  return (
    <>
      <ProjectChoice
        projectId={project.id}
        label="Découpage"
        hint="Appliqué par « Commit… » dans l’espace Git."
        value={project.commitSettings.strategy}
        options={[
          { value: 'single', label: 'un seul commit', title: 'Créer un seul commit' },
          { value: 'atomic', label: 'un par intention', title: 'Créer un commit par intention' },
        ]}
        toPatch={(strategy) => ({ commitSettings: { strategy } })}
      />
      <ProjectLlm
        projectId={project.id}
        label="Message"
        hint="L’agent, le modèle et l’effort qui préparent les messages des commits."
        value={project.commitSettings}
        toPatch={(selection) => ({ commitSettings: selection })}
      />
      <ProjectToggle
        projectId={project.id}
        field="Push"
        label="dès qu’un commit arrive sur la branche du dossier du projet"
        title="Pousse la branche du dossier du projet dès qu’un nouveau commit y apparaît, qu’il vienne de Cerebro, d’un agent ou d’un merge"
        checked={project.autoPush}
        toPatch={(autoPush) => ({ autoPush })}
      />
      <p className="hint">Ces réglages sont propres à ce projet et indépendants de ceux des sessions.</p>
    </>
  );
}

/** The confidence threshold, saved when the field is left; a text that is not a number from 0 to 1 is told, not sent. */
function ThresholdSetting({ project }: { project: Project }) {
  const { run, busy, error, setError } = useProjectSave(project.id);
  const stored = formatThreshold(project.automationSettings.threshold);
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <Setting
      label="Seuil"
      unit="de 0 à 1"
      hint="En dessous : la question « lancer seul ? » est posée dès l’analyse."
      error={error}
    >
      <input
        className="threshold-field"
        aria-label="Seuil de confiance"
        inputMode="decimal"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            const threshold = parseThreshold(text);
            if (threshold === null) {
              setError('Le seuil est un nombre de 0 à 1, par exemple 0,90');
              return false;
            }
            return run({ automationSettings: { threshold } });
          })
        }
      />
    </Setting>
  );
}

/** « Analyser les N tâches ouvertes jamais analysées » ([SPEC-PL-2]): nothing is analyzed back in time on its own. */
function AnalyzeOpenTasks({ project }: { project: Project }) {
  const { tasks, analyzeOpenTasks } = useStore();
  const waiting = neverAnalyzedOpenTasks(tasks, project.id).length;
  const { run, busy, error } = useProjectAction(project.id, () => analyzeOpenTasks(project.id), 'Analyse impossible');
  if (waiting === 0) return null;
  return (
    <div className="setting-group">
      <div className="row-actions indent">
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>
          {waiting === 1
            ? 'Analyser la tâche ouverte jamais analysée'
            : `Analyser les ${waiting} tâches ouvertes jamais analysées`}
        </button>
      </div>
      <p className="hint">Les tâches existantes ne sont analysées que sur votre demande, une à la fois.</p>
      <SaveError message={error} />
    </div>
  );
}

export function AutomationCard({ project }: { project: Project }) {
  const settings = project.automationSettings;
  return (
    <>
      <Setting label="Analyse" hint="Quand une tâche est analysée et découpée en sous-tâches." error={null}>
        <ProjectToggle
          projectId={project.id}
          label="à la création"
          checked={settings.analysis.onCreate}
          toPatch={(onCreate) => ({ automationSettings: { analysis: { onCreate } } })}
        />
        <ProjectToggle
          projectId={project.id}
          label="quand une dépendance se termine"
          checked={settings.analysis.onDependencyDone}
          toPatch={(onDependencyDone) => ({ automationSettings: { analysis: { onDependencyDone } } })}
        />
        <ProjectToggle
          projectId={project.id}
          label="quand sa description change"
          checked={settings.analysis.onDescriptionChange}
          toPatch={(onDescriptionChange) => ({ automationSettings: { analysis: { onDescriptionChange } } })}
        />
      </Setting>
      <ProjectLlm
        projectId={project.id}
        label="Découpage"
        hint="Sous-tâches et prérequis de chacune : l’agent, le modèle et l’effort qui analysent une tâche."
        value={settings.split}
        toPatch={(selection) => ({ automationSettings: { split: selection } })}
      />
      <ThresholdSetting project={project} />
      <ProjectChoice
        projectId={project.id}
        label="Lancement"
        stacked
        value={settings.launch}
        options={[
          { value: 'auto', label: 'automatique', title: 'Une tâche sûre part sans vous' },
          {
            value: 'validated',
            label: 'après ma validation',
            title: 'Chaque tâche demande votre accord avant de partir',
          },
        ]}
        toPatch={(launch) => ({ automationSettings: { launch } })}
      />
      <AnalyzeOpenTasks project={project} />
      <p className="hint">
        Une session par sous-tâche, à la suite, dans une copie isolée propre à la tâche. Les questions sont toutes
        posées dès l’analyse.
      </p>
    </>
  );
}

export function ResolutionCard({ project }: { project: Project }) {
  const resolution = project.resolutionSettings;
  return (
    <>
      <ProjectLlm
        projectId={project.id}
        value={resolution}
        toPatch={(selection) => ({ resolutionSettings: selection })}
      >
        <ModeTuning
          label="Mode de la session de résolution"
          mode={resolution.mode}
          projectId={project.id}
          toPatch={(mode) => ({ resolutionSettings: { mode } })}
        />
      </ProjectLlm>
      {normalizeMode(resolution.mode) === 'plan' ? (
        <p className="settings-warning">
          En mode plan, la session ne peut pas modifier les fichiers : elle proposera seulement la résolution.
        </p>
      ) : null}
      <p className="hint">
        Utilisé pour résoudre automatiquement les conflits lors d’un pull ou d’un push rebasé, ainsi que par « Résoudre
        avec l’IA » dans les copies de travail (séparation du contenu de départ et conflits de copie).
      </p>
    </>
  );
}

export function CopiesCard({ project }: { project: Project }) {
  return (
    <ProjectText
      projectId={project.id}
      label="Chemins régénérables"
      stored={regenerablePathsText(project.regenerablePaths)}
      rows={3}
      placeholder="web/dist"
      hint="Un chemin par ligne, relatif à la racine du projet : fichiers ignorés par Git qu’une compilation ou une installation recrée. Le retrait d’une copie, nettoyage automatique compris, les supprime sans demander."
      toPatch={(text) => ({ regenerablePaths: parseRegenerablePaths(text) })}
    />
  );
}

/** The project follows the global settings of the council or has its own; both windows are the current ones. */
export function CouncilCard({ project }: { project: Project }) {
  const [open, setOpen] = useState<'settings' | 'personas' | null>(null);
  const { run, busy, error } = useProjectSave(project.id);
  const own = project.councilSettings !== null;
  return (
    <>
      <p>{own ? 'Ce projet a ses propres réglages du council.' : 'Ce projet suit les réglages globaux du council.'}</p>
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => setOpen('settings')}>
          Réglages du council…
        </button>
        <button type="button" className="btn" onClick={() => setOpen('personas')}>
          Personas…
        </button>
        {own ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void run({ councilSettings: null })}>
            Revenir aux réglages globaux
          </button>
        ) : null}
      </div>
      <SaveError message={error} />
      {open === 'settings' ? (
        <CouncilSettingsDialog scope={{ projectId: project.id }} onClose={() => setOpen(null)} />
      ) : null}
      {open === 'personas' ? <PersonasDialog onClose={() => setOpen(null)} /> : null}
    </>
  );
}

export function DeleteCard({ project, hasProtectedSessions }: { project: Project; hasProtectedSessions: boolean }) {
  const { deleteProject } = useStore();
  const { run, error } = useAsyncAction(
    async () => {
      await deleteProject(project.id);
      go('#/');
    },
    { fallback: 'Suppression impossible' },
  );
  return (
    <>
      <p className="hint">Supprime le projet et ses conversations ; les worktrees restent dans l’inventaire global.</p>
      <div className="row-actions indent">
        <DelayedActionButton
          onAction={() => void run()}
          disabled={hasProtectedSessions}
          title={
            hasProtectedSessions
              ? 'Décochez la protection des sessions de ce projet avant de le supprimer.'
              : 'Supprime le projet et ses conversations ; les worktrees restent dans l’inventaire global'
          }
        >
          Supprimer
        </DelayedActionButton>
        {hasProtectedSessions ? (
          <span className="hint">Décochez la protection des sessions de ce projet avant de le supprimer.</span>
        ) : null}
      </div>
      <SaveError message={error} />
    </>
  );
}
