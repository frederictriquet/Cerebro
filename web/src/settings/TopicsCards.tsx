import type { ReactNode } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { LlmSelector } from '../LlmSelector.tsx';
import { useStore } from '../store.tsx';
import { useTopicSettings, type TopicSettingsState } from '../topics/useTopicSettings.ts';
import { MAX_KEEP_DAYS, CLASSIFIED_SOURCES } from '../../../shared/topics.ts';
import type { Project } from '../../../shared/types.ts';
import { NumberSetting, ProjectToggle, SaveError, Setting } from './controls.tsx';
import {
  BOUNDED_MESSAGE,
  formatScore,
  holdLine,
  parseBounded,
  parseScoreText,
  PROJECT_SOURCE_LABELS,
  SCORE_MESSAGE,
  withSource,
} from './topics-settings.ts';
import { useDraft, useProjectSave } from './use-autosave.ts';

// [SPEC-TP-8] Projet › Topics du projet (what a new topic of the project starts with) and Machine › Topics de la
// machine (`topics.json`: the rules, the batches, the agent, the creation and the archiving).

const UNAVAILABLE = 'Les topics ne sont pas disponibles sur cette machine : sa version de Cerebro est plus ancienne.';

/** The settings of the machine are being read, could not be read, or the machine has no topics. */
function NotReady({ state, reading }: { state: TopicSettingsState; reading: string }): ReactNode {
  if (state.missing) return <p className="hint">{UNAVAILABLE}</p>;
  return (
    <>
      <p className={state.failure === null ? 'hint' : 'form-error'} role={state.failure === null ? undefined : 'alert'}>
        {state.failure ?? reading}
      </p>
      {state.failure === null ? null : (
        <div className="row-actions">
          <button type="button" className="btn" onClick={state.reload}>
            Réessayer
          </button>
        </div>
      )}
    </>
  );
}

/** A whole number or a score typed in a field of the project, saved when the field is left. */
function ProjectNumber({
  project,
  label,
  field,
  hint,
  unit,
  stored,
  parse,
  message,
  toPatch,
}: {
  project: Project;
  label: string;
  field: string;
  hint: string;
  unit?: string;
  stored: string;
  parse: (text: string) => number | null;
  message: string;
  toPatch: (value: number) => Parameters<ReturnType<typeof useProjectSave>['run']>[0];
}) {
  const { run, busy, error, setError } = useProjectSave(project.id);
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <Setting label={label} hint={hint} unit={unit} error={error}>
      <input
        className="threshold-field"
        aria-label={label}
        data-field={field}
        inputMode="decimal"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            const value = parse(text);
            if (value === null) {
              setError(message);
              return false;
            }
            return run(toPatch(value));
          })
        }
      />
    </Setting>
  );
}

export function TopicsProjectCard({ project }: { project: Project }) {
  const machine = useTopicSettings();
  if (machine.missing) return <p className="hint">{UNAVAILABLE}</p>;
  const settings = project.topicSettings;
  return (
    <>
      <Setting
        label="Sources"
        hint="Sources d’un nouveau topic : ce qu’il accepte du classement ; chaque topic peut ensuite changer ses sources."
        error={null}
      >
        {CLASSIFIED_SOURCES.map((source) => (
          <ProjectToggle
            key={source}
            projectId={project.id}
            label={PROJECT_SOURCE_LABELS[source]}
            checked={settings.sources.includes(source)}
            toPatch={(on) => ({ topicSettings: { sources: withSource(settings.sources, source, on) } })}
          />
        ))}
      </Setting>
      <ProjectNumber
        project={project}
        label="Seuil"
        field="threshold"
        unit="de 0 à 1"
        hint="Score minimal pour qu’un lot rattache un élément à un nouveau topic du projet ; en dessous, l’élément reste « À classer »."
        stored={formatScore(settings.threshold)}
        parse={parseScoreText}
        message={SCORE_MESSAGE}
        toPatch={(threshold) => ({ topicSettings: { threshold } })}
      />
      <ProjectNumber
        project={project}
        label="Conservation « À classer »"
        field="keepUnclassifiedDays"
        unit="j"
        hint="Jours pendant lesquels un élément « À classer » du projet est gardé, puis supprimé."
        stored={String(settings.keepUnclassifiedDays)}
        parse={(text) => parseBounded(text, 1, MAX_KEEP_DAYS)}
        message={BOUNDED_MESSAGE(1, MAX_KEEP_DAYS, 'de jours')}
        toPatch={(keepUnclassifiedDays) => ({ topicSettings: { keepUnclassifiedDays } })}
      />
      <ProjectToggle
        projectId={project.id}
        field="Injection"
        label="nouveautés au début du tour des sessions abonnées"
        title="Les nouveautés d’un topic s’ajoutent au début du message de chaque tour d’une session abonnée"
        checked={settings.injectNews}
        toPatch={(injectNews) => ({ topicSettings: { injectNews } })}
      />
    </>
  );
}

type Save = TopicSettingsState['save'];
type MachinePatch = Parameters<Save>[0];

/** A box of the machine card, saved at the click. */
function MachineToggle({
  label,
  title,
  checked,
  save,
}: {
  label: string;
  title: string;
  checked: boolean;
  save: (checked: boolean) => Promise<unknown>;
}) {
  const { run, busy, error } = useAsyncAction(save, { fallback: 'Enregistrement impossible' });
  return (
    <>
      <label className="slack-toggle" title={title}>
        <input type="checkbox" checked={checked} disabled={busy} onChange={(event) => void run(event.target.checked)} />
        {label}
      </label>
      <SaveError message={error} />
    </>
  );
}

function MachineChoice({
  label,
  hint,
  value,
  options,
  save,
}: {
  label: string;
  hint: string;
  value: string;
  options: { value: string; label: string; title?: string }[];
  save: (value: string) => Promise<unknown>;
}) {
  const { run, busy, error } = useAsyncAction(save, { fallback: 'Enregistrement impossible' });
  return (
    <Setting label={label} hint={hint} stacked error={error}>
      <ChoiceGroup
        compact
        label={label}
        value={value}
        options={options}
        disabled={busy}
        onChange={(next) => {
          if (next !== value) void run(next);
        }}
      />
    </Setting>
  );
}

function MachineLlm({ view, save }: { view: NonNullable<TopicSettingsState['view']>; save: Save }) {
  const { agents } = useStore();
  const { run, busy, error } = useAsyncAction(save, { fallback: 'Enregistrement impossible' });
  const { agent, model, effort } = view.settings;
  return (
    <div className="setting-group">
      <h4 className="settings-sub">Agent et modèle</h4>
      <LlmSelector
        agents={agents}
        value={{ agent, model, effort }}
        disabled={busy}
        onChange={(selection) => void run({ agent: selection.agent, model: selection.model, effort: selection.effort })}
      />
      <p className="hint">
        Un lot ou une synthèse n’a ni outil ni mémoire : l’agent reçoit les éléments et les topics, rien d’autre.
      </p>
      <SaveError message={error} />
    </div>
  );
}

/**
 * [SPEC-TP-8] The line of the batches: the switch « Lots retenus » (lifting or putting back the hold is written in
 * `topics.json` at the click and asks nothing), then why they are held and what waits. A write that is refused, as
 * for a file that cannot be read, is told under the line.
 */
function HoldRow({ state, view }: { state: TopicSettingsState; view: NonNullable<TopicSettingsState['view']> }) {
  const line = holdLine(view);
  const { run, busy, error } = useAsyncAction((held: boolean) => state.save({ held }), {
    fallback: 'Enregistrement impossible',
  });
  return (
    <div className="setting topics-hold" data-held={line.held ? 'true' : 'false'}>
      <span className="field-label">{line.label}</span>
      <div className="setting-control">
        <label
          className="slack-toggle"
          title="Retenir les lots et les synthèses : rien n’est envoyé à un agent, la collecte et les règles continuent"
        >
          <input
            type="checkbox"
            checked={view.held}
            disabled={busy}
            onChange={(event) => void run(event.target.checked)}
          />
          Lots retenus
        </label>
        {line.cause === null ? null : (
          <p
            className={view.error === null ? 'settings-warning' : 'form-error'}
            role={view.error === null ? undefined : 'alert'}
          >
            {line.cause}
          </p>
        )}
        <p className="hint">{line.pending}</p>
        {state.failure === null ? null : (
          <p className="form-error" role="alert">
            {state.failure} : les valeurs affichées sont celles de la dernière lecture.
          </p>
        )}
        <SaveError message={error} />
      </div>
    </div>
  );
}

export function TopicsMachineCard() {
  const state = useTopicSettings();
  const { view, save } = state;
  if (state.missing || view === null) return <NotReady state={state} reading="Lecture des réglages des topics…" />;
  const patch = (change: MachinePatch) => save(change);
  const { settings } = view;
  return (
    <>
      <HoldRow state={state} view={view} />
      <Setting label="Collecte" error={null}>
        <span className="unit">
          Slack au rythme de la carte Slack, pipelines suivis toutes les 30 s, prompts et fins de tour dès qu’ils
          arrivent.
        </span>
      </Setting>
      <Setting label="Par règle" hint="Rattacher au topic sans passer par un lot." error={null}>
        <MachineToggle
          label="réponse dans un fil rattaché"
          title="Une réponse dans un fil qu’un topic suit rejoint le topic sans passer par un lot"
          checked={settings.ruleThread}
          save={(ruleThread) => patch({ ruleThread })}
        />
        <MachineToggle
          label="pipeline d’une branche liée"
          title="La fin d’un pipeline sur une branche qu’un topic suit rejoint le topic sans passer par un lot"
          checked={settings.ruleBranch}
          save={(ruleBranch) => patch({ ruleBranch })}
        />
      </Setting>
      <NumberSetting
        label="Lots"
        field="batchMinutes"
        unit="min"
        hint="Minutes entre deux lots de classement."
        stored={String(settings.batchMinutes)}
        parse={(text) => parseBounded(text, 1, 60)}
        message={BOUNDED_MESSAGE(1, 60, 'de minutes')}
        save={(batchMinutes) => patch({ batchMinutes })}
      />
      <MachineLlm view={view} save={save} />
      <MachineChoice
        label="Création"
        hint="Proposer : le topic attend ta décision dans « À classer ». Créer seule : le topic est créé dès que le score atteint le seuil ci-dessous."
        value={settings.createAlone ? 'alone' : 'propose'}
        options={[
          { value: 'propose', label: 'proposer' },
          { value: 'alone', label: 'créer seule' },
        ]}
        save={(choice) => patch({ createAlone: choice === 'alone' })}
      />
      {settings.createAlone ? (
        <NumberSetting
          label="Score de création"
          field="createScore"
          unit="de 0 à 1"
          hint="Un topic est créé sans attendre à partir de ce score. Un nombre de 0 à 1."
          stored={formatScore(settings.createScore)}
          parse={parseScoreText}
          message={SCORE_MESSAGE}
          save={(createScore) => patch({ createScore })}
        />
      ) : null}
      <NumberSetting
        label="Proposition dès"
        field="proposeItems"
        unit="éléments"
        hint="Éléments à classer nécessaires pour proposer un topic."
        stored={String(settings.proposeItems)}
        parse={(text) => parseBounded(text, 1, 20)}
        message={BOUNDED_MESSAGE(1, 20, 'd’éléments')}
        save={(proposeItems) => patch({ proposeItems })}
      />
      <NumberSetting
        label="Venant d’au moins"
        field="proposeSources"
        unit="fils ou sources"
        hint="Fils ou sources différents dont ces éléments doivent venir."
        stored={String(settings.proposeSources)}
        parse={(text) => parseBounded(text, 1, 10)}
        message={BOUNDED_MESSAGE(1, 10, 'de fils ou sources')}
        save={(proposeSources) => patch({ proposeSources })}
      />
      <NumberSetting
        label="Archivage"
        field="archiveDays"
        unit="j"
        hint="Jours sans contribution après lesquels un topic est archivé : il reste consultable, ses sources s’arrêtent."
        stored={String(settings.archiveDays)}
        parse={(text) => parseBounded(text, 1, 365)}
        message={BOUNDED_MESSAGE(1, 365, 'de jours')}
        save={(archiveDays) => patch({ archiveDays })}
      />
    </>
  );
}
