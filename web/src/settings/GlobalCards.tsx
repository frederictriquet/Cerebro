import { useEffect, useState } from 'react';
import { ExtensionsDialog } from '../ExtensionsDialog.tsx';
import { errorMessage } from '../format.ts';
import { ModeChoiceGroup } from '../ModeChoiceGroup.tsx';
import { useStore, type ProjectPatch } from '../store.tsx';
import { SaveError } from './controls.tsx';
import {
  AUTOMATION_ANALYSIS_HINT,
  AUTOMATION_LAUNCH_HINT,
  AUTOMATION_LAUNCH_OPTIONS,
  AUTOMATION_ON_CREATE_LABEL,
  AUTOMATION_ON_DEPENDENCY_DONE_LABEL,
  AUTOMATION_ON_DESCRIPTION_CHANGE_LABEL,
  AUTOMATION_SPLIT_HINT,
  AUTOMATION_THRESHOLD_ARIA_LABEL,
  AUTOMATION_THRESHOLD_HINT,
  AUTOMATION_THRESHOLD_MESSAGE,
  AUTOMATION_THRESHOLD_UNIT,
  AUTO_PUSH_LABEL,
  AUTO_PUSH_TITLE,
  COMMIT_MESSAGE_HINT,
  COMMIT_STRATEGY_HINT,
  COMMIT_STRATEGY_OPTIONS,
  formatThreshold,
  parseThreshold,
  RESOLUTION_MODE_LABEL,
  RESOLUTION_PLAN_WARNING,
  SESSIONS_MODE_LABEL,
  SESSION_PROMPT_HINT,
  WORKSPACE_MODE_HINT,
  workspaceModeOptions,
} from './general.ts';
import {
  GlobalChoice,
  GlobalLlm,
  GlobalNumberSetting,
  GlobalSetting,
  GlobalText,
  GlobalToggle,
  MixedNote,
  useGlobalDraft,
  useGlobalSave,
} from './global-controls.tsx';
import {
  commonExtension,
  commonLlm,
  commonMode,
  commonToggle,
  commonValue,
  extensionIdsFor,
  isSharedValue,
  MIXED,
  NONE,
  type CommonValue,
  type ToggleState,
} from './global-model.ts';
import {
  DEFAULT_WINDOW,
  globalWindowHint,
  isClock,
  parseWhole,
  PLANNING_CLOCK_MESSAGE,
  PLANNING_NOTIFY_FAILURE_LABEL,
  PLANNING_NOTIFY_FAILURE_TITLE,
  PLANNING_PARALLEL_ARIA_LABEL,
  PLANNING_PARALLEL_HINT,
  PLANNING_PARALLEL_UNIT,
  PLANNING_PROPOSE_QUOTA_LABEL,
  PLANNING_PROPOSE_QUOTA_TITLE,
  PLANNING_WINDOW_END_LABEL,
  PLANNING_WINDOW_OPTIONS,
  PLANNING_WINDOW_START_LABEL,
  SESSION_CAP_MESSAGE,
  type PlanningWindowChoice,
} from './planning.ts';
import {
  ExtensionItemBody,
  EXTENSIONS_EMPTY_HINT,
  EXTENSIONS_LIST_ERROR,
  extensionsCatalogLabel,
} from './ProjectExtensions.tsx';
import { MAX_SESSION_CAP } from '../../../shared/scheduler.ts';
import type { Extension, ModeChoice, Project } from '../../../shared/types.ts';

// [SPEC-UI-9] The six cards of the global project settings panel (scope « Tous »): each card reads the value shared
// across every project of the machine (paused projects included), shows nothing selected with « valeurs différentes
// selon les projets » when projects disagree, validates fields locally before any request, and writes immediately to
// every project.

const GLOBAL_WORKSPACE_MODE_OPTIONS = workspaceModeOptions();

export interface GlobalCardProps {
  projects?: readonly Project[];
}

function useCardProjects(given?: readonly Project[]): readonly Project[] {
  const { projects } = useStore();
  return given ?? projects;
}

function GlobalModeTuning({
  label,
  mode,
  toPatch,
}: {
  label: string;
  mode: CommonValue<ModeChoice>;
  toPatch: (mode: ModeChoice, project: Project) => ProjectPatch;
}) {
  const { run, busy, error } = useGlobalSave();
  const shared = isSharedValue(mode);
  return (
    <div className="tuning">
      <span className="field-label">Mode</span>
      <ModeChoiceGroup
        label={label}
        value={shared ? mode : null}
        disabled={busy}
        onChange={(next) => {
          if (!shared || next !== mode) void run((project) => toPatch(next, project));
        }}
      />
      <MixedNote mixed={mode === MIXED} />
      <SaveError message={error} />
    </div>
  );
}

export function GlobalSessionsCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  return (
    <>
      <GlobalLlm
        value={commonLlm(projects, (project) => project.sessionDefaults)}
        toPatch={(selection) => ({ sessionDefaults: selection })}
      >
        <GlobalModeTuning
          label={SESSIONS_MODE_LABEL}
          mode={commonMode(projects, (project) => project.sessionDefaults.mode)}
          toPatch={(mode) => ({ sessionDefaults: { mode } })}
        />
      </GlobalLlm>
      <GlobalText
        label="Prompt"
        stored={commonValue(projects, (project) => project.sessionDefaults.prompt)}
        rows={3}
        hint={SESSION_PROMPT_HINT}
        toPatch={(prompt) => ({ sessionDefaults: { prompt } })}
      />
      <GlobalChoice
        label="Dossier"
        hint={WORKSPACE_MODE_HINT}
        value={commonValue(projects, (project) => project.workspaceMode)}
        options={GLOBAL_WORKSPACE_MODE_OPTIONS}
        toPatch={(workspaceMode) => ({ workspaceMode })}
      />
    </>
  );
}

export function GlobalCommitCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  return (
    <>
      <GlobalChoice
        label="Découpage"
        hint={COMMIT_STRATEGY_HINT}
        value={commonValue(projects, (project) => project.commitSettings.strategy)}
        options={COMMIT_STRATEGY_OPTIONS}
        toPatch={(strategy) => ({ commitSettings: { strategy } })}
      />
      <GlobalLlm
        label="Message"
        hint={COMMIT_MESSAGE_HINT}
        value={commonLlm(projects, (project) => project.commitSettings)}
        toPatch={(selection) => ({ commitSettings: selection })}
      />
      <GlobalToggle
        field="Push"
        label={AUTO_PUSH_LABEL}
        title={AUTO_PUSH_TITLE}
        checked={commonToggle(projects, (project) => project.autoPush)}
        toPatch={(autoPush) => ({ autoPush })}
      />
    </>
  );
}

export function GlobalResolutionCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  const mode = commonMode(projects, (project) => project.resolutionSettings.mode);
  return (
    <>
      <GlobalLlm
        value={commonLlm(projects, (project) => project.resolutionSettings)}
        toPatch={(selection) => ({ resolutionSettings: selection })}
      >
        <GlobalModeTuning
          label={RESOLUTION_MODE_LABEL}
          mode={mode}
          toPatch={(next) => ({ resolutionSettings: { mode: next } })}
        />
      </GlobalLlm>
      {mode === 'plan' ? <p className="settings-warning">{RESOLUTION_PLAN_WARNING}</p> : null}
    </>
  );
}

/** One hour of the global planning window, validated locally and saved to every project when the field is left. */
function GlobalHourSetting({ stored, end }: { stored: CommonValue<string>; end: boolean }) {
  const { run, busy, error, setError } = useGlobalSave();
  const { draft, setDraft, leave } = useGlobalDraft(stored);
  return (
    <>
      <label className="window-hour">
        {end ? 'à' : 'de'}
        <input
          type="time"
          aria-label={end ? PLANNING_WINDOW_END_LABEL : PLANNING_WINDOW_START_LABEL}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() =>
            leave(async (text) => {
              if (!isClock(text)) {
                setError(PLANNING_CLOCK_MESSAGE);
                return false;
              }
              return run((project) => {
                const base = project.planningSettings.window ?? DEFAULT_WINDOW;
                return { planningSettings: { window: end ? { ...base, end: text } : { ...base, start: text } } };
              });
            })
          }
        />
      </label>
      <SaveError message={error} />
    </>
  );
}

export function GlobalPlanningCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  const windowChoice = commonValue<Project, PlanningWindowChoice>(projects, (project) =>
    project.planningSettings.window === null ? 'all-day' : 'window',
  );
  const windowValue = commonValue(projects, (project) => project.planningSettings.window);
  const start =
    windowChoice === 'window'
      ? commonValue(projects, (project) => (project.planningSettings.window ?? DEFAULT_WINDOW).start)
      : NONE;
  const end =
    windowChoice === 'window'
      ? commonValue(projects, (project) => (project.planningSettings.window ?? DEFAULT_WINDOW).end)
      : NONE;
  const parallel = commonValue(projects, (project) => project.planningSettings.parallel);
  const parallelStored: CommonValue<string> = isSharedValue(parallel) ? String(parallel) : parallel;
  return (
    <>
      <GlobalChoice
        label="Fenêtre"
        hint={globalWindowHint(windowValue, windowChoice)}
        value={windowChoice}
        options={PLANNING_WINDOW_OPTIONS}
        toPatch={(choice) => ({ planningSettings: { window: choice === 'all-day' ? null : DEFAULT_WINDOW } })}
      />
      {windowChoice === 'window' ? (
        <div className="window-hours">
          <GlobalHourSetting stored={start} end={false} />
          <GlobalHourSetting stored={end} end />
          <MixedNote mixed={start === MIXED || end === MIXED} />
        </div>
      ) : null}
      <GlobalNumberSetting
        label="Parallèle"
        ariaLabel={PLANNING_PARALLEL_ARIA_LABEL}
        inputMode="numeric"
        unit={PLANNING_PARALLEL_UNIT}
        hint={PLANNING_PARALLEL_HINT}
        stored={parallelStored}
        parse={(text) => parseWhole(text, MAX_SESSION_CAP)}
        message={SESSION_CAP_MESSAGE}
        toPatch={(next) => ({ planningSettings: { parallel: next } })}
      />
      <GlobalSetting label="Échec" error={null}>
        <GlobalToggle
          label={PLANNING_NOTIFY_FAILURE_LABEL}
          title={PLANNING_NOTIFY_FAILURE_TITLE}
          checked={commonToggle(projects, (project) => project.planningSettings.notifyOnFailure)}
          toPatch={(notifyOnFailure) => ({ planningSettings: { notifyOnFailure } })}
        />
        <GlobalToggle
          label={PLANNING_PROPOSE_QUOTA_LABEL}
          title={PLANNING_PROPOSE_QUOTA_TITLE}
          checked={commonToggle(projects, (project) => project.planningSettings.proposeSessionOnQuota)}
          toPatch={(proposeSessionOnQuota) => ({ planningSettings: { proposeSessionOnQuota } })}
        />
      </GlobalSetting>
    </>
  );
}

export function GlobalAutomationCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  const threshold = commonValue(projects, (project) => project.automationSettings.threshold);
  const thresholdStored: CommonValue<string> = isSharedValue(threshold) ? formatThreshold(threshold) : threshold;
  return (
    <>
      <GlobalSetting label="Analyse" hint={AUTOMATION_ANALYSIS_HINT} error={null}>
        <GlobalToggle
          label={AUTOMATION_ON_CREATE_LABEL}
          checked={commonToggle(projects, (project) => project.automationSettings.analysis.onCreate)}
          toPatch={(onCreate) => ({ automationSettings: { analysis: { onCreate } } })}
        />
        <GlobalToggle
          label={AUTOMATION_ON_DEPENDENCY_DONE_LABEL}
          checked={commonToggle(projects, (project) => project.automationSettings.analysis.onDependencyDone)}
          toPatch={(onDependencyDone) => ({ automationSettings: { analysis: { onDependencyDone } } })}
        />
        <GlobalToggle
          label={AUTOMATION_ON_DESCRIPTION_CHANGE_LABEL}
          checked={commonToggle(projects, (project) => project.automationSettings.analysis.onDescriptionChange)}
          toPatch={(onDescriptionChange) => ({ automationSettings: { analysis: { onDescriptionChange } } })}
        />
      </GlobalSetting>
      <GlobalLlm
        label="Découpage"
        hint={AUTOMATION_SPLIT_HINT}
        value={commonLlm(projects, (project) => project.automationSettings.split)}
        toPatch={(selection) => ({ automationSettings: { split: selection } })}
      />
      <GlobalNumberSetting
        label="Seuil"
        ariaLabel={AUTOMATION_THRESHOLD_ARIA_LABEL}
        unit={AUTOMATION_THRESHOLD_UNIT}
        hint={AUTOMATION_THRESHOLD_HINT}
        stored={thresholdStored}
        parse={parseThreshold}
        message={AUTOMATION_THRESHOLD_MESSAGE}
        toPatch={(next) => ({ automationSettings: { threshold: next } })}
      />
      <GlobalChoice
        label="Lancement"
        hint={AUTOMATION_LAUNCH_HINT}
        value={commonValue(projects, (project) => project.automationSettings.launch)}
        options={AUTOMATION_LAUNCH_OPTIONS}
        toPatch={(launch) => ({ automationSettings: { launch } })}
      />
    </>
  );
}

function GlobalExtensionRow({ ext, state }: { ext: Extension; state: ToggleState }) {
  const { run, busy, error } = useGlobalSave();
  return (
    <div className="project-extension-item">
      <label className="project-extension-toggle">
        <input
          type="checkbox"
          checked={state === true}
          disabled={busy}
          onChange={(event) => {
            // Read now: the patches are computed later, once React has put the box back to its stored state.
            const next = event.target.checked;
            void run((project) => ({ extensionIds: extensionIdsFor(project, ext.id, next) }));
          }}
        />
        <ExtensionItemBody ext={ext} />
      </label>
      <MixedNote mixed={state === MIXED} />
      <SaveError message={error} />
    </div>
  );
}

export function GlobalExtensionsCard({ projects: given }: GlobalCardProps = {}) {
  const projects = useCardProjects(given);
  const { extensions, refreshExtensions } = useStore();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    void refreshExtensions?.().then(
      () => setListError(null),
      (cause: unknown) => setListError(errorMessage(cause, EXTENSIONS_LIST_ERROR)),
    );
  }, [refreshExtensions]);

  return (
    <div className="project-extensions">
      {extensions.length === 0 ? (
        <p className="empty-hint">{EXTENSIONS_EMPTY_HINT}</p>
      ) : (
        <div className="project-extensions-list">
          {extensions.map((ext) => (
            <GlobalExtensionRow key={ext.id} ext={ext} state={commonExtension(projects, ext.id)} />
          ))}
        </div>
      )}
      <SaveError message={listError} />
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => setCatalogOpen(true)}>
          {extensionsCatalogLabel(extensions.length === 0)}
        </button>
      </div>
      {catalogOpen ? <ExtensionsDialog onClose={() => setCatalogOpen(false)} /> : null}
    </div>
  );
}
