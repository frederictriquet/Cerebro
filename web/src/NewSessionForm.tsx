import { ActivityStatus } from './ActivityStatus.tsx';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { getClaudeAccounts, uploadProjectImage } from './api.ts';
import { AttachmentStrip, restoredAttachment, useAttachedField } from './attachments.tsx';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { ClaudeAccountChoice } from './ClaudeAccountChoice.tsx';
import { ExtensionLaunchPicker } from './ExtensionControls.tsx';
import { LlmSelector, llmChoices } from './LlmSelector.tsx';
import { readDraft, writeDraft } from './drafts.ts';
import { errorMessage, MODE_CHIP, MODE_DESCRIPTION, WORKSPACE_TARGET } from './format.ts';
import { ModeText } from './ModeIcon.tsx';
import { enqueueSave, settleSaves } from './settings/autosave.ts';
import { useStore } from './store.tsx';
import {
  DEFAULT_SESSION_DEFAULTS,
  MODE_CHOICES,
  normalizeMode,
  type Agent,
  type AgentInfo,
  type ClaudeAccountInfo,
  type Effort,
  type ModeChoice,
  type SessionDefaults,
  type SessionLaunchSpec,
} from '../../shared/types.ts';
import { isSubmitShortcut, SUBMIT_HINT } from './keys.ts';
import { Help } from './Help.tsx';

type LlmDefaults = Pick<SessionDefaults, 'agent' | 'model' | 'effort'> & { mode: ModeChoice };

// Réglages du projet ramenés au catalogue : à défaut de son agent, le premier disponible, sans modèle ni effort
// qu'il ne propose pas. null tant qu'aucun agent n'est disponible.
function resolveLlmDefaults(agents: AgentInfo[], defaults: LlmDefaults): LlmDefaults | null {
  const list = agents.filter((a) => a.available);
  const next = list.find((a) => a.agent === defaults.agent) ?? list[0];
  if (next === undefined) return null;
  const model =
    next.agent === defaults.agent && next.models.some((m) => m.value === defaults.model) ? defaults.model : null;
  const supported = model === null ? next.efforts : (next.models.find((m) => m.value === model)?.efforts ?? []);
  const effort =
    next.agent === defaults.agent && defaults.effort !== null && supported.includes(defaults.effort)
      ? defaults.effort
      : null;
  return { agent: next.agent, mode: defaults.mode, model, effort };
}

// [SPEC-UI-10] Agent, mode, modèle, effort et prompt d'une nouvelle session : fenêtre « + Session », et modales lancées
// depuis une sélection du terminal, une tâche du backlog ou une review.
export function NewSessionForm({
  projectId,
  draftKey,
  initialPrompt,
  promptFor,
  submitLabel,
  launchDisabled = false,
  autoFocus = false,
  className = '',
  extraChoices,
  onLaunch,
  onCancel,
}: {
  projectId: string;
  // Clé de brouillon : le prompt non lancé est conservé dans le navigateur. [SPEC UI web › Vue projet]
  draftKey?: string;
  initialPrompt?: string;
  // Prompt prérempli propre à l'agent choisi ; remplace initialPrompt tant que l'utilisateur ne l'a pas modifié.
  promptFor?: (agent: Agent) => string;
  submitLabel?: string;
  launchDisabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  // Choix ajoutés après les extensions (dossier de travail de la fenêtre « + Session »).
  extraChoices?: ReactNode;
  onLaunch: (spec: SessionLaunchSpec) => Promise<void>;
  onCancel?: () => void;
}) {
  const { agents, extensions, projects, updateProject } = useStore();
  const project = projects.find((p) => p.id === projectId);
  const projectExtensionIds = useMemo(() => project?.extensionIds ?? [], [project?.extensionIds]);
  const launchLabel = submitLabel ?? `Lancer ${WORKSPACE_TARGET[project?.workspaceMode ?? 'isolated']}`;
  const defaults = project?.sessionDefaults ?? DEFAULT_SESSION_DEFAULTS;
  const available = agents.filter((a) => a.available);
  const [agent, setAgent] = useState<Agent>(defaults.agent);
  const [mode, setMode] = useState<ModeChoice>(normalizeMode(defaults.mode));
  // null : default model of the agent, resolved as shown by LlmSelector and launched by parseTuning.
  const [model, setModel] = useState<string | null>(defaults.model);
  const [effort, setEffort] = useState<Effort | null>(defaults.effort);
  const [extensionIds, setExtensionIds] = useState<string[]>(projectExtensionIds);
  const [extensionsEdited, setExtensionsEdited] = useState(false);
  // Claude seulement, pour ce lancement : mode code coché par défaut ; Chrome n'a pas d'outils en mode code,
  // cocher l'un décoche l'autre. [SPEC UI web › Vue projet]
  const [codeMode, setCodeMode] = useState(true);
  const [chrome, setChrome] = useState(false);
  // [SPEC Comptes Claude › Jauges] « auto », « main » (compte principal) ou le nom d'un compte supplémentaire.
  const [claudeAccounts, setClaudeAccounts] = useState<ClaudeAccountInfo[]>([]);
  const [accountChoice, setAccountChoice] = useState('auto');
  const [draft] = useState(() => (draftKey === undefined ? null : readDraft(draftKey)));
  const [prompt, setPrompt] = useState(() => draft?.prompt ?? promptFor?.(agent) ?? initialPrompt ?? defaults.prompt);
  const [promptEdited, setPromptEdited] = useState(draft !== null);
  const generatedRef = useRef(prompt);
  const [draftError, setDraftError] = useState<string | null>(null);
  // The remembered choices (agent, model, effort, mode) and the remembered prompt are saved apart: a refusal shows next
  // to what it concerns, while the control is back on the value the server holds.
  const [choicesError, setChoicesError] = useState<string | null>(null);
  const [promptSaveError, setPromptSaveError] = useState<string | null>(null);
  const [savingDefaults, setSavingDefaults] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const queuedPrompt = useRef<string | null>(null);
  // Seul le formulaire « Nouvelle session » du projet (sans prompt prérempli) mémorise son prompt :
  // celui d'une modale (tâche, sélection, review) ne doit ni remplacer ni effacer ce défaut.
  const remembersPrompt = initialPrompt === undefined && promptFor === undefined;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Image collée ou déposée : « [Image #N] » est inséré au curseur, et remplacé par le chemin
  // du fichier au lancement (les agents lisent les images référencées par chemin).
  const { images, fieldProps, stripProps } = useAttachedField({
    upload: (image) => uploadProjectImage(projectId, image),
    initial: draft?.images.map((i) => restoredAttachment(i.n, i.token, i.path)),
    text: prompt,
    setText: (change) => {
      setPromptEdited(true);
      setPrompt(change);
    },
    onError: (message) => setError(`Image non envoyée : ${message}`),
  });

  // Les réglages du projet s'enregistrent aussi depuis Réglages : une file par projet, commune aux deux, garde les
  // réponses dans l'ordre des changements, pour qu'une réponse ancienne ne remplace pas le dernier choix.
  const saveDefaults = useCallback(
    (patch: Partial<SessionDefaults>): void => {
      if (patch.prompt !== undefined) queuedPrompt.current = patch.prompt;
      const report = patch.prompt !== undefined ? setPromptSaveError : setChoicesError;
      setSavingDefaults((count) => count + 1);
      enqueueSave(projectId, () => updateProject(projectId, { sessionDefaults: patch })).then(
        () => {
          report(null);
          setSavingDefaults((count) => count - 1);
        },
        (err: unknown) => {
          report(errorMessage(err, 'Enregistrement impossible'));
          setSavingDefaults((count) => count - 1);
        },
      );
    },
    [projectId, updateProject],
  );

  const expandedPrompt = images.expand(prompt);
  useEffect(() => {
    if (!remembersPrompt || !promptEdited || images.pending || busy || expandedPrompt === queuedPrompt.current) return;
    const timer = setTimeout(() => saveDefaults({ prompt: expandedPrompt }), 400);
    return () => clearTimeout(timer);
  }, [remembersPrompt, promptEdited, images.pending, busy, expandedPrompt, saveDefaults]);

  useEffect(() => {
    if (draftKey === undefined) return;
    const uploaded = images.items.flatMap((i) => (i.path === null ? [] : [{ n: i.n, token: i.token, path: i.path }]));
    setDraftError(writeDraft(draftKey, { prompt: promptEdited ? prompt : '', images: uploaded }));
  }, [draftKey, prompt, promptEdited, images.items]);

  useEffect(() => {
    if (!promptEdited && remembersPrompt) setPrompt(defaults.prompt);
  }, [defaults.prompt, remembersPrompt, promptEdited]);

  const resolved = useMemo(
    () =>
      resolveLlmDefaults(agents, {
        agent: defaults.agent,
        mode: normalizeMode(defaults.mode),
        model: defaults.model,
        effort: defaults.effort,
      }),
    [agents, defaults.agent, defaults.mode, defaults.model, defaults.effort],
  );
  // Les réglages du projet changent aussi après chaque choix enregistré : la sélection les suit, sauf pendant un
  // enregistrement ou un lancement, pour ne pas revenir à une valeur que la réponse va remplacer.
  useEffect(() => {
    if (savingDefaults > 0 || busy || resolved === null) return;
    setAgent(resolved.agent);
    setMode(resolved.mode);
    setModel(resolved.model);
    setEffort(resolved.effort);
  }, [resolved, savingDefaults, busy]);

  useEffect(() => {
    if (!promptFor) return;
    const next = promptFor(agent);
    // Copie locale : l'updater s'exécute au rendu suivant, après la mise à jour de la ref.
    const previous = generatedRef.current;
    setPrompt((current) => (current === previous ? next : current));
    generatedRef.current = next;
  }, [agent, promptFor]);

  // Modèles proposés selon l'agent, efforts selon le modèle (catalogue découvert par le serveur).
  const { info, models, efforts } = llmChoices(agents, { agent, model, effort });
  useEffect(() => {
    // Le catalogue arrive après les projets : ne pas effacer les réglages pendant son chargement.
    if (info === undefined) return;
    if (model !== null && !models.some((m) => m.value === model)) setModel(null);
    else if (effort !== null && !efforts.includes(effort)) setEffort(null);
  }, [info, models, efforts, model, effort]);

  useEffect(() => {
    setError(null);
    setExtensionsEdited(false);
    setExtensionIds(project?.extensionIds ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seul le changement de projet réinitialise la sélection.
  }, [projectId]);

  const projectExtensionKey = projectExtensionIds.join('\0');
  useEffect(() => {
    if (!extensionsEdited && !busy) setExtensionIds(projectExtensionIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resynchronise tant que la sélection n'est pas retouchée.
  }, [projectExtensionKey, extensionsEdited, busy]);

  useEffect(() => {
    if (autoFocus) promptRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    let live = true;
    getClaudeAccounts().then(
      (accounts) => {
        if (live) setClaudeAccounts(accounts);
      },
      (cause: unknown) => {
        if (live) setError(errorMessage(cause, 'Comptes Claude illisibles'));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const launch = async (): Promise<void> => {
    if (launchDisabled || available.length === 0 || busy || images.pending) return;
    setError(null);
    setBusy(true);
    try {
      await settleSaves(projectId);
      const knownIds = new Set(extensions.map((ext) => ext.id));
      const activeExtensionIds = extensionIds.filter((id) => knownIds.has(id));
      const spec: SessionLaunchSpec = {
        agent,
        mode,
        model,
        effort,
        prompt: images.expand(prompt),
        extensionIds: activeExtensionIds,
        ...(agent === 'claude' ? { claudeOptions: { codeMode, chrome } } : {}),
        ...(agent === 'claude' && accountChoice !== 'auto'
          ? { claudeAccount: accountChoice === 'main' ? null : accountChoice }
          : {}),
      };
      await onLaunch(spec);
      const draftFailure = draftKey === undefined ? null : writeDraft(draftKey, { prompt: '', images: [] });
      // Modale refermée par son lancement : rien à réinitialiser.
      if (!mounted.current) return;
      setDraftError(draftFailure);
      setPrompt('');
      setExtensionsEdited(false);
      setExtensionIds(projectExtensionIds);
      setCodeMode(true);
      setChrome(false);
      setAccountChoice('auto');
      // Garder la main sur le champ : les défauts mémorisés contiennent encore le dernier
      // prompt saisi. L'effacer aussi évite de le restaurer au prochain montage.
      setPromptEdited(true);
      if (remembersPrompt) saveDefaults({ prompt: '' });
      images.reset();
    } catch (err) {
      if (mounted.current) setError(errorMessage(err, 'Lancement impossible'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    void launch();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isSubmitShortcut(e)) {
      e.preventDefault();
      void launch();
    }
  };

  return (
    <form className={`card new-session ${className}`.trim()} onSubmit={onSubmit}>
      {project?.workspaceMode === 'shared' ? (
        <p className="state-note new-session-note">Travail dans le dossier du projet, sur sa branche courante.</p>
      ) : null}
      <LlmSelector
        agents={agents}
        value={{ agent, model, effort }}
        defaults={defaults}
        disabled={busy}
        onChange={(selection) => {
          setAgent(selection.agent);
          setModel(selection.model);
          setEffort(selection.effort);
          saveDefaults(selection);
        }}
      >
        <div className="tuning">
          <span className="field-label">Mode</span>
          <ChoiceGroup
            compact
            label="Mode"
            value={mode}
            options={MODE_CHOICES.map((m) => ({
              value: m,
              label: <ModeText mode={m} text={MODE_CHIP[m]} />,
              title: MODE_DESCRIPTION[m],
              danger: m === 'bypass',
            }))}
            onChange={(next) => {
              setMode(next);
              saveDefaults({ mode: next });
            }}
          />
        </div>
        {choicesError ? (
          <p className="form-error tuning-error" role="alert">
            Réglages non sauvegardés : {choicesError}
          </p>
        ) : null}
        {agent === 'claude' ? (
          <>
            <div className="tuning">
              <span className="field-label">Claude</span>
              <div className="claude-launch-options" role="group" aria-label="Options Claude pour cette session">
                <label>
                  <input
                    type="checkbox"
                    checked={codeMode}
                    disabled={busy}
                    onChange={(e) => {
                      setCodeMode(e.target.checked);
                      if (e.target.checked) setChrome(false);
                    }}
                  />
                  <Help text="Mode code expérimental de Claude Code (outils REPL et Poll).">Mode code</Help>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={chrome}
                    disabled={busy}
                    onChange={(e) => {
                      setChrome(e.target.checked);
                      if (e.target.checked) setCodeMode(false);
                    }}
                  />
                  <Help text="Indisponible en mode code, qui est alors décoché.">Claude in Chrome</Help>
                </label>
              </div>
            </div>
            {claudeAccounts.length > 1 ? (
              <ClaudeAccountChoice
                accounts={claudeAccounts}
                value={accountChoice}
                disabled={busy}
                onChange={setAccountChoice}
              />
            ) : null}
          </>
        ) : null}
        <ExtensionLaunchPicker
          projectExtensionIds={projectExtensionIds}
          value={extensionIds}
          disabled={busy}
          onChange={(next) => {
            setExtensionsEdited(true);
            setExtensionIds(next);
          }}
        />
        {extraChoices}
      </LlmSelector>
      <label className="block">
        Prompt
        <textarea
          rows={initialPrompt === undefined || initialPrompt === '' ? 5 : 10}
          value={prompt}
          {...fieldProps}
          onBlur={() => {
            if (remembersPrompt && promptEdited && !images.pending && expandedPrompt !== queuedPrompt.current)
              saveDefaults({ prompt: expandedPrompt });
          }}
          onKeyDown={onKeyDown}
          ref={promptRef}
          placeholder={`${SUBMIT_HINT} pour lancer · Ctrl+V ou glisser-déposer pour joindre une image`}
        />
        <AttachmentStrip {...stripProps} />
      </label>
      {promptSaveError ? (
        <p className="form-error" role="alert">
          Prompt non mémorisé : {promptSaveError}
        </p>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      {draftError ? <p className="form-error">Brouillon non sauvegardé : {draftError}</p> : null}
      <div className="row-actions">
        <button
          type="submit"
          className="btn primary"
          disabled={launchDisabled || busy || images.pending || available.length === 0}
        >
          <ActivityStatus active={busy || images.pending}>
            {busy ? 'Lancement…' : images.pending ? 'Envoi des images…' : launchLabel}
          </ActivityStatus>
        </button>
        {onCancel ? (
          <button type="button" className="btn" onClick={onCancel}>
            Annuler
          </button>
        ) : null}
        <span className="hint">{SUBMIT_HINT}</span>
        {draftKey !== undefined && promptEdited && prompt.trim() !== '' && draftError === null ? (
          <span className="hint" title="Le prompt est conservé dans ce navigateur jusqu'au lancement">
            Brouillon enregistré
          </span>
        ) : null}
      </div>
    </form>
  );
}
