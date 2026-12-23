import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ActivityStatus } from './ActivityStatus.tsx';
import {
  ApiError,
  getCouncil,
  getEffectiveCouncilSettings,
  listPersonas,
  startCouncil,
  uploadCouncilImage,
  type CouncilStartInput,
} from './api.ts';
import { AttachmentStrip, restoredAttachment, useAttachedFields } from './attachments.tsx';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { CouncilAdvisorList } from './CouncilAdvisorList.tsx';
import { assignmentOf, CouncilSettingsDialog } from './CouncilSettingsDialog.tsx';
import type { DraftImage } from './drafts.ts';
import { errorMessage } from './format.ts';
import { PersonasDialog } from './PersonasDialog.tsx';
import { go } from './route.ts';
import { readJson, writeJson } from './storage.ts';
import { accessWarning } from '../../shared/council.ts';
import { MAX_ADVISORS, MIN_ADVISORS, type CouncilSettings, type Llm, type Persona } from '../../shared/types.ts';
import { Help } from './Help.tsx';
import './council.css';

// Brouillon d'un council non lancé, par périmètre (projet ou accueil), comme les brouillons de prompt.
// Les images déjà envoyées au serveur sont conservées avec leur jeton « [Image #n] ».
interface CouncilDraft {
  question: string;
  context: string;
  // null : participants par défaut des réglages effectifs.
  personaIds: string[] | null;
  images: DraftImage[];
}

const DRAFT_PREFIX = 'cerebro.council-draft.';
const EMPTY_DRAFT: CouncilDraft = { question: '', context: '', personaIds: null, images: [] };

function isDraftImage(value: unknown): value is DraftImage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DraftImage).n === 'number' &&
    typeof (value as DraftImage).token === 'string' &&
    typeof (value as DraftImage).path === 'string'
  );
}

function readCouncilDraft(key: string): CouncilDraft {
  const draft = readJson(DRAFT_PREFIX + key) as Partial<CouncilDraft> | null;
  if (typeof draft !== 'object' || draft === null) return EMPTY_DRAFT;
  return {
    question: typeof draft.question === 'string' ? draft.question : '',
    context: typeof draft.context === 'string' ? draft.context : '',
    personaIds: Array.isArray(draft.personaIds)
      ? draft.personaIds.filter((id): id is string => typeof id === 'string')
      : null,
    images: Array.isArray(draft.images) ? draft.images.filter(isDraftImage) : [],
  };
}

function writeCouncilDraft(key: string, draft: CouncilDraft): void {
  const empty =
    draft.question.trim() === '' &&
    draft.context.trim() === '' &&
    draft.personaIds === null &&
    draft.images.length === 0;
  writeJson(DRAFT_PREFIX + key, empty ? null : draft);
}

// Les images sont attachées au message de chaque appel : conseillers et chairman doivent les accepter.
const IMAGE_AGENTS: readonly string[] = ['claude', 'codex'];

// Choix du sélecteur de composition autres que l'index d'une composition des réglages.
const DEFAULT_PARTICIPANTS = 'defaults';
const CUSTOM_PARTICIPANTS = 'custom';

// Lancement envoyé dont l'issue reste à confirmer : une nouvelle tentative des mêmes paramètres
// réutilise son identifiant, pour que le serveur rende le council déjà créé au lieu d'en créer un second.
interface PendingLaunch {
  requestId: string;
  // Paramètres sérialisés de la soumission, hors identifiant.
  key: string;
}

interface CouncilLaunchProps {
  projectId?: string;
  // Brouillon propre à une source (session soumise au council) plutôt qu'au périmètre.
  draftKey?: string;
  // Contexte à jour de la source : remplace celui du brouillon, dont question et participants sont gardés.
  initialContext?: string;
  // Appelé avec l'identifiant du council lancé, à la place de l'ouverture de `#/c/<id>` (l'espace Council l'affiche
  // lui-même, dans la portée où il est).
  onOpened?: (id: string) => void;
}

// Convocation d'un council : question, contexte, participants et réglages propres à ce lancement.
// Remonté à chaque changement de périmètre : brouillon et réglages ne passent pas d'un projet à l'autre.
export function CouncilLaunch(props: CouncilLaunchProps) {
  return <CouncilLaunchForm key={props.draftKey ?? props.projectId ?? 'home'} {...props} />;
}

function CouncilLaunchForm({ projectId, draftKey: ownDraftKey, initialContext, onOpened }: CouncilLaunchProps) {
  const scope = projectId ?? null;
  const draftKey = ownDraftKey ?? projectId ?? 'home';
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [settings, setSettings] = useState<CouncilSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<CouncilDraft>(() => {
    const stored = readCouncilDraft(draftKey);
    return initialContext === undefined ? stored : { ...stored, context: initialContext };
  });
  // Agent, modèle et effort choisis pour ce lancement seulement.
  const [overrides, setOverrides] = useState<Record<string, Llm>>({});
  const [readProject, setReadProject] = useState<boolean | null>(null);
  const [webAccess, setWebAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingLaunch | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [personasOpen, setPersonasOpen] = useState(false);
  // Image collée ou déposée dans un champ : « [Image #N] » est inséré au curseur ; le serveur attache
  // les fichiers au message de chaque appel, les jetons restent dans le texte pour les désigner.
  // Une seule numérotation pour la question et le contexte.
  const { images, fieldProps, stripProps } = useAttachedFields({
    upload: (image) => uploadCouncilImage(scope, image),
    initial: draft.images.map((image) => restoredAttachment(image.n, image.token, image.path)),
    texts: { question: draft.question, context: draft.context },
    edit: (field, change) => setDraft((current) => ({ ...current, [field]: change(current[field]) })),
    onError: (message) => setError(`Image non envoyée : ${message}`),
  });

  const loadPersonas = useCallback(async (): Promise<void> => {
    try {
      const loaded = await listPersonas();
      setPersonas(loaded);
      // Un changement des défauts ne doit pas effacer les choix de ce lancement.
      // Seules les personas retirées du catalogue perdent leur surcharge.
      const known = new Set(loaded.map((persona) => persona.id));
      setOverrides((current) => Object.fromEntries(Object.entries(current).filter(([id]) => known.has(id))));
      setLoadError(null);
    } catch (cause) {
      setLoadError(errorMessage(cause));
    }
  }, []);
  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const loaded = await getEffectiveCouncilSettings(scope);
      setSettings(loaded);
      setReadProject((current) => current ?? loaded.readProject);
      setLoadError(null);
    } catch (cause) {
      setLoadError(errorMessage(cause));
    }
  }, [scope]);
  // Supprimer une persona répare aussi les participants par défaut côté serveur : un brouillon
  // qui suit ces défauts doit adopter le remplaçant choisi plutôt que perdre un participant.
  const refreshCatalog = (): void => {
    void loadPersonas();
    void loadSettings();
  };
  useEffect(() => {
    void loadPersonas();
    void loadSettings();
  }, [loadPersonas, loadSettings]);
  const uploadedImages = useMemo(
    () =>
      images.items.flatMap((item) => (item.path === null ? [] : [{ n: item.n, token: item.token, path: item.path }])),
    [images.items],
  );
  useEffect(() => writeCouncilDraft(draftKey, { ...draft, images: uploadedImages }), [draftKey, draft, uploadedImages]);

  const known = new Set(personas?.map((persona) => persona.id) ?? []);
  const checkedIds = (draft.personaIds ?? settings?.defaultPersonaIds ?? []).filter((id) => known.has(id));
  // Une persona supprimée du catalogue est ignorée : la composition coche les autres.
  const compositions = (settings?.compositions ?? []).map((composition) => ({
    ...composition,
    personaIds: composition.personaIds.filter((id) => known.has(id)),
  }));
  const checksExactly = (ids: readonly string[]): boolean =>
    ids.length === checkedIds.length && ids.every((id) => checkedIds.includes(id));
  // Le sélecteur montre la composition qui coche exactement la sélection ; une retouche la rend personnalisée.
  const matching = compositions.findIndex((composition) => checksExactly(composition.personaIds));
  const compositionChoice =
    draft.personaIds === null
      ? DEFAULT_PARTICIPANTS
      : matching !== -1
        ? String(matching)
        : checksExactly((settings?.defaultPersonaIds ?? []).filter((id) => known.has(id)))
          ? DEFAULT_PARTICIPANTS
          : CUSTOM_PARTICIPANTS;
  const llmOf = (loaded: CouncilSettings, personaId: string): Llm =>
    overrides[personaId] ?? assignmentOf(loaded, personaId);
  const count = checkedIds.length;
  const countError =
    count < MIN_ADVISORS
      ? `Cochez au moins ${MIN_ADVISORS} conseillers.`
      : count > MAX_ADVISORS
        ? `Un council compte au plus ${MAX_ADVISORS} conseillers.`
        : null;
  const ready = personas !== null && settings !== null;
  // Avec des images, chaque agent sollicité doit savoir les recevoir.
  const unableNames =
    images.items.length === 0 || !ready
      ? []
      : [
          ...personas
            .filter(
              (persona) => checkedIds.includes(persona.id) && !IMAGE_AGENTS.includes(llmOf(settings, persona.id).agent),
            )
            .map((persona) => `${persona.name} (${llmOf(settings, persona.id).agent})`),
          ...(IMAGE_AGENTS.includes(settings.chairman.agent) ? [] : [`chairman (${settings.chairman.agent})`]),
        ];
  const imageError =
    unableNames.length === 0
      ? null
      : `Images jointes : ${unableNames.join(', ')} ne ${unableNames.length > 1 ? 'prennent' : 'prend'} pas en charge les images. Choisissez claude ou codex.`;
  const canLaunch =
    ready && !busy && !images.pending && countError === null && imageError === null && draft.question.trim() !== '';
  // Personas cochées privées d'un accès dont elles ont besoin : signalées sans bloquer le lancement.
  const needsWarning = ready
    ? accessWarning(
        personas.filter((persona) => checkedIds.includes(persona.id)),
        { project: scope !== null && readProject === true, web: webAccess },
      )
    : null;

  const toggle = (personaId: string, checked: boolean): void => {
    const others = checkedIds.filter((id) => id !== personaId);
    setDraft({ ...draft, personaIds: checked ? [...others, personaId] : others });
  };
  // Coche les personas d'une composition, ou revient aux participants par défaut des réglages.
  const applyComposition = (choice: string): void => {
    if (choice === DEFAULT_PARTICIPANTS) setDraft({ ...draft, personaIds: null });
    else {
      const composition = compositions[Number(choice)];
      if (composition !== undefined) setDraft({ ...draft, personaIds: composition.personaIds });
    }
  };

  const launch = async (): Promise<void> => {
    if (!canLaunch || personas === null || settings === null) return;
    setBusy(true);
    setError(null);
    let attempt: PendingLaunch | null = null;
    const opened = (id: string): void => {
      setPending(null);
      setDraft(EMPTY_DRAFT);
      images.reset();
      // Navigation may unmount the form before the draft effect runs: clear the stored draft now.
      writeCouncilDraft(draftKey, EMPTY_DRAFT);
      if (onOpened === undefined) go(`#/c/${id}`);
      else onOpened(id);
    };
    try {
      // Ordre du catalogue, indépendant de l'ordre des clics.
      const participants = personas
        .filter((persona) => checkedIds.includes(persona.id))
        .map((persona) => ({ personaId: persona.id, ...llmOf(settings, persona.id) }));
      const input: Omit<CouncilStartInput, 'requestId'> = {
        projectId: scope,
        question: draft.question.trim(),
        context: draft.context.trim() || undefined,
        readProject: scope !== null && readProject === true,
        webAccess,
        participants,
        ...(uploadedImages.length === 0
          ? {}
          : { images: uploadedImages.map((image) => ({ n: image.n, path: image.path })) }),
      };
      const key = JSON.stringify(input);
      // Toute modification des paramètres ouvre une nouvelle soumission, avec un nouvel identifiant.
      attempt = pending?.key === key ? pending : { requestId: crypto.randomUUID(), key };
      setPending(attempt);
      const run = await startCouncil({ requestId: attempt.requestId, ...input });
      opened(run.id);
    } catch (cause) {
      // Sans réponse du serveur, le council a pu être créé : on le retrouve par son identifiant.
      if (attempt !== null && !(cause instanceof ApiError)) {
        try {
          opened((await getCouncil(attempt.requestId)).id);
          return;
        } catch {
          // Introuvable ou serveur toujours injoignable : la relance réutilisera l'identifiant.
        }
      }
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="council-launch">
      <form
        className="council-launch-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void launch();
        }}
      >
        <label className="council-field">
          <span>Question</span>
          <textarea
            required
            rows={3}
            value={draft.question}
            disabled={busy}
            placeholder="La décision ou la question à soumettre au council · Ctrl+V ou glisser-déposer pour joindre une image"
            {...fieldProps('question')}
          />
        </label>
        <label className="council-field">
          <span>
            Contexte <span className="hint">(facultatif)</span>
          </span>
          <textarea
            rows={4}
            value={draft.context}
            disabled={busy}
            placeholder="Contraintes, options envisagées, éléments utiles aux conseillers · Ctrl+V ou glisser-déposer pour joindre une image"
            {...fieldProps('context')}
          />
        </label>
        <AttachmentStrip {...stripProps} />
        {imageError ? (
          <p className="form-error" role="alert">
            {imageError}
          </p>
        ) : null}
        {scope !== null ? (
          <label className="council-read-project">
            <input
              type="checkbox"
              checked={readProject === true}
              disabled={busy || readProject === null}
              onChange={(event) => setReadProject(event.target.checked)}
            />
            <span>
              <Help text="Accès en lecture seule au dépôt.">Laisser les conseillers lire le projet</Help>
            </span>
          </label>
        ) : (
          <p className="state-note">Hors projet : les conseillers répondent sans accès aux fichiers.</p>
        )}
        <label className="council-read-project">
          <input
            type="checkbox"
            checked={webAccess}
            disabled={busy}
            onChange={(event) => setWebAccess(event.target.checked)}
          />
          <span>
            <Help text="Recherche et lecture de pages pendant les réponses.">Donner accès au web</Help>
          </span>
        </label>
        {needsWarning ? (
          <p className="council-access-warning" role="status">
            {needsWarning}
          </p>
        ) : null}

        <section className="council-settings-section">
          <div className="council-settings-head">
            <h3>Participants</h3>
            <span className="row-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => setPersonasOpen(true)}>
                Nouvelle persona
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setSettingsOpen(true)}
                title={scope === null ? 'Réglages globaux du council' : 'Réglages du council pour ce projet'}
              >
                Réglages
              </button>
            </span>
          </div>
          {loadError ? (
            <p className="form-error" role="alert">
              Chargement impossible : {loadError}
            </p>
          ) : null}
          {!ready && loadError === null ? <ActivityStatus>Chargement…</ActivityStatus> : null}
          {ready && compositions.length > 0 ? (
            // [SPEC-UI-15] A group of buttons, not a drop-down list; a div, not a label, so that a click on the caption
            // never reaches the first button.
            <div className="council-composition">
              <span
                className="field-label"
                title="Coche les personas d’une composition des réglages ; la sélection reste modifiable"
              >
                Composition
              </span>
              <ChoiceGroup
                label="Composition"
                value={compositionChoice}
                disabled={busy}
                options={[
                  ...(compositionChoice === CUSTOM_PARTICIPANTS
                    ? [{ value: CUSTOM_PARTICIPANTS, label: 'Sélection personnalisée', disabled: true }]
                    : []),
                  { value: DEFAULT_PARTICIPANTS, label: 'Participants par défaut' },
                  ...compositions.map((composition, index) => ({ value: String(index), label: composition.name })),
                ]}
                onChange={applyComposition}
              />
            </div>
          ) : null}
          {ready ? (
            <CouncilAdvisorList
              personas={personas}
              checkedIds={checkedIds}
              llmOf={(id) => llmOf(settings, id)}
              defaultsOf={(id) => assignmentOf(settings, id)}
              disabled={busy}
              onToggle={toggle}
              onAssign={(id, llm) => setOverrides({ ...overrides, [id]: llm })}
            />
          ) : null}
        </section>

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="council-launch-foot">
          {ready ? (
            <span className={countError ? 'form-error' : 'state-note'} role={countError ? 'alert' : undefined}>
              {countError ?? `${count} conseillers · ${2 * count + 1} appels LLM`}
            </span>
          ) : null}
          <button type="submit" className="btn primary" disabled={!canLaunch}>
            <ActivityStatus active={busy || images.pending}>
              {busy ? 'Convocation…' : images.pending ? 'Envoi des images…' : 'Convoquer'}
            </ActivityStatus>
          </button>
        </div>
      </form>
      {/* Hors du formulaire : ces dialogues contiennent leurs propres formulaires. */}
      {personasOpen ? (
        <PersonasDialog
          onChange={refreshCatalog}
          onClose={() => {
            setPersonasOpen(false);
            refreshCatalog();
          }}
        />
      ) : null}
      {settingsOpen ? (
        <CouncilSettingsDialog
          scope={scope === null ? 'global' : { projectId: scope }}
          onChange={() => void loadSettings()}
          onClose={() => {
            setSettingsOpen(false);
            void loadPersonas();
          }}
        />
      ) : null}
    </div>
  );
}
