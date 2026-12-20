# Cerebro — spécification

Refonte en cours sur la branche `refonte` : les specs de `docs/refonte/` (plan : `docs/refonte/PLAN.md`) décrivent ce qui va changer. Un passage suivi d'une ligne « Refonte : … » décrit encore le code actuel ; le lot indiqué le réécrit.

Application web locale pour piloter des sessions interactives des CLIs `claude`, `codex`, `grok` et `agy` (Gemini, agent `gemini`),
organisées par projet (un projet = un nom + un répertoire de travail).

Stack :
- Node 22, TypeScript exécuté directement par Node (type stripping natif) :
  **uniquement de la syntaxe effaçable** (pas d'`enum`, pas de `namespace`, pas de parameter properties),
  imports relatifs avec extension `.ts`, `import type` pour les types (`verbatimModuleSyntax`).
- Serveur : `fastify`, `@fastify/websocket`, `@fastify/static`, `node-pty`, `@xterm/headless`,
  `@xterm/addon-serialize`, `node:sqlite` (`DatabaseSync`).
- Front : Vite + React 19 + `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`.
- Vérification : `npm run lint`, `npm run typecheck`, `npm run format:check` et `npm test` doivent passer.

## Arborescence

```
server/config.ts          (HOST, PORT=4317, DATA_DIR=~/.cerebro, LOG_DIR, HOOK_SCRIPT, INTERNAL_URL, ROOT)
server/db.ts              persistance SQLite (DATA_DIR/cerebro.db)
server/agents.ts          construction des lignes de commande par agent
server/sessions.ts        SessionManager : PTY, terminal headless, statut, logs
server/hooks.ts           installation du hook global grok et du plugin agy + interprétation des événements de hook
server/index.ts           fastify : authentification, assemblage des services, websocket d'événements, fichiers statiques web/dist
server/services.ts        état en mémoire d'un serveur (baux de worktree, snapshots et verrous de commit, pushes, reviews,
                          catalogue des modèles, dossiers d'epic), instancié par buildServer et injecté ; aucun état global de module
server/route-context.ts   contexte partagé des routes (services, préludes 404, jeton de session, lancement de session)
server/*-routes.ts        routes REST par domaine : projets, sessions, tâches, epics, backlog des agents, hooks, système…
shared/*.ts               contrat serveur ↔ UI ↔ autres machines : types, parseurs, constantes et règles communes
                          (seuil « en sommeil », titre des étapes de review d'epic), importés des deux côtés sans
                          dépendance Node ni navigateur (le serveur n'importe rien de web/, l'UI rien de server/) ;
                          l'UI valide chaque réponse de l'API avec un parseur de shared/ (api() renvoie unknown, apiParsed valide)
bin/cerebro-hook.mjs      relais de hook (JS pur, sans dépendance)
bin/cerebro-client.mjs    client HTTP commun de cerebro-backlog/-notify/-findings/-tasks/-slack-watch/-pipeline-watch (JS pur, sans dépendance)
web/vite.config.ts        root = web/, build -> web/dist, proxy /api et /ws (ws: true) vers 127.0.0.1:4317
web/index.html
web/src/*.tsx|ts|css      UI React ; store.tsx porte l'état temps réel (projets, sessions, tâches, epics) et ses
                          mutations, que les composants appellent au lieu de l'API brute
web/src/backlog/          backlog d'un projet : un fichier par composant, contexte partagé (context.ts), règles pures (tasks.ts)
web/src/worktrees/        copies de travail : panneau, hook d'inventaire, ligne et étapes d'une copie, dialogues, model.ts
```

## Modèle de données

```ts
type Agent = 'claude' | 'codex' | 'grok' | 'gemini'; // exécutable : AGENT_COMMAND (gemini → agy)
type Mode = 'default' | 'acceptEdits' | 'plan' | 'bypass';
type Status = 'starting' | 'running' | 'waiting' | 'idle' | 'exited';
//  running : l'agent travaille
//  waiting : l'agent attend une réponse de l'utilisateur (permission, question)  -> ALERTE
//  idle    : le tour est terminé, l'agent attend un nouveau prompt              -> ALERTE
//  exited  : le processus est terminé

interface Project { id: string; name: string; path: string; createdAt: number }

interface Session {
  id: string;               // uuid
  projectId: string;
  agent: Agent;
  mode: Mode;
  prompt: string;           // prompt initial (peut être vide)
  title: string;            // = 120 premiers caractères du prompt rogné (images jointes affichées « [image] »), ou "<agent> session"
  status: Status;
  attention: boolean;       // true quand passe à waiting/idle via un signal fiable ; remis à false quand l'utilisateur ouvre la session ou que l'agent reprend (retour à running)
  attentionReason: string | null;  // ex. "Permission demandée : Bash", "Question", "Tour terminé"
  agentSessionId: string | null;   // id côté agent, pour reprendre (resume)
  exitCode: number | null;
  createdAt: number;
  updatedAt: number;
}
```

Tables SQLite `projects` et `sessions` (colonnes snake_case, conversion vers camelCase dans db.ts).
Au démarrage du serveur, les sessions non `exited` sont réconciliées avec leur holder (voir « Sessions persistantes »).

## API REST (JSON, préfixe /api)

| Méthode | Route | Corps / réponse |
|---|---|---|
| GET | /api/projects | `Project[]` |
| POST | /api/projects | `{name, path}` → `Project`. `path` : `~` expansé, doit être un répertoire existant (sinon 400 `{error}`) |
| PUT | /api/projects/order | `{ids: string[]}` → `Project[]` dans l’ordre demandé ; tous les projets doivent figurer une fois. Ordre persistant, diffusé par `{type:'projects'}` ; 409 si la liste a changé |
| PUT | /api/sessions/:id/tasks/order (navigateur), /api/session-tasks/:id/order (agent, jeton de la session) | `{ids: string[]}` → `SessionTask[]` dans l’ordre demandé ; toutes les sous-tâches de la session doivent figurer une fois. 400 si la liste n’est pas un tableau d’identifiants sans doublon ; 409 si elle ne correspond plus aux sous-tâches de la session. Ordre persistant (`session_tasks.sort_order`) ; une sous-tâche créée est ajoutée à la fin ; les listes suivent cet ordre, puis la date de création. Côté agent, `cerebro-tasks move <id> --before <id> | --after <id> | --first | --last` lit la liste, calcule l’ordre complet et l’envoie, puis affiche la liste réordonnée |
| DELETE | /api/projects/:id | tue les sessions vivantes du projet, supprime projet + sessions |
| POST | /api/backlog/:sessionId/tasks/:taskId/note (agent, jeton de la session) | `{text}` → `{id, text}`. Ajoute à la fin du texte d’une tâche du projet de la session un paragraphe `Note du AAAA-MM-JJ : <texte>` (date locale du serveur), précédé d’une ligne vide ; la première ligne, qui sert de titre, ne change pas. Lecture et écriture dans la même requête, tâche diffusée par `{type:'task'}`. 400 si la note est vide ou si le texte dépasserait 20 000 caractères (le message donne la place restante) ; 404 si la tâche n’est pas dans le projet de la session ; 409 pendant l’exécution de sa commande. Une session déjà lancée sur la tâche ne reçoit pas la note. Côté agent : `cerebro-backlog --note <id> "texte"` |
| GET | /api/sessions | `Session[]` (toutes, triées createdAt desc : la plus récente en premier) |
| POST | /api/projects/:id/sessions | `{agent?, mode?, model?, effort?, prompt?, extensionIds?, claudeOptions?}` → `Session` (lance le PTY) ; `claudeOptions: {codeMode, chrome}` (Claude seulement, voir Vue projet) ; les champs omis héritent de `Project.sessionDefaults`, `null` remet modèle/effort au défaut Cerebro (`AgentCatalog.defaultModel`, effort `high` s'il est proposé, sinon premier niveau ; résolu par `parseTuning`, qui renvoie toujours des valeurs explicites) |
| POST | /api/sessions/:id/kill | envoie SIGTERM (puis SIGKILL après 3 s) |
| POST | /api/sessions/:id/resume | relance une session `exited` qui a un `agentSessionId` → `Session` |
| POST | /api/sessions/:id/seen | `attention=false` |
| DELETE | /api/sessions/:id | tue si vivante, supprime l'enregistrement et le log |
| GET | /api/agents | `{agent, available: boolean}[]` (via `which`) |
| GET, PUT | /api/advisor | réglage global (table `settings`, clé `claude_advisor`) : `{model: string \| null}`. `PUT {model}` : `null` ou texte vide désactive ; un nom commençant par un tiret, contenant un espace ou de plus de 100 caractères → 400. Une valeur définie ajoute `--advisor <modèle>` à chaque lancement ou reprise d'une session Claude (`buildAgentCommand`), jamais aux sessions déjà en cours ni à Codex/Grok. Interface : élément « Advisor » de la barre d'état |
| GET, PUT | /api/trust-folders | réglage global (table `settings`, clé `trust_folders`, défaut `true`) : `{enabled: boolean}` (400 si non booléen). Quand il est actif, chaque lancement ou reprise de session approuve automatiquement les chemins du workspace (`cwd`, racine du worktree/dépôt et cibles `realpath`, via `server/folder-trust.ts` et `workspaceArgs`) : `projects[dir].hasTrustDialogAccepted = true` dans `~/.claude.json` pour **claude**, `[folders.<dir>] trusted = true` dans `~/.grok/trusted_folders.toml` pour **grok** (avant `prepareSessionExtensions` afin que `GROK_HOME` isolé en hérite), `-c 'projects={<dir>={trust_level="trusted"}}'` pour **codex**, et `trustedWorkspaces` dans `--settings` pour **gemini** (`agy`). Désactivé : aucune écriture disque et aucun dossier de projet pré-approuvé (`agy` garde `notifications:true` et ses éventuels `extraTrustedDirs` d'extensions). Interface : élément « Trust » de la barre d'état |
| GET, POST | /api/extensions | catalogue global des fonctionnalités supplémentaires (table `extensions`, `kind: 'mcp'` avec transports `http` et `stdio`, ou `kind: 'skill'` pointant vers un dossier local contenant `SKILL.md` ou des sous-dossiers `<nom>/SKILL.md`). Les valeurs d'en-têtes HTTP et de variables d'environnement MCP ne sont jamais exposées dans les réponses (`headerNames` / `envNames`) ; une extension `skill` expose `skills: {name, description}[]` et `missing: boolean` recalculés depuis le disque (les chemins dans `~/.claude/skills`, `~/.codex/skills`, `~/.grok/skills`, `~/.gemini/config` et `~/.agents/skills` sont refusés). `PATCH /api/projects/:id` accepte `extensionIds: string[]` (défaut du projet) et `POST /api/projects/:id/sessions` accepte `extensionIds?: string[]` (surcharge ponctuelle mémorisée sur la session pour sa reprise, sans modifier le défaut du projet) ; le lancement ou la reprise échoue proprement si un dossier de skill actif est devenu introuvable. `PUT /api/extensions/:id` conserve un secret existant quand sa valeur vaut `null` ; `DELETE /api/extensions/:id` retire aussi l'identifiant des projets |
| GET | /api/session-usage/:id | `cerebro-usage`, jeton de la session (`x-cerebro-token`) : `{agent, claudeAccount, usage: AgentUsage[]}`. `usage` est la réponse de `GET /api/usage` (toutes les entrées : une par compte Claude, Codex, Grok, Gemini), complétée d'une entrée Gemini en erreur « agy (Gemini) non installé sur cette machine » quand agy manque ; `agent` et `claudeAccount` (compte de la session Claude, `null` = principal ou autre agent) désignent l'entrée de la session appelante. 403 si le jeton ne correspond pas à la session, 404 si elle n'existe pas. `cerebro-usage` affiche par agent puis par compte chaque limite (pourcentage utilisé, réinitialisation), la date du relevé, l'erreur éventuelle et l'état de la connexion, et marque « (cette session) » ; `--json` renvoie la réponse brute |
| POST | /api/hook/:id | réservé aux hooks : en-tête `x-cerebro-token` doit égaler le token de la session ; corps `{agent, event, payload}` |
| POST | /api/notify/:id | `cerebro-notify`, même jeton : `{kind: 'notify'\|'ask', text}` (1 à 3 000 caractères après `trim`) → 200 `{ok: true, queued, pending: true}` dès la mise en file, sans attendre Slack ; `queued` : une fenêtre 429 retarde déjà l'envoi. `ask` enregistre d'abord la question (`markAsked`), même si l'envoi est ensuite refusé. 400 si invalide, 503 si Slack n'est pas configuré ou si les messages des agents sont refusés (`agentMessagesRefusal`), 502 si la mise en file échoue |

Refonte : les contrôles Advisor et Trust de la barre d'état cités dans ce tableau passent aussi dans Réglages › Machine au lot 2 ([SPEC-UI-2], `docs/refonte/spec-interface.md`) ; les routes ne changent pas.

Envoi des messages d'agent (`SlackAlerts.queueAgentMessage`) : en arrière-plan, derrière les autres envois de la session (`SlackClient.serial`). `SlackTransport.call` abandonne chaque appel après 10 s, résolution DNS et connexion comprises (résolution jamais bloquée derrière celles des pairs : voir « Connexions vers les machines de `remotes.json` »), et lève `SlackTransientError` sur délai dépassé (`TimeoutError`), erreur réseau (`TypeError: fetch failed`), HTTP 5xx ou erreur Slack `internal_error`, `fatal_error`, `service_unavailable` ou `request_timeout`. `retrySlack` reprend alors l'envoi après chaque délai de `TRANSIENT_RETRY_DELAYS_MS` (2 s, 5 s, 15 s, 30 s ; compteur commun aux appels d'un même message, ouverture du DM comprise), puis l'abandonne : `[slack] Envoi abandonné (<kind>, session <id>) : <erreur>`. Une erreur définitive n'est pas reprise ; un 429 est repris à la fin de chaque fenêtre, sans limite. `watchMessage` suit les mêmes reprises. Un post repris après un délai dépassé peut, rarement, arriver deux fois. `agentMessage` (attente jusqu'à l'envoi ou la mise en file 429) ne sert plus qu'aux tests. Côté CLI, `bin/cerebro-client.mjs` attend 10 s (`CEREBRO_CLIENT_TIMEOUT_MS`), puis lève `ServerTimeoutError` ; `cerebro-notify` répond alors que le message est probablement en file et qu'il ne faut pas le renvoyer sans vérifier.

## WebSockets

`/ws/events` — serveur → client, messages JSON :
- `{type:'snapshot', projects: Project[], sessions: Session[]}` à la connexion
- `{type:'session', session: Session}` à chaque création / changement
- `{type:'session-deleted', id}` ; `{type:'projects', projects: Project[]}` quand la liste change
- `{type:'alert', session: Session}` quand une session passe à `waiting` ou `idle` avec `attention=true` (signal fiable) → le front affiche une notification navigateur
- `{type:'epic-run', run}` et `{type:'command-run', run}` (sans la sortie) à chaque changement d'exécution d'epic ou de commande ; le snapshot porte `runEvents: true` pour les annoncer. Sans ce champ (machine distante de même majeure antérieure), l'UI relit `/api/epics/:id/runs` et `/api/tasks/:id/runs` toutes les 5 s, onglet visible

`/ws/term/:id` — terminal d'une session :
- serveur → client : `{type:'snapshot', data}` (écran sérialisé du terminal headless via SerializeAddon, scrollback inclus ; pour une session `exited` sans terminal vivant : les ~2 Mo de fin du fichier log brut), puis `{type:'output', data}` en flux, `{type:'exit', exitCode}`
- client → serveur : `{type:'input', data}` (frappes clavier brutes, xterm `onData`), `{type:'resize', cols, rows}`
- Le PTY prend la taille du dernier `resize` reçu (redimensionner aussi le terminal headless).

## Lancement des agents (server/agents.ts)

Le PTY : `node-pty.spawn(cmd, args, {name:'xterm-256color', cols:120, rows:32, cwd: sessionWorkspace.path ?? project.path, env})`.
Pour les nouvelles sessions Git avec historique, `sessionWorkspace` est un worktree
isolé persistant. Git peuple les fichiers suivis ; Cerebro restaure l'index capturé,
reporte les fichiers modifiés ou non suivis et rend les dépendances ignorées disponibles
par des liens partagés. Les sessions historiques ou sans historique gardent leur chemin
initial et une provenance inconnue. Les actions Git présentent une sélection vérifiable ;
voir les contrats détaillés du README.
`env` = `process.env` **sans** les marqueurs de session imbriquée (`CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT`,
`GROK_READ_ONLY_SANDBOX`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`…) ni les secrets `CEREBRO_*` du serveur
(jetons Slack bot et utilisateur, `CEREBRO_BIND_TOKEN`), plus `TERM=xterm-256color`, `COLORTERM=truecolor`, `CEREBRO_SESSION_ID`, `CEREBRO_AGENT` (agent lancé),
`CEREBRO_TOKEN` (32 octets aléatoires par session, persistés dans `sessions.hook_token` pour survivre aux reprises
et aux redémarrages du serveur), `CEREBRO_URL=INTERNAL_URL`, `CEREBRO_NOTIFY`, `CEREBRO_BACKLOG` et `bin/` en tête du `PATH`.
Le prompt est passé comme dernier argument positionnel s'il est non vide.

Hook relay : `HOOK = ['node', HOOK_SCRIPT]`.

**claude** : `claude --session-id <uuid> --settings <json> [mode] [prompt]` ; resume : `claude --resume <agentSessionId> --settings <json> [mode]`.
`agentSessionId` = l'uuid généré. Settings JSON :
```json
{"hooks":{
  "Notification":[{"hooks":[{"type":"command","command":"node '<HOOK_SCRIPT>' claude Notification"}]}],
  "Stop":[{"hooks":[{"type":"command","command":"node '<HOOK_SCRIPT>' claude Stop"}]}],
  "UserPromptSubmit":[{"hooks":[{"type":"command","command":"node '<HOOK_SCRIPT>' claude UserPromptSubmit"}]}],
  "PostToolUse":[{"hooks":[{"type":"command","command":"node '<HOOK_SCRIPT>' claude PostToolUse"}]}],
  "PreToolUse":[{"matcher":"AskUserQuestion","hooks":[{"type":"command","command":"node '<HOOK_SCRIPT>' claude PreToolUse"}]}]
}}
```
Modes : default → rien ; acceptEdits → `--permission-mode acceptEdits` ; plan → `--permission-mode plan` ; bypass → `--dangerously-skip-permissions`.
Nom de pair : `--name <slug du projet, 12 caractères au plus>-<4 premiers caractères hexadécimaux de l'id Cerebro>` (`claudePeerName`), au lancement comme à la reprise. C'est le nom que les autres sessions donnent à `SendMessage` et que copie le bouton « @ » ; sans lui, Claude Code nomme la session d'après son prompt.

**grok** : `grok --session-id <uuid> [mode] [prompt]` ; resume : `grok --resume <agentSessionId> [mode]`.
Modes via `--permission-mode` : default → rien ; acceptEdits → `acceptEdits` ; plan → `plan` ; bypass → `bypassPermissions`.
Les hooks grok ne peuvent pas être passés en ligne de commande : au démarrage, le serveur écrit (idempotent)
`~/.grok/hooks/cerebro.json`, même format que les hooks Claude ci-dessus, événements
`Notification`, `Stop`, `UserPromptSubmit`, `PostToolUse`, `PreToolUse` (matcher regex `(?i)ask.*user|^AskUserQuestion$`), `SessionStart`,
chaque commande étant : `[ -z "$CEREBRO_SESSION_ID" ] || node '<HOOK_SCRIPT>' grok <Event>`
(no-op hors Cerebro).

**gemini** (exécutable `agy`, CLI Antigravity) : `agy --settings '{"notifications":true,"trustedWorkspaces":["<cwd>"]}' [mode] [--model <base> --effort <effort>] [--prompt-interactive <prompt>]` ; resume : `agy --settings … --conversation <agentSessionId> [mode]`. `--settings` (`workspaceArgs`, ajouté une fois le dossier de la session prêt) n'est jamais enregistré par agy ; approuver le dossier évite la question de confiance à chaque worktree (approuver un parent ne couvre pas ses sous-dossiers) et active les hooks `.agents/` du projet.
Modes : default → rien ; auto → `--mode auto` ; acceptEdits → `--mode accept-edits` ; plan → `--mode plan` ; bypass → `--dangerously-skip-permissions`.
`agy models` liste un identifiant par modèle et effort (`gemini-4-argon-high`) : le catalogue regroupe les variantes en un modèle de base dont elles sont les efforts, passés par `--effort`.
`agentSessionId` est inconnu au départ : agy choisit l'identifiant de conversation, capturé au hook `SessionStart` (`payload.conversationId`).
agy n'a pas d'option pour des instructions système ni pour des hooks en ligne de commande : au démarrage, si `~/.gemini/antigravity-cli` existe, le serveur écrit (idempotent) le plugin `~/.gemini/config/plugins/cerebro/` (`plugin.json`, `hooks.json`, `session-start.json`). `hooks.json` : un hook nommé `cerebro`, événements `SessionStart`, `PreInvocation`, `PreToolUse` (matcher `^ask_question$`), `PostToolUse` (matcher `*`), `Stop`, chaque commande gardée par `[ "$CEREBRO_AGENT" != gemini ] ||` (`ptyEnvironment` exporte `CEREBRO_AGENT`, l'agent lancé : un `agy` démarré depuis une autre session hérite de `CEREBRO_SESSION_ID`, pas de cet agent). `SessionStart` affiche aussi `session-start.json` (`{"injectSteps":[{"systemMessage":{"systemMessage":<AGENT_INSTRUCTIONS>}}]}`) : agy lit la réponse des hooks sur stdout et garde ce message dans la conversation, reprises comprises (une reprise ne relance pas `SessionStart`). Le bandeau d'autorisation n'a pas de hook : `notifications:true` fait émettre à agy un OSC 9 « Antigravity CLI needs tool confirmation ».

**codex** : `codex -c 'notify=["node","<HOOK_SCRIPT>","codex","notify"]' -c tui.notifications=true -c 'tui.notification_method="osc9"' [mode] [prompt]` ;
resume : `codex resume <agentSessionId> <mêmes -c> [mode]`.
Modes : default → rien ; acceptEdits → `-a never -s workspace-write` ; plan → `-s read-only` ; bypass → `--dangerously-bypass-approvals-and-sandbox`.
`agentSessionId` est inconnu au départ : il est capturé depuis le payload notify (`thread-id`, ou `thread_id`/`session_id`).

## Relais de hook (bin/cerebro-hook.mjs)

`node cerebro-hook.mjs <agent> <event> [jsonArg]`. Sort immédiatement en code 0 si `CEREBRO_SESSION_ID` ou `CEREBRO_URL` absents.
Payload : pour codex, le JSON est le **dernier argument argv** ; pour claude/grok/gemini, le JSON est lu sur **stdin** (lire jusqu'à EOF, tolérer vide / invalide → `{}`).
POST `${CEREBRO_URL}/api/hook/${CEREBRO_SESSION_ID}` avec `x-cerebro-token: $CEREBRO_TOKEN`, corps `{agent, event, payload}`,
timeout 2 s, toute erreur ignorée. **N'écrit rien sur stdout/stderr**, sort toujours avec le code 0.

## Machine à états (server/hooks.ts + sessions.ts)

Signaux fiables (→ `attention=true` + diffusion `alert` sur les transitions vers waiting/idle) :
- `Notification` : `payload.notification_type` (ou `type`) = `permission_prompt` ou `elicitation_dialog` → `waiting`, raison = `payload.message` ; `idle_prompt` (envoyé ~60 s après `Stop`) → `idle`, raison « Tour terminé », seulement si la session n'est ni `idle` ni `waiting` (filet pour un `Stop` perdu : pas de seconde alerte, et son message « Claude is waiting for your input » n'est jamais affiché) ; autre/absent : si le message contient « permission » → waiting sinon idle.
- `PreToolUse` dont `tool_name` correspond à `/ask.*user/i` → `waiting`, raison « Question ».
- `Stop` → `idle`, raison « Tour terminé ».
- codex `notify` avec `type === 'agent-turn-complete'` → `idle` (+ capture de l'id de thread).
- **OSC 9** dans la sortie PTY (`\x1b]9;<msg>(\x07|\x1b\\)`, et aussi `\x1b]777;notify;<titre>;<msg>`) : si `msg` correspond à `/approv|permission|confirm/i` → `waiting`, sinon → `idle`. Attention : la séquence peut être coupée entre deux chunks (garder un petit tampon de fin).
- `SessionStart` (grok) : capture `payload.session_id` dans agentSessionId s'il est présent.
- gemini (payload camelCase) : `SessionStart` capture `conversationId` si `agentSessionId` est encore vide ; ensuite, les événements d'une autre conversation (sous-agents) sont ignorés. `PreInvocation` → `running` (et `invocationNum === 0`, début de tour : `clearAsked`) ; `PostToolUse` → `running` ; `PreToolUse` de `ask_question` → `waiting`, raison « Question ». `Stop` : agy écrit la réponse finale dans `brain/<id>/.system_generated/logs/transcript.jsonl` juste après le hook, elle est relue (8 essais à 400 ms) tant que la dernière étape n'est pas un `PLANNER_RESPONSE` sans appel d'outil, puis `idle` « Tour terminé » avec ce message ; un tour commencé entre-temps annule cette fin. `terminationReason` autre que `NO_TOOL_CALL` : pas de lecture.
- Ne pas déclencher une nouvelle alerte si le statut et la raison n'ont pas changé.

Retour à `running` (sans alerte ; `attention=false` et `attentionReason=null`, même si la session n'a jamais été ouverte : la demande a été traitée ailleurs — Slack, autre terminal — et rien ne reste à faire) :
- `UserPromptSubmit`, `PostToolUse` ;
- une entrée utilisateur contenant `\r` alors que le statut est `waiting` ou `idle`.

Heuristique de secours : si le statut est `running` et qu'il n'y a pas de sortie PTY depuis 20 s → `idle`,
raison « Inactif (heuristique) », **sans** `attention` ni `alert`. Ce n'est pas une fin de tour : une étape d'epic dans cet état n'est jamais validée automatiquement (voir l'auto-validation).

Codex n'envoie les notifications OSC 9 que si le terminal n'a pas le focus : si l'application a activé le
mode focus (DECSET 1004, `\x1b[?1004h` observé dans la sortie), écrire `\x1b[O` dans le PTY 1,5 s après le démarrage
et chaque fois que le dernier client `/ws/term/:id` se déconnecte. Le front xterm.js envoie lui-même les focus in/out.

À la sortie du PTY : `exited`, `exitCode`, `attention=false`, message `{type:'exit'}` aux clients terminal.

## Logs

Chaque octet de sortie PTY est ajouté à `LOG_DIR/<sessionId>.log` (stream en append). Le terminal headless
(`@xterm/headless`, `allowProposedApi: true`, scrollback 5000) reçoit la même sortie ; il est supprimé quand la session sort.

## Sécurité

Écoute sur `HOST` (127.0.0.1 par défaut). Le token de session protège `/api/hook/:id`.

## UI web

Thème sombre, sobre, dense. Routage par hash ([SPEC-UI-15]) : `#/<espace>` pour la portée « Tous » et `#/p/<projectId>/<espace>` pour un projet, avec les espaces `sessions`, `tasks`, `agenda`, `topics`, `git`, `council`, `stats` et `settings` ; `#/` est l'accueil et `#/p/<projectId>` l'accueil d'un projet ; `#/s/<sessionId>` (avec `/findings`) ouvre une session et `#/c/<id>` un council ; `#/m/<machine>/…` préfixe l'une quelconque pour une machine distante. Un espace sans écran (`agenda`, `topics` jusqu'à leur écran) ouvre l'accueil de sa portée.

Cadre ([SPEC-UI-1]) : barre du haut de 40 px, rail de 56 px, zone de travail, barre d'état de 24 px.
- **Barre du haut** : sélecteur de machine (visible seulement avec une machine distante), portée, puce « prochaine réunion » (voir « Calendrier Outlook »), cloche « À traiter », « Todo », « + Session ».
- **Portée** : onglet « Tous » puis un onglet par projet (couleur du projet, pastille d'attention, `↓N` commits à tirer, nombre de sessions). Un onglet garde l'espace affiché : Git de « Tous », puis Git du projet. Les onglets défilent sur une ligne quand ils ne tiennent pas, et l'onglet courant reste visible. Réordonnables à la souris par glisser-déposer, avec un repère avant/après l'onglet survolé ; l'ordre est conservé côté serveur et partagé par les vues et les navigateurs connectés à cette machine, les nouveaux projets sont ajoutés à la fin. Les projets en pause sont derrière le bouton de pause (glisser un onglet dessus met le projet en pause, le clic droit sur un onglet propose Mettre en pause ou Reprendre). « + » crée un projet.
- **Rail** : Accueil, Sessions, Tâches, Git, Council, Stats et, en bas, Réglages ; Agenda et Topics s'y ajoutent avec leur écran. Le badge de Sessions compte les sessions à traiter de la portée. Une session ouverte allume Sessions, un council ouvert allume Council. Sous 800 px, le rail devient un tiroir que le bouton « Menu » du coin du logo ouvre.
- **Cloche** : compte les sessions `attention=true` de tous les projets ; orange quand l'une pose une question, bleue sinon. Son panneau liste ces sessions (pastille orange pour waiting, bleue pour idle) avec leur raison et les réponses directes.
- **Todo** : bouton avec le nombre de tâches restantes ; son panneau garde la liste (ajout, case, modification, suppression), relue toutes les 15 s.
- **« + Session »** : fenêtre « Nouvelle session » du projet de la portée ; avec « Tous », elle commence par un champ de recherche du projet (nom ou chemin). Les champs et la mémorisation sont ceux du formulaire de la vue projet.
- **Barre d'état** : connexion (« connecté », « reconnexion… »), Slack (panneau des alertes et des fils surveillés), Son, Notif, Advisor, Trust, Extensions (catalogue), jauges de consommation (une barre par fenêtre et par compte ; le panneau détaille réinitialisations, reconnexion et mises à jour des CLI), version. Chaque panneau s'ouvre au-dessus de la barre, se ferme par Échap ou un clic à l'extérieur.
- **Accueil et espaces** : l'accueil garde les compteurs et l'espace Sessions ; Sessions affiche la liste par parties ([SPEC-UI-5]) ; Tâches (backlog), Git (copies de travail), Council et Stats affichent les écrans existants, filtrés par la portée. Réglages d'un projet : `ProjectSettings` ; avec « Tous », une recherche de projet.
- **Liste de la portée dans la vue session** ([SPEC-UI-5]) : à gauche du terminal, une colonne liste les sessions du projet de la session ouverte (terminées comprises) par parties comme l’espace Sessions (À traiter, En cours, groupes d’epic, Inactives, En sommeil), sous un contrôle « À traiter », « Actives », « Toutes » dont le choix est mémorisé par ce navigateur (`cerebro.sessionListFilter`, « Toutes » par défaut). Chaque entrée porte la pastille de statut, le titre (une étape d’epic y est nommée « étape i/n : … », le titre complet restant en infobulle avec la raison d’attention), l’âge, l’agent, la raison d’attention ou les findings à importer, et le ratio de sous-tâches ; la barre de gauche prend le ton de l’alerte. La session ouverte est marquée (`aria-current`) et ramenée dans la zone visible à chaque changement de session ; le groupe d’epic qui la porte reste déplié. Jusqu’à 1200 px de large la colonne disparaît (le terminal garde au moins 640 px). Elle remplace la rangée d’onglets de sessions.
- **Sous-tâches d’une session** : dans le panneau Sous-tâches, chaque ligne a une poignée à six points (icône seule) qui la déplace par glisser-déposer, avec un repère avant/après la ligne survolée, choisi d’après la moitié haute ou basse. L’ordre envoyé couvre toutes les sous-tâches, masquées comprises : une sous-tâche masquée garde sa place par rapport aux autres. Poignées inactives pendant une écriture. Un refus (409 : liste changée entre-temps, par exemple par l’agent) relit la liste et affiche le message du serveur sous le panneau.
- **Vue projet** : nom + chemin, formulaire « Nouvelle session » (agent : liste des agents disponibles, mode : auto / acceptEdits / plan / bypass avec un avertissement rouge pour bypass, prompt multi-ligne, Ctrl+Entrée (ou Cmd+Entrée sur Mac) pour lancer ; agent, modèle, effort, mode et prompt sont mémorisés automatiquement par projet côté serveur via `PATCH /api/projects/:id` `{sessionDefaults: {...}}`, même avant lancement, puis repris par tous les formulaires ; les champs omis héritent des choix enregistrés, un prompt explicite reste prioritaire ; les brouillons non lancés et leurs images restent conservés dans le navigateur et sont effacés au lancement, avec le prompt mémorisé ; le champ « Nouvelle tâche » du backlog conserve de même son brouillon (texte et images) par projet, effacé dès que la tâche est créée ; un lancement ne mémorise jamais son prompt, et les modales à prompt prérempli (tâche du backlog, sélection du terminal, reviews) ne modifient ni n'effacent le prompt mémorisé), puis l'espace Sessions du projet (liste par parties, voir plus bas), où le bouton « Nouvelle session » de l'en-tête ouvre le formulaire. Pour l'agent Claude seulement, deux cases suivent le mode (`NewSessionForm`) : « Mode code » (cochée) et « Chrome » (décochée), à chaque lancement et remises à ces valeurs après lui, jamais mémorisées ; cocher l'une décoche l'autre, car Claude in Chrome n'a pas d'outils en mode code. Elles partent en `claudeOptions: {codeMode, chrome}` (lancement de session, tâche, review, epic, suite de council), sont gardées sur la session (`Session.claudeOptions`, colonne `sessions.claude_options`, reprises comprises ; `null` pour les sessions lancées sans elles et hors Claude) et deviennent `env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` (`'1'`/`'0'`) dans le `--settings` de Claude, qui prime sur `~/.claude/settings.json`, plus `--chrome` ou `--no-chrome`. Sans `claudeOptions`, rien n'est imposé. Les deux cochées ensemble → 400. Les sélecteurs de modèle et d'effort n'ont pas de choix « défaut » : la valeur affichée est toujours explicite et correspond à celle que `parseTuning` lance (modèle `AgentCatalog.defaultModel`, effort `defaultEffort`).
- Refonte : le formulaire de la vue projet disparaît au profit de la fenêtre « Nouvelle session » ([SPEC-UI-10]) au lot 2, étape C.
- **Vue session** ([SPEC-UI-5]) : trois colonnes, la liste de la portée (ci-dessus), le centre et l’inspecteur. L’en-tête du centre tient sur une ligne : pastille de statut, titre renommable (double-clic ou crayon), Arrêter ou Reprendre (si exited et agentSessionId), pastilles agent, modèle, effort, mode, compte Claude, dossier et branche (un clic ouvre le détail de provenance), démarrage, puis « Rattacher une tâche… » ou la pastille « Backlog · n/m » quand des tâches du backlog sont confiées à la session, Protéger (bouclier), épingle et les boutons Fichiers, nom pour les pairs, Code review, Commit / push, Council et Redimensionner. La suppression ne s’y trouve plus : elle est dans les listes. Quand la largeur du centre manque, l’en-tête retire d’abord le compte et le démarrage, puis l’effort, le mode, la copie de travail, l’epic et les extensions, puis le modèle, puis « Rattacher une tâche… » (qui reste dans l’onglet Backlog) ; le bouton « Détails de la session » (trois points) apparaît dès que l’une de ces pastilles manque et les énumère toutes. L’agent, le dossier et la branche restent. Sous l’en-tête viennent la raison d’attention, les erreurs, l’avis d’une copie nettoyée,
  puis le terminal xterm.js plein espace (FitAddon + ResizeObserver, WebLinksAddon, police monospace 13 px), connecté à `/ws/term/:id`,
  qui reçoit le focus à l'ouverture, avec la barre de sélection (« Nouvelle session », « Ajouter au backlog », « Copier ») et le champ « Envoyer un message ». Ouvrir la session appelle `POST /api/sessions/:id/seen`. Échap seul dans le terminal
  est intercepté par Cerebro et ramène à la vue du projet de la session (accueil si projet inconnu) ; Maj+Échap envoie la touche à la session.
  L’inspecteur est une colonne permanente à droite, qui ne recouvre ni ne pousse le terminal : choisir un onglet change son contenu, jamais la largeur du terminal. Onglets Suivi (sous-tâches de la session), Backlog, Slack, CI et Findings ; seul l’onglet choisi est monté. Chaque onglet affiche en badge son décompte (sous-tâches terminées sur total, tâches du backlog terminées sur total, fils Slack surveillés, surveillances de pipelines, findings à importer) ; le badge passe à l’orange quand quelque chose attend l’utilisateur (sous-tâche bloquée, lecture Slack en échec, pipeline en échec, findings à importer). `#/s/<id>/findings` ouvre l’onglet Findings. L’onglet Topics s’y ajoute au lot 7.
- **Alertes** : connexion permanente à `/ws/events` (reconnexion automatique). Demander la permission
  Notification au premier clic utilisateur. Sur `alert` : `new Notification('Cerebro — <agent> attend', {body: raison + titre, tag: session.id})`,
  dont le clic fait `window.focus()` et navigue vers `#/s/<id>` ; ne pas notifier si cette session est déjà ouverte et la fenêtre visible.
  Le titre de l'onglet affiche le nombre de sessions qui arrêtent l'utilisateur : `(2) Cerebro`. C'est le décompte unique (`attentionCounts`, `web/src/format.ts`) que suivent aussi le favicon, la cloche, le badge Sessions du rail, les onglets de portée, les machines et les groupes d'epic : une session compte tant qu'elle attend une autorisation ou une réponse (`status` à `waiting`), que son alerte ait été lue ou non, quand l'alerte de sa fin de tour n'est pas lue, ou quand des findings restent à importer ([SPEC-UI-3]). Petit bip (WebAudio) optionnel avec bouton muet dans la barre d'état (préférence en localStorage, accès protégé par try/catch).

---

# Fonctions complémentaires

Déjà fait (ne pas casser) : détection à l'écran des dialogues (`inspectScreen` dans sessions.ts : dialogues de
confiance (dont « Do you trust the contents of this directory? » de grok), menus numérotés, y/n → `waiting` avec la question comme raison ; en buffer normal, seules les 15 dernières lignes non vides sous la dernière ligne de saisie `❯`/`›` sont examinées), dédoublonnage des alertes, filtrage des
fils codex auxiliaires (title generation), journal des hooks `DATA_DIR/hooks.jsonl` (rotation à 20 Mo, 3 archives `.1`…`.3`, `server/hook-log.ts`),
`GET /api/sessions/:id/screen` → `{lines: string[]}` (dernières lignes texte de l'écran vivant, `[]` si la session est terminée). Avec `?lines=N` (1 à 200) : les N dernières lignes du buffer, scrollback compris, mises en page comme à l'écran (indentation et lignes vides internes gardées) ; utilisé par l'écran de session de la vue mobile.

## Serveur

- `PATCH /api/sessions/:id` `{title}` → `Session` (renommer ; titre non vide, 120 car. max).
- `PATCH /api/projects/:id` `{name?, path?}` → `Project` (même validation que la création) ; diffuse `{type:'projects'}`.
- `POST /api/sessions/:id/input` `{data}` → 204 : écrit dans le PTY comme une frappe (même logique que le ws, y compris
  le retour à `running` sur `\r`) ; 409 si la session n'est pas vivante. Sert aux boutons de réponse rapide.
- `POST /api/sessions/:id/resize` `{cols, rows}` (entiers de 1 à 1000) → 204 : impose cette taille au PTY comme un `resize`
  du ws, et les terminaux ouverts la reçoivent en `{type:'size'}` ; 400 si une dimension est invalide, 409 si la session
  n'est pas vivante. Sert à la vue mobile, qui n'ouvre pas de terminal.
- Fichiers du dossier de travail d'une session (`server/session-files.ts`), pour le panneau « Fichiers » de la vue session. Le dossier est celui où l'agent travaille : sa copie isolée, sinon le dossier du projet ; 409 « La copie de travail de cette session a été supprimée. » si la copie a été retirée (jamais de repli sur le dossier du projet). `GET /api/sessions/:id/files` → `{files: string[], truncated: boolean}`, chemins relatifs triés. Dans un dépôt Git : fichiers suivis et non suivis, ignorés exclus (`git ls-files --cached --others --exclude-standard`), sans doublon. Hors Git : parcours du dossier, sans les entrées cachées (nom commençant par `.`, dont `.env` et `.git`) ni `node_modules`, liens symboliques vers un fichier inclus, liens vers un dossier non suivis ; arrêté à 5 000 fichiers avec `truncated: true`, que le panneau signale. `GET /api/sessions/:id/file?path=<chemin relatif>[&known=<version>]` → `{path, version, content}`, ou `{path, version, unchanged: true}` quand `known` vaut la version actuelle (`version` : SHA-256 du contenu). Le chemin doit pouvoir figurer dans la liste ci-dessus (hors Git, quelle que soit la borne de 5 000) et son chemin réel rester dans le dossier (lien symbolique qui en sort refusé) : 404 sinon, ce qui exclut chemins absolus, `..` et fichiers ignorés (`.env`). 413 au-delà de 1 Mio, 415 pour un fichier binaire (octet nul dans les 8 premiers Kio).
- `GET /api/projects/:id/git` → `{branch: string|null, dirty: number, ahead: number|null}` via `git -C <path>`
  (`branch --show-current`, `status --porcelain` compte les lignes) ; `{branch:null, dirty:0, ahead:null}` si ce n'est pas un dépôt.
- Option `CEREBRO_BIND_TOKEN` : si définie, toutes les routes `/api/*` (sauf `/api/hook/*`) et `/ws/*` exigent
  `?token=<valeur>` ou l'en-tête `authorization: Bearer <valeur>` ; un cookie `cerebro_token` (httpOnly, SameSite=Strict)
  est posé quand le token arrive en query sur la page `/`, pour que l'UI fonctionne ensuite sans rien changer côté front.
  Utile si on écoute sur le réseau local (`CEREBRO_HOST=0.0.0.0`).
- Arrêt propre sur SIGINT/SIGTERM : fermer les connexions et la base, puis sortir ; les agents continuent
  (voir « Sessions persistantes »).
- `scripts/cerebro.service` : unité systemd **utilisateur** d'exemple (`ExecStart=/usr/bin/env node server/index.ts`,
  `WorkingDirectory` à adapter, `Restart=on-failure`) + section README pour l'installer (`systemctl --user`).
- Script npm `"start:prod": "npm run build && npm start"`.
- `npm run dev` (`scripts/dev.mjs`) : serveur + Vite ; le serveur est relancé 150 ms après le dernier changement
  `.ts/.mts/.js/.mjs/.cjs/.json` dans `server/`, `shared/` ou `bin/` (une surveillance par dossier, sous-dossiers compris).
  Avant le premier démarrage, et avant chaque redémarrage dont la rafale de changements touche `server/` ou `shared/`
  (migrations et semis), une fois l'ancien serveur arrêté : copie de `$CEREBRO_DATA_DIR/cerebro.db` par `VACUUM INTO`
  (`scripts/db-backup.mjs`, connexion en lecture seule, attente de verrou de 5 s) vers
  `$CEREBRO_DATA_DIR/backups/cerebro-<date ISO UTC, « : » et « . » remplacés par « - »>.db` (dossier en 0700), écrite sous
  `<nom>.partial` puis renommée. Rotation ensuite : les 5 copies les plus récentes et, sur 24 h, la plus ancienne de chaque
  heure UTC ; les `.partial` de plus d'une heure sont supprimés, les autres fichiers jamais. Sans base, pas de copie. En
  cas d'échec, une ligne rouge dans le terminal, et le serveur démarre quand même. Le dossier de données suit la règle de
  `DATA_DIR` (`server/config.ts`) ; `tests/db-backup.test.mjs` compare les deux et lance `scripts/dev.mjs`, copié dans un
  dossier temporaire avec un serveur et un Vite factices.
- `npm run db:backup` : la même copie à la demande, par exemple avant de relancer `npm start` sur un code mis à jour.
- Port de Vite : `CEREBRO_VITE_PORT` (entier de 1 à 65535, 5173 par défaut ; une autre valeur arrête le démarrage avec un message, comme `CEREBRO_PORT`) est lu par `server/ports.ts` (`VITE_DEV_PORT`), que `web/vite.config.ts` (`server.port`) et la liste des origines admises (`server/origin.ts`) reprennent : une seconde instance tourne à côté de la première. Test : `tests/vite-port.test.mjs`. [SPEC-DEV-5]
- Hooks des agents : quand `CEREBRO_SKIP_AGENT_HOOKS` est définie (quelle que soit sa valeur), `buildServer` n'écrit ni `~/.grok/hooks/cerebro.json` ni `~/.gemini/config/plugins/cerebro/` (`installGrokHook`, `installGeminiHook`) : ces fichiers sont communs à toutes les instances de la machine et nomment le relais de celle qui les a écrits en dernier. Test : `tests/skip-agent-hooks.test.mjs`. [SPEC-DEV-5]
- Instance de test de la refonte : `npm run dev:refonte` (`scripts/refonte-dev.mjs`) lance `scripts/dev.mjs` avec `CEREBRO_DATA_DIR=~/.cerebro-refonte`, `CEREBRO_PORT=4318`, `CEREBRO_VITE_PORT=5174` et `CEREBRO_SKIP_AGENT_HOOKS=1`, sans aucune autre variable `CEREBRO_*` de son environnement (jeton et URL de session, jeton de liaison, identifiants Slack). Avant tout lancement, `scripts/refonte-guard.mjs` refuse le dossier de données de l'instance principale (`~/.cerebro`, celui que nomme son fichier `env`, l'un de leurs sous-dossiers ou un dossier qui les contient, sous toutes les écritures et par lien symbolique), le port 4317 et un dossier qui contient un `remotes.json`. Options : `--data-dir`, `--port`, `--vite-port` (les refus se vérifient avec elles) et `--dry-run` (affiche le plan sans rien lancer). Tests : `tests/refonte-guard.test.mjs`, `tests/refonte-dev.test.mjs` (toujours en `--dry-run`). [SPEC-DEV-5]
- Base de test : `node scripts/refonte-test-base.mjs [--yes]` supprime `~/.cerebro-refonte` (confirmation, ou `--yes` ; un autre `--data-dir` n'est supprimé que vide ou marqué `.refonte-test-base` ; refus si le port 4318 écoute), crée une base neuve avec le code du worktree, puis trois projets de test (noms inventés) sur des dépôts Git jetables de `<données>/repos/`, avec epics, tâches, dépendances et todos ; aucun projet ne pointe vers un dossier réel. Elle écrit `<données>/env` (0600) avec la seule `CEREBRO_CALENDAR_ICS_URL` de `~/.cerebro/env`, lu sans être modifié ni affiché, et aucun jeton Slack. Les plafonds bas n'y sont pas : leurs colonnes viennent au lot 5 ([SPEC-PL-5]). `node scripts/refonte-test-base.mjs --add-sessions` ne reconstruit rien : il ajoute à la base existante, ou remplace, des sessions inventées (`SESSION_SCENARIO` : treize sessions de tous statuts, des sous-tâches, un rapport de review, deux epics avec leur exécution) dont les identifiants commencent par `demo-`. Aucun processus ne tient ces sessions et le serveur ferme au démarrage celles qui ne sont pas terminées : l'option se lance instance démarrée, et de nouveau après un redémarrage. Test : `tests/refonte-test-base.test.mjs`. [SPEC-DEV-5]
- Répétition d'une migration : `node scripts/refonte-rehearse.mjs <copie>` (copie faite par `sqlite3 -readonly ~/.cerebro/cerebro.db ".backup <dossier temporaire>/cerebro.db"`) refuse la base de l'instance principale, recopie le fichier dans un dossier privé supprimé à la fin, l'ouvre avec `CerebroDatabase` du worktree (migrations et semis), vérifie `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, qu'aucune ligne n'est perdue, les invariants du lot (`LOT_INVARIANTS`, vide au lot 0), qu'une seconde ouverture ne change rien et que le schéma égale celui d'une base neuve du même code (tables, colonnes, clés étrangères, CHECK, UNIQUE, index, déclencheurs). L'ordre des colonnes et le texte SQL (guillemets d'identifiants ignorés) ne sont que signalés. Sur une copie de la base réelle avec le code de `master` : 27 tables, 16 index et 3 déclencheurs identiques, ordre des colonnes différent dans `projects`, `sessions` et `tasks`, texte SQL différent dans `projects`, `session_tasks`, `sessions` et `tasks`. Test : `tests/refonte-rehearse.test.mjs`. [SPEC-DEV-3]
- Gabarits de schéma sans données pour les tests de migration : `tests/fixtures/schema-master-fresh.sql` (base neuve de `master`) et `tests/fixtures/schema-real.sql` (base de l'instance principale, ordre des colonnes et texte SQL réels), créés par `createFromTemplate` (`tests/fixtures/schema-templates.mjs`). Test : `tests/schema-templates.test.mjs`. [SPEC-DEV-4]
- Connexions vers les machines de `remotes.json` (`server/peer-network.ts`) : la synchronisation (`PeerSync`) passe par
  `remoteRequest` (http/https.request, pas fetch, qui n'accepte pas de
  `lookup` ; pas de redirection suivie), les relais HTTP et WebSocket de la passerelle (`/m/<id>/api|ws|vscode`) par
  l'option `lookup`. Toutes résolvent le nom par `peerResolver` : getaddrinfo, que le pool libuv n'exécute que deux
  à la fois pour tout le processus et n'annule jamais ; une seule résolution en cours, tous pairs confondus (file dans
  l'ordre d'arrivée), une seule par nom ; nom résolu gardé 60 s, puis resservi pendant sa nouvelle résolution (5 min
  au plus) ; échec gardé 1 min, doublé à chaque échec suivant jusqu'à 5 min : d'ici là, les connexions échouent
  aussitôt (`PeerLookupError` « Nom <hôte> non résolu (<code>) »), et une tentative relancée après ce délai n'est pas
  attendue ; une première résolution est attendue 4 s au plus (`ETIMEOUT`), puis continue et garde sa place jusqu'à
  son terme. Un pair injoignable n'occupe ainsi qu'un des deux emplacements, une fois par délai d'échec : les autres
  résolutions du serveur (slack.com, registre npm, API Anthropic) gardent l'autre. Écarté : dns.resolve* (c-ares,
  hors pool), qui ignore le fichier hosts, mDNS et les domaines de recherche, et ne résout pas mieux un nom que le
  serveur DNS ne sert plus ; une résolution propre à Slack, qui demanderait un dispatcher undici pour fetch. Tests :
  `tests/peer-resolver.test.mjs`, `tests/peer-dns-starvation.test.mjs` (pool simulé à deux emplacements, deux pairs
  non résolus, envoi Slack en moins d'une seconde), `tests/remote-gateway.test.mjs` (machine déclarée par son nom :
  relais HTTP et WebSocket par le résolveur).
- Projet commun à plusieurs machines (même nom, même `origin` git) : la machine qui détient le claim du nom (`PeerSync.owns`, `server/peers.ts`) envoie sur Slack les résultats des opérations qu'elle lance sur le projet (`SlackAlerts.sendOperationResult`). Une machine sans le claim n'envoie pas les résultats des siennes, aucune autre ne les envoie à sa place et un résultat reste sur la machine qui l'a produit (comportement d'avant la refonte, `tests/notifications.test.mjs`). Sans claim, ou si le même nom désigne un autre dépôt sur l'autre machine, chacune envoie les siens, et rien n'est annoncé. Le claim vient du projet apparu le plus récemment (choix automatique, avertissement dans `GET /api/peer/notices` et message Slack) ou du bouton « Slack » de l'en-tête projet (`POST /api/projects/:id/slack/acquire`). Le claim `' general'` (envoyé par une machine plus ancienne ou lu dans un `peers.json` plus ancien) et la liste `announced` d'un `peers.json` plus ancien sont ignorés à la lecture ([SPEC-SL-2]).

## Interface

Refonte : accueil, panneau « À traiter » et vue projet réorganisés au lot 2 ([SPEC-UI-2] à [SPEC-UI-5], `docs/refonte/spec-interface.md`) ; la vue mobile garde ses écrans ([SPEC-UI-13]).

- Vue session desktop : champ « Envoyer un message » sous le terminal, qui envoie le texte puis `\r` (deux envois séparés de 150 ms, sinon certaines TUI ignorent l'Entrée collée au texte) par le ws du terminal ouvert. Pas de boutons de touches rapides : retirés volontairement du desktop (inutilisés sur un laptop), ils n'existent que dans la vue mobile.
- Vue session desktop, panneau « Fichiers » : bouton « Fichiers » (`aria-pressed`) dans les boutons de l'en-tête ; ouvre à gauche du terminal un panneau qui lit les fichiers du dossier de travail de la session (routes ci-dessus). Largeur réglable en glissant sa bordure droite (240 px à 70 % de la zone, double-clic pour 40 %), ouverture et largeur mémorisées par ce navigateur, fichier ouvert mémorisé par session. Le bouton et le panneau sont masqués sous 800 px. Choix du fichier : arbre du dossier (`fileTree`, `treeRows`, `web/src/session-files.ts`), répertoires avant fichiers, chacun trié par nom, nom seul indenté selon la profondeur. Un clic sur un répertoire le déplie ou le replie (`aria-expanded`). À l'ouverture du panneau, tout est replié sauf les répertoires du fichier ouvert ; ouvrir un fichier déplie ses répertoires ; l'état déplié dure tant que le panneau (ou l'onglet mobile) reste monté. Champ de recherche (focalisé seulement quand l'utilisateur clique sur le chemin du fichier ouvert ou sur « Fermer » ; à l'ouverture de la vue, le terminal garde le focus) : l'arbre ne garde que les fichiers dont le chemin contient la recherche (sous-chaîne, sans casse, 200 fichiers au plus avec « précisez la recherche ») et leurs répertoires, tous dépliés ; ils restent repliables jusqu'au prochain changement de la recherche. Entrée ouvre le premier fichier affiché dans l'arbre. Cliquer sur le chemin du fichier ouvert affiche la liste, « Retour » rouvre ce fichier ; « Fermer » ferme le fichier (oublié pour cette session) et revient à la liste ; la liste est lue à l'ouverture du panneau et par « Actualiser », présent quand la liste est affichée. Lecture : source numérotée en monospace, lignes longues repliées. Un fichier `.md` ou `.markdown` est rendu par `Markdown` (`web/src/Markdown.tsx`, `sourceLines`, titres `#` en h1) : chaque bloc porte ses lignes source (`data-line`, et `data-line-end` s'il en couvre plusieurs) et affiche son premier numéro dans la même gouttière ; un élément de liste couvre sa ligne et ses lignes de suite, un bloc de code numérote chacune de ses lignes, un tableau numérote le bloc. Le bouton « Source » / « Rendu » bascule entre les deux lectures. Sans `sourceLines`, le rendu Markdown reste celui des rapports de council. Le fichier ouvert est relu toutes les 2 s tant qu'il est affiché (panneau ouvert, hors recherche) et l'onglet visible (avec `known`) : l'affichage n'est remplacé que si la version change, ce qui préserve la sélection en cours. Sélectionner du texte dans le fichier fait apparaître « Citer dans le message », actif tant que la session vit : il ajoute au champ « Envoyer un message » (après un espace si le champ n'est pas vide) `chemin:L12-L14 « extrait »` (chemin relatif au dossier de la session ; lignes de la première à la dernière ligne source des blocs touchés par la sélection, sans celui où elle s'arrête tout au début, cas du triple-clic ; `L12` seul pour une ligne ; extrait ramené à une ligne, espaces repliés, coupé à 200 caractères avec « … »), puis place le curseur à la fin du champ pour taper la consigne. Les erreurs de lecture s'affichent dans le panneau.
- Vue mobile `/mobile`, écran de session `#/s/<id>` : ne monte jamais le terminal xterm, qui réclamerait la taille du PTY à chaque focus. Le PTY prend la taille du cadre de l'écran (colonnes et rangées à la police 11 px de `.m-screen`, mesurées sur une copie invisible du cadre) par `POST /api/sessions/:id/resize` : à l'ouverture, au retour au premier plan, avant chaque envoi et quand la largeur du cadre change (rotation). Les rangées gardent le maximum vu sur l'écran, pour que le clavier virtuel ne fasse pas rapetisser la TUI. Le desktop affiche alors la session à cette taille avec le bandeau « Dimensions imposées par un autre écran » et la reprend dès un clic, une frappe ou le retour du focus dans son terminal. Lecture par `GET /api/sessions/:id/screen?lines=120` toutes les 2 s (en pause onglet caché, plus une relecture 250 ms après chaque envoi), défilement collé en bas sauf si l'utilisateur a remonté. Écriture par `POST /api/sessions/:id/input` : boutons `Entrée`, `Échap`, `↑` (`\x1b[A`), `↓` (`\x1b[B`), `1`, `2`, `3`, `y`, `n`, `Ctrl+C` (envoie `\x03` après un délai de rétractation de 5 s, abandonné si l'écran est quitté) et zone de consigne multiligne (texte puis `\r` 150 ms plus tard). Reprendre si la session est terminée, Arrêter (délai de 5 s) sinon. Disposition : voir « Vue mobile, écran de session ». « Commit / push » (« Commit / push du projet » quand la session travaille dans le dossier partagé) lance le commit automatique de la session comme le desktop, push compris. La page projet `#/p/<id>` (onglets : voir « Vue mobile, page projet ») a un onglet Git qui interroge `GET /api/projects/:id/git` toutes les 10 s : branche, fichiers modifiés, commits à pousser, « Un seul commit » et « Un commit par intention » (poussés seulement si « Push auto » est coché), « Push » et la case « Push auto » ; code review et aperçu des commits restent sur la version complète. L'attention est acquittée à l'ouverture et à chaque nouvelle alerte, page visible. L'onglet « À traiter » de l'accueil liste les sessions `isAwaiting` de tous les projets, puis celles en cours ; les findings en attente n'y comptent pas. Sous la barre du haut, sur tous les écrans, le sélecteur de machines du desktop (`MachineSwitcher`) bascule vers l'accueil d'une autre machine (`#/m/<id>/`) ; absent sans machine distante.
- Vue mobile, images jointes : sous la consigne de l'écran de session et sous le prompt de « Nouvelle session » (page projet), deux boutons à icône seule : « Joindre des images » (`accept` PNG, JPEG, GIF et WebP, sélection multiple) et « Prendre une photo » (`accept="image/*"` et `capture="environment"` : appareil photo dans un navigateur mobile ; dans l'application Android, Capacitor ne tente l'appareil photo que pour ce type exact et, faute d'entrée `<queries>` pour `IMAGE_CAPTURE` dans le manifeste, retombe sur le sélecteur de fichiers à partir d'Android 11). Chaque image ajoute `[Image #n]` à la fin du texte, dans l'ordre de sélection, et part aussitôt (`POST /api/sessions/:id/attachments` pour la consigne, `POST /api/projects/:id/attachments` pour le lancement) ; vignettes retirables sous les boutons (retrait de 32 px), un jeton effacé retire l'image, l'envoi ou le lancement attend la fin des envois puis remplace chaque jeton par le chemin du fichier. La photo est envoyée en taille réelle. Un format refusé (HEIC d'un téléphone) affiche sous le champ le message du serveur « Image PNG, JPEG, GIF ou WebP attendue » : les routes d'images lisent tout type `image/*` et refusent elles-mêmes, plutôt que le 415 de Fastify.
- Vue mobile, onglets à balayage : l'accueil, la page projet et l'écran de session répartissent leur contenu en onglets (`SwipeTabs`, `web/src/mobile/SwipeTabs.tsx`). Un onglet se choisit par un tap sur la barre d'onglets ou par un balayage horizontal sur les panneaux : le geste est décidé horizontal au-delà de 10 px s'il est plus horizontal que vertical (sinon il reste au défilement vertical), suit le doigt, et change d'onglet au relâcher au-delà de 60 px, vers le voisin seulement ; au premier et au dernier onglet il est freiné au tiers et ne change rien. Un geste qui part d'un champ (`textarea`, `input`, `select`) ne change jamais d'onglet ; un balayage relâché sur un lien ou un bouton ne le déclenche pas. Tous les panneaux restent montés (brouillon, images jointes et position de défilement conservés), les inactifs hors champ et `inert`. `touch-action: pan-y pinch-zoom` sur toute la zone des panneaux, zones qui défilent comprises. En conséquence, les blocs de code Markdown y passent à la ligne au lieu de défiler horizontalement, et un tableau Markdown large garde son propre défilement horizontal (`pan-x pan-y`). Transition de 220 ms, supprimée avec `prefers-reduced-motion`.
- Vue mobile, accueil : onglets « À traiter », « Projets » (pastille `↓N` des projets à mettre à jour) et « Councils », sans titre répété dans le panneau. Chaque carte de session qui attend l'utilisateur nomme l'action attendue en haut à droite (`expectedAction`, `web/src/mobile/todo.ts`) : « Répondre » (session `waiting`, sauf autorisation), « Autoriser » (session `waiting` dont le détail est une autorisation), « Relire » (tour terminé ou session terminée qui garde l'attention). La validation d'étape d'epic n'a pas de libellé propre : elle dépend du run de l'epic, et le bouton « Valider l’étape et poursuivre » sous la carte la nomme déjà. Sous une autorisation, les touches s'intitulent « Accepter (Entrée) » et « Refuser (Échap) » (`AttentionDetail` avec `explicitKeys` ; la file « À traiter » du desktop garde « Entrée » et « Échap »).
- Vue mobile, page projet : onglets « Sessions » (pastille : nombre de sessions à traiter en orange, sinon nombre de sessions actives), « Lancer » (formulaire de lancement complet), « Backlog » (pastille : tâches ouvertes) et « Git » (pastille `↓N` des commits à tirer, projet non en pause). L'onglet choisi est retenu par projet dans la vue mobile ouverte : revenir d'une session ramène au même onglet. Épingler et mettre en pause deviennent deux boutons à icône seule de la barre du haut (« Épingler ce projet » / « Désépingler ce projet », « Mettre en pause » / « Reprendre ce projet », `aria-pressed`) ; leur échec s'affiche en bandeau sous la barre.
- Vue mobile, écran de session : sous l'état, le projet et l'agent, onglets « Réponse », « Terminal », « Demandes » et « Fichiers », puis la consigne (champ, galerie, appareil photo, « Envoyer ») fixée en bas, hors des onglets, tant que la session vit. « Réponse » défile : question de l'agent (options numérotées avec leur description, réponse en un tap) ou autorisation (outil, commande, « Accepter (Entrée) », « Refuser (Échap) ») tant que la session est `waiting` ; sinon le dernier message du tour rendu en Markdown, avec « Valider l’étape et poursuivre » pour une étape d'epic à valider ; sinon une indication qui renvoie au Terminal ; puis « Commit / push » et « Arrêter » ou « Reprendre ». Le dernier message est gardé jusqu'à 4 000 caractères (`TURN_MESSAGE_MAX`, `server/hooks.ts`, au lieu de 600 ; Slack reçoit toujours le message brut). « Terminal » ne défile pas : l'écran prend toute la hauteur libre (le gabarit qui mesure la taille imposée au PTY y vit, que l'onglet soit affiché ou non), puis les touches (`quickKeyGroups`, `web/src/mobile/keys.ts`). Quand la session attend, une première rangée met en avant les touches utiles : numéros des options d'une question (au plus 3) puis Entrée et Échap ; 1, 2, 3, Entrée et Échap pour une autorisation ; Entrée, Échap, y et n pour une autre attente ; les autres touches restent affichées sur une seconde rangée, plus discrète ; Ctrl+C n'est jamais en avant. Sans attente, les dix touches en deux rangées. L'écran s'ouvre sur « Réponse » s'il y a une question, une autorisation ou un dernier message à lire, ou si la session est terminée, sinon sur « Terminal ». « Demandes » défile et liste, de la plus récente à la plus ancienne, les 20 dernières demandes envoyées à l'agent, quelle qu'en soit la source (lancement, desktop, mobile, Slack) : `GET /api/sessions/:id/requests` → `{requests, complete}` (`readSessionRequests`, `server/transcripts.ts`), lu dans le transcript de l'agent (mêmes règles que `GET /api/sessions/:id/transcript`, sans fusionner deux demandes consécutives) ; sans transcript (`complete: false`), seule la demande de lancement, avec la mention « Historique de l’agent introuvable ». Lecture à l'affichage de l'onglet, puis à chaque envoi depuis l'écran et à chaque changement de statut tant qu'il est affiché. Une demande longue (plus de 280 caractères ou 4 lignes) est coupée à 4 lignes avec « Afficher tout » / « Réduire ». « Réutiliser » (session vivante) ajoute la demande au champ de consigne, après le brouillon en cours séparée d'une ligne vide, sans l'envoyer, et y place le curseur. « Fichiers » reprend le panneau « Fichiers » de la vue session desktop (`SessionFilesBrowser`, `web/src/SessionFiles.tsx` : arbre repliable, recherche, « Retour », « Fermer », « Actualiser », source numérotée ou Markdown rendu, relecture toutes les 2 s, fichier ouvert mémorisé par session), sans largeur réglable ; la liste est relue à chaque affichage de l'onglet et rien n'est lu tant qu'il est caché ; revenir à la liste ne focalise pas la recherche (le clavier virtuel s'ouvrirait). Une sélection dans le fichier fait apparaître « Citer dans la consigne » en bas de l'onglet, actif tant que la session vit : la citation, au format du desktop, s'ajoute au champ de consigne après un espace, puis le curseur s'y place ; le bouton agit dès l'appui (le tap efface la sélection avant le clic).
- Titre de session renommable (double-clic ou icône crayon → champ, Entrée valide, Échap annule) via `PATCH`.
- Vue projet : afficher la branche git et le nombre de fichiers modifiés (`GET /api/projects/:id/git`, rafraîchi toutes
  les 10 s tant que la vue est ouverte) ; bouton éditer le projet (nom, chemin) via `PATCH`.
- Panneau « À traiter » de la cloche : sous chaque session en attente, afficher en petit la raison.
- Espace Sessions ([SPEC-UI-5], `web/src/sessions/`) : la raison de l'attente se lit en petit sur la ligne de la session (`attentionHeadline`, `web/src/attention-items.ts`). Après un survol de 350 ms (ou dès que le focus entre dans la ligne), une session en attente montre dans une fenêtre monospace les ~8 dernières lignes de `GET /api/sessions/:id/screen` (aperçu sans ouvrir la session ; la fenêtre ne prend jamais le pointeur à la ligne). Pendant le survol ou le focus, la ligne montre ses actions : `Entrée` / `Échap` pour une session en attente (via `POST /api/sessions/:id/input`), « Marquer comme lu » pour un tour terminé pas encore lu, Arrêter, Reprendre, Supprimer et la protection.
- Libellés des modes : `default` n'est plus proposé et se lit `auto` (`normalizeMode`, côté client et serveur) ; `auto` est le mode par défaut, `acceptEdits` = « Accepter les éditions »,
  `plan` = « Plan / lecture seule », `bypass` = « Bypass (aucune confirmation) ».
- Page d'accueil `#/` : compteurs (en cours / en attente / inactives), puis l'espace Sessions de tous les projets, et bouton créer un projet si aucun.
- L'espace Sessions (accueil filtré et page projet : `web/src/sessions/`, [SPEC-UI-5]) range les sessions en parties : À traiter (ce que compte la cloche, `needsAttention`), En cours (démarrage ou travail), les groupes d'epic, Inactives, En sommeil (inactives depuis plus d'une heure, sans findings à importer) ; une partie vide n'est pas dessinée. Colonnes Session, Projet (seulement quand la liste mêle plusieurs projets), Suivi (mini-barre et `n/m` des sous-tâches terminées sur celles qui ne sont pas annulées, `Session.subtasks` ; « N ouvertes » face à une machine qui ne le sert pas ; « — » sans sous-tâche) et Activité (durée courte : « 4 min », « 3 h », « 2 j »). Les sessions gardent l'ordre de création du store : seul un changement de partie déplace une ligne, jamais l'activité. « Purger » (partie En sommeil) supprime une à une les sessions en sommeil listées, ni protégées ni porteuses de sous-tâches non terminées, délai d'annulation de 5 s ; un échec s'affiche au-dessus de la liste.
- Groupes d'epic de l'espace Sessions : les conversations issues d'un même epic sont regroupées sous un en-tête repliable : nom, nombre de sessions, compteurs « en cours » et « à traiter » visibles même replié. Un groupe vient après « En cours » et prend la place de sa session la plus récente parmi les autres groupes ; ses sessions ne sont jamais listées ailleurs. Le repli est mémorisé par navigateur et machine ; les groupes dont toutes les sessions sont arrêtées et sans attention sont initialement repliés. Un badge rappelle l'epic dans la conversation et dans « À traiter ». L'origine est conservée après renommage de la session, relance d'une tâche ou nettoyage du backlog ; les sessions existantes sont rattachées par leurs tâches ou leur marqueur d'exécution, jamais par ressemblance de titre. « Supprimer les sessions » (`DELETE /api/epics/:id/sessions`, bouton à délai d'annulation) supprime les sessions non protégées dont `Session.epic.id` vaut l'epic, même supprimé, et renvoie `{ deleted, kept }` ; 409 tant qu'une exécution de l'epic est active. Les boutons « Review de l'epic » et « Ajouter une étape de review » ne sont plus dans l'en-tête du groupe : ils restent dans le bloc de l'epic du backlog.
- `Session.pendingFindings` compte les findings non importés de tous ses rapports, calculés depuis `review_reports` et `finding_imports` (anciens rapports inclus, défaut 0 pour les anciennes machines). Les listes signalent ce nombre avec un lien `#/s/:id/findings` ouvrant directement le panneau, également présent sur le groupe d’epic même replié. Les reviews arrêtées restent visibles sur l’accueil et dans « À traiter » ; la consultation ne consomme pas les findings et la purge en sommeil les conserve. Après chaque import, le nombre restant est rediffusé par événement `session` : badge, accent de ligne, total d’epic et attention due aux findings disparaissent à zéro. Un nouveau rapport publié via l’UI ou `cerebro-findings` diffuse `findings-available` pour le compteur et la notification de bureau (préférences existantes, sans répétition sur un rapport identique), aussi sur les machines surveillées. Le sélecteur de destination et le bouton d’import sont regroupés en pied de rapport.
- `Session.subtasks` (`{ done, total }`, facultatif) donne le suivi de la session pour la colonne « Suivi » de l'espace Sessions ([SPEC-UI-5]) : `done` compte les sous-tâches terminées, `total` toutes celles qui ne sont pas annulées (à faire, en cours, bloquées et terminées). Il est calculé par la requête qui calcule déjà `openSubtasks` (`SESSION_SELECT`, `server/db.ts`) et rediffusé avec la session à chaque changement de sous-tâche. Une machine antérieure ne le sert pas : l'analyse partagée (`parseSession`) laisse alors le champ absent, comme pour une valeur illisible, et l'interface montre `openSubtasks`.
- Responsive : en dessous de 800 px, le rail des espaces devient un tiroir (bouton menu) et le terminal prend toute la largeur : la vue session y perd la liste de la portée et l’inspecteur (la liste disparaît déjà jusqu’à 1200 px).
- Si une requête reçoit 401, afficher un écran « Token requis » avec un champ qui recharge `/?token=…`.

---

# Sessions persistantes

Arrêter, redémarrer ou faire crasher le serveur ne tue pas les agents. Seuls « Arrêter »,
« Supprimer » (session ou projet) ou la fin naturelle de l'agent terminent une session.

## Processus « holder » (server/holder.ts)

Un processus Node **détaché par session** possède le PTY. Lancé par le serveur via
`spawn(process.execPath, [join(ROOT,'server','holder.ts'), configPath], { detached: true, stdio: 'ignore' }).unref()`
(stdio ignoré ; les erreurs du holder vont dans `DATA_DIR/sessions/<id>.holder.log`).

Fichiers par session dans `DATA_DIR/sessions/` (répertoire créé en 0700) :
- `<id>.config.json` (0600) : `{cmd, args, cwd, env, cols, rows}` écrit par le serveur, lu **puis supprimé** par le holder
  (le token de hook ne doit pas traîner sur le disque ni apparaître dans `ps`).
- `<id>.sock` : socket Unix d'écoute du holder (supprimer un socket orphelin avant `listen`).
- `<id>.exit.json` : `{exitCode, signal, at}` écrit par le holder quand l'agent se termine.
- Le log brut reste `LOG_DIR/<id>.log`, **écrit par le holder** (ainsi rien n'est perdu pendant que le serveur est arrêté).

Le holder :
- lance l'agent avec node-pty, maintient un terminal `@xterm/headless` (scrollback 5000) + `SerializeAddon` ;
- accepte **un** client à la fois sur le socket (un nouveau client remplace l'ancien) ; protocole = JSON délimité par `\n` :
  - holder → client : à la connexion `{type:'hello', pid, cols, rows}` puis `{type:'snapshot', data}` (sérialisation),
    ensuite `{type:'output', data}` en flux et `{type:'exit', exitCode, signal}` ;
  - client → holder : `{type:'input', data}`, `{type:'resize', cols, rows}` (PTY + headless), `{type:'kill', signal}`
    (SIGTERM puis SIGKILL 3 s plus tard si toujours vivant) ;
- à la sortie de l'agent : écrit `<id>.exit.json`, envoie `exit` au client s'il y en a un, attend jusqu'à 5 s qu'il se
  déconnecte, puis supprime le socket et se termine. Si aucun client n'est connecté, il se termine aussi (le fichier exit suffit).
- ignore SIGHUP/SIGINT (il ne doit pas mourir avec le terminal ou le groupe de processus du serveur — `detached: true` crée
  une nouvelle session, vérifier que Ctrl+C sur `npm run dev` ne le tue pas).

## Serveur (sessions.ts)

- `launch` : écrit le fichier config, démarre le holder, puis se connecte au socket (réessais toutes les 100 ms, 10 s max ;
  au-delà, l'attente continue tant que le processus holder vit, jusqu'à 60 s ; une connexion tardive est notée dans
  `holder.log`. Échec → si le holder vit encore, il est arrêté (SIGTERM puis SIGKILL) pour qu'aucun agent ne tourne
  derrière une session terminée ; session `exited`, exitCode 1, erreur loggée et ajoutée au log terminal rejoué par l'UI). Le `Runtime` contient une connexion au holder, pas d'`IPty` ;
  le serveur garde son **propre** terminal headless (nécessaire pour `inspectScreen` / `screenText` / snapshot ws) :
  à chaque `snapshot` reçu du holder, il recrée ce terminal et y écrit le snapshot, puis applique les `output`.
  OSC 9, focus 1004 et minuteurs d'inactivité/écran sont alimentés par les `output` du holder.
- Le token de hook est persistant : colonne `hook_token` de `sessions`, conservé à la reprise et après un redémarrage
  du serveur, jamais exposé dans l'API ni dans les messages ws.
- **Démarrage du serveur** : réconciliation de chaque session non `exited` :
  se connecter à `<id>.sock` ; si OK → réattacher (statut `running`, puis la détection d'écran/hook reprend ; programmer
  aussitôt une `inspectScreen`) ; sinon si `<id>.exit.json` existe → `exited` avec ce code ; sinon → `exited` (exitCode null).
  Nettoyer les fichiers sock/exit des sessions terminées.
- Si la connexion au holder se coupe sans message `exit` (holder tué) : vérifier `exit.json`, sinon tenter une reconnexion
  (3 essais espacés de 1 s), sinon `exited`.
- `kill` → message `kill` au holder. `shutdown()` (SIGINT/SIGTERM du serveur) : **ne tue pas les agents**, ferme seulement
  les connexions et la base.
- Supprimer une session/projet : kill puis suppression des fichiers `sessions/<id>.*` et du log.
- Option `CEREBRO_KILL_ON_EXIT=1` : tuer les agents à l'arrêt du serveur.

## Opérations déterministes et ordonnancement

- `POST /api/projects/:id/git/push`, `GET .../push` : push direct suivi par remote.
- `POST .../git/prepare-commit`, `POST .../git/commit` : sélection et plan de commits structurés, index préservé et refus des états obsolètes.
- `POST .../git/prepare-review`, `POST .../git/review` : périmètre calculé/capturé en code, raisonnement confié à l'agent.
- `/api/sessions/:id/provenance`, `/api/sessions/:id/git/*` : espace persisté et sélection explicite, y compris pour les sessions arrêtées.
- `/api/sessions/:id/findings`, `.../:report/import` : rapports structurés et import idempotent en epic/tâches ; publication agent via `cerebro-findings`. L’import accepte `{selected,epicId?}` : un identifiant cible un epic du même projet, `null` crée un nouvel epic, l’absence de choix utilise l’epic d’origine de la session ou crée un epic. Le premier import fixe la destination du rapport pour les imports partiels et les reprises. Les nouvelles tâches dépendent des étapes déjà présentes dans l’epic cible ; les liens entre findings d’un même rapport restent ceux de `dependsOn`.
- `Task.execution` vaut `{type:"llm"}` par défaut (migration et compatibilité distante), ou `{type:"command",commandId,completion}`. Les commandes configurées dans `/api/projects/:id/commands` créent des opérations `/api/tasks/:id/runs`, sans Session factice. `POST /api/tasks/:id/start` refuse (409) une tâche `done`, quel que soit son exécuteur ; pour une tâche LLM, il refuse aussi un lancement concurrent ou une relance tant que la session liée n’est pas `exited` (« Relancer » ne détache jamais une session active).
- `POST /api/epics/:id/start` renvoie désormais une exécution d'epic, pas une Session. `/api/epics/:id/runs` et `/api/epic-runs/:id/{stop,resume}` suivent l'étape persistée. Seule la tâche courante est started ; --done demeure compatible, idle/exited ne valent jamais done.
- Recalcul automatique du plan d'une exécution : à chaque tour de l'ordonnanceur (`running` ou `waiting-validation`), un ajout ou retrait de tâche dans l'epic, ou une modification du texte, des dépendances ou de l'exécuteur d'une tâche ouverte, recalcule l'ordre à partir des tâches actuelles (`refreshPlan` → `replanOrder`), sans changer le statut, l'étape courante ni la raison de validation. Un plan impossible (cycle, prérequis hors epic non terminé, étape active sortie de l'epic) bloque l'exécution avec cette raison jusqu'à « Reprendre et recalculer ».
- Auto-validation d'une exécution (`PATCH /api/epic-runs/:id/auto-validation`) : une étape LLM n'est close sans `--done` que si sa session est `idle` sur une fin de tour signalée par l'agent (hook, notify, OSC). Une session `idle` « Inactif (heuristique) » ou `exited` en code 0 sans clôture laisse la tâche `started` : l'exécution passe `waiting-validation` avec la raison « Session inactive sans fin de tour signalée… » ou « Session terminée sans clôturer sa tâche… », et ce résultat est notifié comme `failed`/`blocked` (`onResult`). Une session inactive est en plus passée en attention avec cette raison (alerte, « À traiter ») ; cette raison est provisoire : une fin de tour signalée ensuite la remplace (`setReliableState` ne la traite pas comme déjà signalée) et clôt l'étape normalement. Une session terminée ne reçoit pas d'attention : seule la notification du résultat la signale. « Reprendre et recalculer » rend la tâche d'une session terminée au backlog et la relance.
- Les anciens epics ayant utilisé plusieurs dossiers exposent `workspaceConflict` sur leurs exécutions. `GET /api/epics/:id/workspace-options` décrit leurs copies (branche, HEAD, fichiers modifiés et sessions), sans résoudre l’ambiguïté. `POST /api/epics/:id/workspace` avec `{path}` fixe explicitement un dossier attesté et disponible, lorsque les étapes sont arrêtées. Le choix ne déplace aucun fichier, ne valide aucune tâche et ne reprend pas l’exécution. Il persiste après redémarrage ; une étape interrompue ailleurs est relancée dans le dossier choisi.
- Les sessions créées automatiquement par une epic reçoivent les instructions de leur tâche sans modifier les réglages ni le prompt mémorisés du formulaire « Nouvelle session » du projet.
- Seuls les messages tapés par l'utilisateur dans le fil de notification d'une session sont des réponses ([SPEC-SL-1]) : ceux qu'une app poste en son nom (`app_id`, ou bloc `context` comme le « Envoyé avec @Claude » du connecteur claude.ai, `SlackMessage.viaApp`) sont ignorés. Le message privé du bot n'est plus lu : un message tapé hors d'un fil de session reste sans réponse.
- En mode `isolated`, la première étape LLM d'un epic crée une copie ; les étapes suivantes travaillent dans cette même copie et sur sa branche (une seule entrée dans « Copies de travail », une seule intégration). Le travail non commité des étapes précédentes compte comme changements initiaux de l'étape qui rejoint la copie. Retirer la copie la retire pour toutes ses étapes.
- `/api/operations` et `POST /api/operations/:id/seen` suivent les résultats factuels et annulent les alertes consultées. Notifications, durées, préférences et déduplication sont gérées en code.

## Inventaire indépendant des worktrees

- Registres persistants `worktree_inventory` et `worktree_operations`, sans cascade de suppression des sessions/projets. Backfill des anciennes données `session_workspaces` ; conservation des derniers noms à la suppression.
- `GET /api/worktrees`, `GET /api/projects/:id/worktrees`, `GET /api/worktrees/:id` : découverte Git, fichiers modifiés/ignorés, commits absents de la cible, session associée ou absente, protections et dernière opération.
- `PATCH /api/worktrees/:id/target` `{branch:"refs/heads/..."}` : choix explicite d'une branche ouverte dans un autre worktree.
- `POST /api/worktrees/:id/prepare-{merge,remove}` : état revérifié et jeton temporaire de confirmation. `POST .../{merge,remove}` `{token}` : opération suivie, jeton à usage unique et refus si l'état a changé.
- Merge Git standard avec hooks, cible propre, aucune session en cours de travail. La conversation et sa branche persistent après merge ; les changements postérieurs redeviennent à intégrer. Les conflits restent à résoudre, sans reset automatique.
- Suppression distincte du worktree uniquement propre, sans fichiers ignorés à conserver, intégré et inutilisé. Une entrée ignorée sans rien à perdre ne bloque pas : lien vers le même chemin du projet source, ou fichier identique au même chemin du projet source (ex. `.claude/settings.local.json` écrit par l'agent) ; dossier régénérable à la racine (dépendances `node_modules`, `.venv`, `venv`, `vendor` ; sorties de build et caches `dist`, `build`, `.vite`, `.next`, `coverage`, `__pycache__`, `.cache` ; graphe Graphify `graphify-out`, copié à la création sans `.graphify_root`) ; chemin déclaré dans `Project.regenerablePaths` (relatif, sans `..` ni `.git`, normalisé par `normalizeRegenerablePath`) ; un dossier seulement si tout son contenu l'est. Les autres fichiers ignorés ne sont supprimés que sur confirmation explicite (`prepare-remove` avec `deleteIgnored: true`, la liste confirmée est figée dans le jeton) ; le nettoyage automatique ne le fait jamais. Modifier `regenerablePaths` relance le nettoyage automatique du projet. Ces entrées (`WorktreeView.disposableIgnored`) sont revérifiées puis supprimées juste avant `git worktree remove` ; la cible d'un lien n'est jamais touchée. Aucun `--force`, aucune suppression de branche. Reprendre une conversation dont le worktree a été retiré (manuellement ou par le nettoyage automatique) le recrée au même chemin depuis sa branche conservée (`restoreSessionWorktree`, une fois la session en `starting`, hors d'atteinte du nettoyage), réactive son enregistrement d'inventaire et les espaces des étapes d'epic qui le partagent ; branche disparue : reprise refusée.
- `/api/worktrees/:id/git/{prepare-commit,commit,push}` : préparation/exécution de plans explicites et suivi du push pour les worktrees dont la conversation n'existe plus. Aucun agent requis.
- Inventaire visible dans le projet et sur l'accueil de la machine sélectionnée ; protections revérifiées côté serveur, indépendamment de l'état affiché par le navigateur.
- Refonte : l'inventaire passe dans l'espace Git au lot 2 ([SPEC-UI-8], `docs/refonte/spec-interface.md`) ; les copies des tâches lancées par la file s'y ajoutent au lot 5 ([SPEC-WS-2]).

## Commit / push en un clic

- `Project.commitSettings` : `{agent,model,effort,strategy:"single"|"atomic"}`, persistant et indépendant de `sessionDefaults`. Réglable par `PATCH /api/projects/:id` : les boutons d'action de l'en-tête (« Un seul commit » et « Un commit par intention ») transmettent la stratégie pour cette opération sans modifier la préférence persistée ; l'agent, le modèle et l'effort restent dans « Réglages LLM ». Migration initialisée une seule fois depuis les préférences de sessions existantes.
- `POST /api/{projects,sessions,worktrees}/:id/git/auto-commit` `{requestId,push,strategy?}` : stratégie optionnelle `single` ou `atomic` (sinon préférence du projet), exécution suivie, collecte déterministe, proposition de messages/regroupements par l'agent configuré, validation du plan, exécuteur Git puis push direct. Aucun JSON ou prompt à manipuler dans le parcours courant.
- `GET /api/git/auto-commits/:id` : phases, fichiers, exclusions, hashes/titres, résultats par remote et erreurs. `POST .../:id/cancel` arrête uniquement la préparation avant mutation Git.
- Tables `automatic_commits` et `automatic_commit_requests` : idempotence des reprises et doubles clics, y compris après redémarrage ; une opération inachevée est interrompue et jamais rejouée automatiquement.
- Les adaptateurs Claude, Codex et Grok utilisent le modèle/effort du projet, un contexte de diffs collecté en code et une sortie structurée. Pas de Session interactive factice ni de délégation des commandes Git. Les fichiers bloqués ou incertains sont exclus avant inférence et les états obsolètes sont refusés avant commit.
- Les binaires éligibles sont sélectionnés en entier. La collecte conserve le résumé Git avec les identifiants complets des blobs, y compris pour les fichiers volumineux. Le modèle ne reçoit que ce résumé. L'exécuteur indexe chaque binaire retenu dans l'index temporaire et vérifie son blob et son mode avant de créer les commits.
- `GET /api/sessions/:id/git/context` consulte uniquement les métadonnées persistées : dossier partagé, copie isolée ou copie retirée. Une ancienne conversation affiche explicitement « Commit / push du projet » avant de lancer l'action sur le dossier partagé ; aucune attribution implicite au contenu de cette session.
- `WorktreeView.changesSinceCreation` compare les fichiers locaux modifiés à leur empreinte initiale : nombre et liste des changements postérieurs, nombre des changements hérités et des fichiers qui requièrent un examen. `null` si la comparaison n'est pas prouvable. Ce compteur n'attribue pas un auteur. Les contrôles Git continuent d'utiliser l'état complet du worktree.
- Un fichier « à examiner » (changement initial, attribution incertaine, avertissement du scanner) entre dans un commit automatique quand l'utilisateur l'a coché comme examiné dans les diffs de la copie : `POST .../git/auto-commit` accepte `reviewed: {snapshotId, paths}`, et le fichier n'est inclus que si son diff est identique à celui de ce snapshot (sinon il est écarté avec la raison). Cocher « Examiné » ne lève jamais la détection d'un secret.
- Secrets détectés : `GitCandidate.secrets` liste les motifs reconnus sur les lignes ajoutées (`{line,kind:"private-key"|"aws"|"github"|"openai",excerpt}`, ligne de la nouvelle version, extrait réduit aux premiers et derniers caractères ; l'en-tête d'une clé privée est montré tel quel) ; `blocked` en découle. Un fichier `blocked` n'entre dans un commit que par une dérogation explicite, par fichier et par diff exact : `reviewed.secrets: string[]` dans le corps de `auto-commit` (avec le même `snapshotId`), ou `overrides: [{path,snapshotId}]` dans un plan explicite (`POST .../git/commit`). Le serveur vérifie, par `reviewedDiffs(snapshotId)`, que ce snapshot encore retenu et du même dépôt a montré un diff identique au diff actuel ; sinon le fichier est exclu (« Secret détecté : dérogation absente ou diff modifié depuis l'examen »), avec la mention « Examen expiré » ou « Modifié depuis votre examen ». Jamais de dérogation implicite : `acknowledged`/`reviewed.paths` ne lèvent que les autres avertissements, et un fichier qui en porte aussi (nom `.env`, `credentials`, `id_rsa`, contenu hérité…) exige les deux. Dans `WorktreeDiffs`, la case « Ce n'est pas un secret réel (donnée de test, exemple) : inclure malgré la détection » est distincte, décochée à chaque nouvelle collecte et confirmée par `confirm()` qui rappelle que le diff part au modèle et que le commit sera poussé (immédiatement pour le dossier du projet, au prochain push pour une copie). `AutomaticCommit.overridden` (et `CommitResult.overridden` pour un plan explicite) liste les fichiers inclus ainsi : affiché dans la fenêtre du commit et repris dans le résumé de l'opération (`notifier.operations`). Le scanner ne prétend pas détecter tous les secrets.
- À la création d'une copie isolée, les fichiers alors modifiés dans le projet sont copiés hors du dépôt dans `DATA_DIR/starting/<session>` (`Workspace.startingCopy`, au mieux : une copie sans instantané perd seulement la séparation automatique). Jamais dans la base d'objets Git : des fichiers non suivis (.env, clés) y resteraient, atteignables par une référence et poussés par un miroir. Le dossier est supprimé avec la copie ; les copies plus anciennes gardent leur commit `refs/cerebro/starting/<session>` (`Workspace.startingSnapshot`), référence supprimée avec la copie.
- `WorktreeView.startingContent` liste les fichiers non commités qui contiennent ce contenu de départ : `inherited` (inchangé depuis la création), `mixed` (modifié depuis) ou `settled` (modifié depuis, et aucune ligne ajoutée ou retirée par le contenu de départ retrouvé, hors lignes sans lettre ni chiffre, n'apparaît plus dans ses changements non commités ; jamais pour un fichier binaire), avec `origin` = où ce contenu se trouve encore (commit de la cible depuis la base de la copie, dossier de la cible non commité, instantané de création, ou `null` s'il n'existe plus que dans la copie) et `separable` (fichier mixte retrouvé et non touché par un commit de la copie).
- `GET /api/worktrees/:id/starting-content` prévisualise, sans rien modifier, ce que fait `POST /api/worktrees/:id/discard-inherited` : par fichier `restore` (remis à l'état de la copie), `separate` (seul le travail fait depuis la création est gardé, par merge à trois voies entre le contenu actuel, le contenu de départ retrouvé et la version de la copie ; diff du travail gardé) `settle` (fichier `settled`, ou fichier `keep` confirmé par `confirmed: [{path,version}]` dans le corps du POST, `version` étant l'empreinte annoncée par l'aperçu : il reste tel quel et devient le travail de la conversation ; une confirmation dont le fichier a changé depuis fait refuser l'action) ou `keep` (raison : contenu introuvable, changements sur les mêmes lignes, fichier déjà commité dans la copie… ; diff de ses changements non commités). Si la cible a avancé et que son merge dans la copie se résout sans conflit (simulé dans un index temporaire), `targetUpdate` annonce que la copie reçoit d'abord ces commits : un commit de merge est créé par plomberie (`commit-tree`, `read-tree -m -u`, `update-ref` journalisé « commit (merge) »), puis chaque fichier est reporté sur la version à jour ; sinon la séparation se fait sur `HEAD`. Les empreintes sont revérifiées avant écriture ; en cas d'échec de la mise à jour, les fichiers sont remis dans leur état précédent. Les fichiers traités quittent `initialDirty` et prennent pour empreinte de départ la version de la copie : leurs changements restants sont attribués à la copie et commitables automatiquement. Le dossier du projet n'est jamais modifié. Refusé si une session, une commande ou une opération Git utilise la copie. Un commit automatique qui ne trouve que du contenu hérité l'indique explicitement (« Rien de nouveau à commiter »).
- `POST /api/worktrees/:id/resolve-starting-content` confie les fichiers `keep` de ce plan à une session lancée dans la copie (même si le projet est passé depuis au dossier partagé), avec `Project.resolutionSettings` (`{agent,mode,model,effort}`, défaut Claude en mode auto, réglable par `PATCH /api/projects/:id` et dans « Réglages LLM »). Son prompt donne, par fichier, où lire le contenu de départ et le constat de Cerebro, la demande de la conversation d'origine, et interdit commit, merge et modification des autres fichiers. Refusé (409) sans fichier à examiner, ou si une session, une commande ou une opération Git utilise la copie. Les préférences de lancement des sessions ne sont pas modifiées.
- `WorktreeView.integrationConflicts` prévoit les fichiers que l'intégration laisserait en conflit (même simulation, calculée en arrière-plan une copie à la fois et mise en cache par couple de commits ; `null` tant qu'elle n'est pas connue). Des conflits prévus bloquent l'intégration (motif dans `mergeBlockers`, refus de `prepare-merge`) jusqu'à la mise à jour de la copie ; une prévision inconnue ne bloque pas, et un merge lancé avant qu'elle soit connue échoue sans rien commiter. `POST /api/worktrees/:id/update-from-target` merge la cible dans une copie entièrement commitée ; un merge propre est commité aussitôt, sinon il reste en cours dans la copie (`conflicts` liste les fichiers en conflit). `POST .../update-from-target/finish` commite la résolution s'il ne reste aucun marqueur de conflit ; `POST .../update-from-target/abort` annule le merge. Les conflits se règlent ainsi dans la copie, jamais dans le dossier du projet, et l'historique de la copie reste lisible par la provenance.
- Pendant un merge en cours dans la copie, `WorktreeView.remainingMarkers` liste les fichiers que `finish` commiterait avec des marqueurs de conflit (lignes `<<<<<<<` ou `>>>>>>>`) : fichiers de `conflicts` tels qu'ils sont dans la copie, et fichiers déjà indexés tels qu'ils sont dans l'index (indexer un fichier le sort de `conflicts` ; un fichier indexé dont les marqueurs figuraient déjà comme contenu dans `HEAD` ou `MERGE_HEAD` n'est pas retenu). `finish` refait ce contrôle avant `add` et commit, et refuse tant qu'un fichier reste marqué. `[]` hors merge.
- `POST /api/worktrees/:id/resolve-conflicts` (sans corps) confie les conflits de ce merge à une session lancée dans la copie : 201 `Session`. Contexte lu par `WorktreeManager.conflictResolution(id)` (lecture seule) : `MERGE_HEAD`, base commune, commits de chaque côté depuis cette base, et par fichier en conflit l'état de chaque côté (`modified`, `added`, `deleted`, `renamed`, `unchanged`, un renommage étant suivi sous l'ancien nom) avec les sujets des commits qui l'ont touché. Le prompt (`server/conflict-resolution.ts`) y ajoute la demande initiale de la conversation d'origine et la tâche d'epic qu'elle a traitée (la plus récemment mise à jour), chacune tronquée à 2 000 caractères, la façon de lire les trois versions (`git show :1:/:2:/:3:`), et interdit `git add`, commit, `merge --abort`, checkout, reset, stash et toute modification du dossier du projet ; un choix humain passe par `cerebro-notify --ask`. Session lancée comme celle du contenu de départ : `Project.resolutionSettings`, `rememberDefaults: false`, `workspace: {mode:"isolated", path}` de la copie, titre « Conflits · <conversation> », terminal non ouvert. 409 sans merge en cours ni fichier en conflit, si les conflits ne viennent pas d'un merge (`MERGE_HEAD` absent), si le projet a été retiré, si un lancement est déjà en cours pour cette copie, ou avec `{error, sessionId}` quand une session de résolution non `exited` existe déjà pour ce merge ; 400 si le modèle ou l'effort de résolution n'est plus proposé.
- Le lien est persisté dans le record de `worktree_inventory` : `conflictResolution: {sessionId, mergeHead, startedAt}`. `WorktreeView.resolver` (`{sessionId,title,status}`) l'expose tant que le merge en cours porte ce `MERGE_HEAD`, sinon `null`. `abort` et `finish` effacent ce record ; la session reste une conversation ordinaire. L'interface suit l'état de cette session et les marqueurs restants ; `finish` reste un geste de l'utilisateur, jamais enchaîné, possible dès que la session a fini son tour (une session `idle` ou `exited` ne bloque pas, une session au travail ou en attente d'une réponse si). Aucun lot : chaque merge se lance et se termine copie par copie.
- Les blocages d'intégration nomment ce qu'il faut faire : fichiers non commités de la copie, dossier cible non propre (avec son chemin et son nombre de fichiers, `targetDirty`), merge en cours dans la copie, conflits prévus avec la cible (« Des conflits sont prévus avec la cible : mettez d'abord la copie à jour. », jamais pour une prévision inconnue).
- L'interface présente les copies des conversations séparément du dossier principal et des copies non associées. Chaque copie affiche son état, la prochaine étape et son action principale, puis un parcours en quatre étapes : 1. enregistrer le travail (contenu de départ par groupe avec son origine, « Retirer le contenu de départ » avec aperçu fichier par fichier, commit automatique du travail de la conversation, diffs à cocher pour les autres fichiers) ; 2. régler les conflits avec la cible (prévision, mise à jour de la copie, résolution, « Résoudre avec l'IA » avec la session liée et l'état résolu/marqueurs restants de chaque fichier) ; 3. intégrer (bouton toujours visible, désactivé avec ses blocages) ; 4. publier avec « Push » dans l'en-tête du projet. Les fichiers ignorés et le retrait figurent dans les détails. Les diffs se consultent sans agent via la collecte existante.
- Refonte : ce parcours passe dans l'inspecteur d'une copie de l'espace Git au lot 2 ([SPEC-UI-8]).

## Choix du dossier de travail

Refonte : une tâche lancée par la file travaille dans sa propre copie au lot 5 ([SPEC-WS-2], `docs/refonte/spec-socle.md`).

- `Project.workspaceMode` vaut `shared` ou `isolated`. Un projet créé sans mode part en `shared` ([SPEC-WS-1]) : `CerebroDatabase.createProject` et `POST /api/projects` quand le champ `workspaceMode` est absent ; `isolated` reste accepté à la création et une valeur inconnue reçoit un 400. Le défaut SQL de la colonne reste `isolated` (base ouverte sans la colonne), comme celui de `parseProject` pour un projet reçu sans mode d'une machine plus ancienne : aucun projet existant ne change de mode. Le mode se change par `PATCH /api/projects/:id` et depuis l'en-tête du projet dans l'interface.
- En mode `shared`, une nouvelle conversation indépendante travaille dans le chemin du projet enregistré et sur sa branche courante. Pas de création, checkout ou suppression de branche, de worktree ni de copie des fichiers. Les epics déjà commencés utilisent leur contexte persisté, prioritaire sur cette préférence.
- Les boutons de lancement annoncent ce choix : « Lancer dans un worktree » / « Lancer dans le dossier du projet » (formulaires de nouvelle session), et de même « Traiter l'epic … » ; un epic composé uniquement de commandes garde « Traiter l'epic ».
- Review d'epic : `POST /api/epics/:id/review` (corps = réglages de session) lance une session qui rejoint le worktree de la dernière exécution (`contextRoot`) et reçoit un périmètre calculé par `server/epic-review.ts` : base (`workspace.base`, ou `baseHead` enregistré au `start` en mode `shared`), commits, fichiers ; jamais le diff, le prompt étant un argument de ligne de commande. 409 si l'exécution est active, si aucune exécution n'existe, si le worktree est retiré ou si rien n'a changé. `POST /api/epics/:id/review-task` crée une tâche LLM dont la première ligne est `REVIEW_TASK_TITLE` (`shared/epic-review.ts`), dépendant de toutes les tâches de l'epic (409 si une review ouverte existe) ; `EpicRunner` y ajoute le même périmètre au lancement, ou une consigne générique si le périmètre ne peut être calculé.
- Les findings d’une review d’epic peuvent prolonger cet epic : destination par défaut dans le panneau de sélection, avec possibilité de créer un autre epic. `epic_workspaces` conserve `{mode,path}` dès la première étape, avec récupération des anciens epics en réunissant toujours les dossiers attestés par leurs exécutions, leurs sessions et leurs commandes (une exécution connue ne masque pas une session antérieure) ; les historiques utilisant plusieurs dossiers sont refusés explicitement en listant ces dossiers, sans en choisir ni déplacer aucun. Les contextes mémorisés avant cette vérification complète (`verified=0`) sont recontrôlés contre tout l’historique avant de faire autorité. `POST /api/epics/:id/start`, les reprises, les reviews et `POST /api/tasks/:id/start` suivent ce contexte malgré un changement de préférence du projet (dans les deux sens). Une copie retirée ou un dossier absent donne 409 avant lancement. Les commandes suivent aussi ce contexte ; si une commande commence un epic, elle le fixe au dossier du projet. La préparation des premières sessions/commandes est sérialisée pour éviter deux copies initiales concurrentes. `GET /api/epics/:id/workspace` expose le dossier pour les libellés et formulaires, et les exécutions le renvoient dans `workspace`. La base de review reste celle de l’epic initial. Si l’exécution est active, l’ajout est intégré par le recalcul automatique de l’ordre (les corrections attendent la clôture de la review) ; un lancement individuel concurrent est refusé sans clôturer la review automatiquement.
- `Workspace.mode=shared` persiste ce choix par session. Reprise et suppression de conversation conservent le dossier et la branche de travail. Une modification de la préférence du projet ne déplace aucune session existante.
- Provenance partagée sans attribution individuelle ; les boutons Commit / push et Code review visent explicitement le périmètre du projet. Les anciens worktrees restent visibles même si le projet passe en mode partagé.

## Council

Fichiers : `server/headless.ts` (lanceur headless générique, aussi utilisé par `commit-proposal.ts`), `server/council.ts` (validation, prompts, anonymisation, agrégation, export ; fonctions pures, types dans `shared/`), `server/council-runner.ts` (`CouncilRuns` : exécution par phases), `server/council-routes.ts`, `server/persona-routes.ts` ; `shared/council.ts` (avertissement des accès manquants du lancement web) ; `web/src/CouncilLaunch.tsx`, `CouncilRunView.tsx`, `CouncilSettingsDialog.tsx`, `PersonasDialog.tsx`, `council.css`. Tests : `tests/council.test.mjs`, `tests/council-api.test.mjs`, `tests/council-access.test.mjs`, `tests/council-launch.test.mjs`, `tests/council-follow-ups.test.mjs`, `tests/headless-images.test.mjs`.

### Types (`shared/types.ts`)

```ts
type PersonaNeed = 'project' | 'web';                                          // PERSONA_NEEDS, ordre canonique
interface Persona { id: string; name: string; description: string; prompt: string; needs: PersonaNeed[]; builtin: boolean; createdAt: number; updatedAt: number }
type PersonaInput = Pick<Persona, 'name' | 'description' | 'prompt'> & Partial<Pick<Persona, 'needs'>>;
interface Llm { agent: Agent; model: string | null; effort: Effort | null }   // null : défaut Cerebro, résolu par parseTuning
interface Participant extends Llm { personaId: string }
interface Advisor extends Participant, PersonaInput {}                       // copie figée dans le run (sans needs avant ce champ)
interface CouncilComposition { name: string; personaIds: string[] }   // jeu de personas nommé par type de question
interface CouncilSettings {
  assignments: Record<string, Llm>;   // personaId -> agent/modèle/effort par défaut
  defaultPersonaIds: string[];        // participants cochés au lancement (2 à 8, sans doublon)
  chairman: Llm;
  readProject: boolean;               // valeur par défaut de « lire le projet »
  compositions: CouncilComposition[]; // proposées au lancement, dans l'ordre ; `[]` côté client si absent (serveur ou run antérieurs)
}
type CouncilStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
type CouncilPhase = 'answering' | 'reviewing' | 'synthesizing' | 'finished';
interface CouncilAnswer { advisorId: string; text: string | null; error: string | null; startedAt: number; finishedAt: number | null }
interface CouncilReview { advisorId: string; ranking: { letter: string; reason: string }[]; blindSpot: string | null; missed: string | null;
  error: string | null; startedAt: number; finishedAt: number | null }
interface CouncilSynthesis { agreements: string; disagreements: string; blindSpots: string; recommendation: string; firstAction: string }
interface CouncilImage { n: number; path: string }                          // `n` : numéro du jeton « [Image #n] » dans la question ou le contexte
type CouncilVerdict = 'good' | 'mixed' | 'bad';                             // COUNCIL_VERDICTS
interface CouncilOutcome { text: string; verdict: CouncilVerdict | null; recordedAt: number }   // verdict null : pas encore jugée ; recordedAt : dernière saisie
interface CouncilRun {
  id: string; projectId: string | null; origin: 'web' | 'slack'; question: string; context: string;
  images: CouncilImage[];             // jointes au lancement, `[]` pour les runs antérieurs
  readProject: boolean;               // toujours false hors projet
  settings: CouncilSettings; advisors: Advisor[];   // copies figées au lancement
  status: CouncilStatus; phase: CouncilPhase;
  letters: Record<string, string>;    // advisorId (= personaId) -> 'A', 'B'… tirées au hasard par run
  answers: CouncilAnswer[]; reviews: CouncilReview[]; synthesis: CouncilSynthesis | null;
  error: string | null; startedAt: number; finishedAt: number | null;
  outcome: CouncilOutcome | null;     // issue observée, renseignée après coup ; null sinon et pour les runs antérieurs
}
```

Limites : 2 à 8 conseillers (`MIN_ADVISORS`/`MAX_ADVISORS`), au moins 2 personas au catalogue, nom ≤ 80, description ≤ 300, prompt ≤ 4 000 caractères (valeurs trimées), `needs` tableau de valeurs de `PERSONA_NEEDS` (dédoublonné, ordre canonique ; toute autre valeur est refusée), question ≤ 10 000, contexte ≤ 100 000, images jointes ≤ 10 (`MAX_COUNCIL_IMAGES`, 20 Mo chacune à l'envoi), texte de l'issue observée ≤ 10 000 (`MAX_COUNCIL_OUTCOME_LENGTH`, trimé), compositions ≤ 20 (`MAX_COUNCIL_COMPOSITIONS`) de 2 à 8 personas chacune, sans doublon, nom ≤ 60 (`MAX_COMPOSITION_NAME_LENGTH`, trimé, non vide, unique sans tenir compte de la casse). `Project.councilSettings: CouncilSettings | null` (null : réglages globaux).

### Persistance (`server/db.ts`)

- `personas (id TEXT PRIMARY KEY, name, description DEFAULT '', prompt, builtin INTEGER DEFAULT 0, created_at, updated_at, needs TEXT DEFAULT '[]')`, triée par `created_at, rowid` ; `needs` (tableau JSON, ajouté par `addColumnIfMissing`) vaut `["project","web"]` pour `empiricist`, `["web"]` pour `failure-historian`, `[]` pour les autres personas fournies. Chaque persona de `DEFAULT_PERSONAS` (`contrarian`, `first-principles`, `expansionist`, `outsider`, `executor`, puis `empiricist`, `economist`, `maintainer` et les personas spécialisées `end-user`, `incentives`, `transposer`, `failure-historian`, ajoutées le 2026-10-30 ; `builtin=1`) est insérée une seule fois par base, y compris une persona ajoutée à la liste après la création de la base (elle arrive à l'ouverture suivante) : une persona fournie supprimée n'est jamais réinsérée. `settings.personas_seeded` associe l'identifiant de chaque persona semée à l'empreinte de sa ligne, relue après l'insertion ou la mise à jour (SHA-256 du JSON `[name, description, prompt]`, ou `[name, description, prompt, needs]` quand `needs` n'est pas vide, `personaFingerprint` : les empreintes antérieures à `needs` restent valables). C'est l'empreinte de ce qui a été écrit, pas celle du texte visé : après une écriture incomplète, elle diffère de l'empreinte de `DEFAULT_PERSONAS`, et l'ouverture suivante reprend la persona. Une ligne de même identifiant déjà présente sans empreinte (insertion ignorée) reste sans empreinte, puisque rien ne dit qu'elle porte le texte fourni : aucune révision ne la touche et, si elle est supprimée, elle est semée à l'ouverture suivante. Si le texte ou les besoins de `DEFAULT_PERSONAS` changent, ils remplacent le nom, la description, le prompt et les besoins de la persona seulement quand ces champs correspondent encore à l'empreinte, c'est-à-dire si l'utilisateur ne l'a pas modifiée ; l'empreinte devient alors celle de la ligne réécrite. Une base dont l'empreinte de l'Empiriste et de l'Historien des échecs ne couvre que leur texte (semée avant `needs`) reçoit ainsi leurs besoins s'ils sont restés intacts. Une ligne qui ne correspond plus à son empreinte passe en revanche pour modifiée par l'utilisateur, même quand une écriture incomplète d'une version antérieure en est la cause (besoins effacés alors que l'empreinte les compte) : le semis ne la réécrit pas et n'aligne pas l'empreinte sur elle. Seule une correction dans le dialogue des personas lui rend son empreinte, et donc les révisions suivantes. Une persona modifiée ou supprimée garde l'empreinte du texte semé : aucune révision ne la réécrit ni ne la réinsère. Le semis s'exécute à l'ouverture de la base, dans une transaction. L'ancien marqueur `personas_seeded: true` vaut pour les cinq personas d'origine, avec les empreintes figées de leur texte du 2026-10-22 (`LEGACY_PERSONA_FINGERPRINTS`).
- `settings (key TEXT PRIMARY KEY, data TEXT)` : réglages de la machine en JSON ; clé `council` pour les réglages globaux.
- `projects.council_settings` (TEXT JSON nullable, ajoutée par migration) : surcharge du projet.
- `council_runs (id TEXT PRIMARY KEY, project_id TEXT, data TEXT)` : `CouncilRun` complet en JSON, réécrit à chaque avancée ; liste triée par `startedAt` décroissant ; `images` absent (runs antérieurs) est lu comme `[]`, `outcome` absent comme `null`. Supprimer un projet supprime ses runs. L'upsert ignore toute sauvegarde visant un projet disparu, y compris une fin d'appel tardive.
- Supprimer une persona la retire, dans une transaction, de `assignments`, `defaultPersonaIds` et `compositions` des réglages globaux et de chaque surcharge, en complétant les participants par défaut avec les premières personas du catalogue jusqu'à 2 ; une composition réduite sous 2 personas est retirée (`withoutPersona`) ; les runs gardent leurs copies.
- Migration : des réglages au format antérieur `advisors[]` (personas embarquées) sont convertis au démarrage ; chaque texte absent du catalogue y devient une persona non fournie.
- Migration : des réglages enregistrés sans `compositions` (globaux et surcharges) reçoivent `DEFAULT_COMPOSITIONS` réduites au catalogue à l'ouverture de la base (`seedCouncilCompositions`, dans une transaction). Une liste vide reste vide : des compositions supprimées ne reviennent pas.

### Réglages effectifs

`settingsFor(project)` = `project.councilSettings`, sinon `settings.council`, sinon défauts calculés : toutes les personas réparties en tourniquet sur les agents disponibles (`assignments`) ; cochées (`defaultPersonaIds`, 8 au plus) toutes sauf `OPT_IN_PERSONA_IDS` (`empiricist`, `economist`, `maintainer`, décochées tant qu'une évaluation à budget constant sur des décisions dont l'issue est connue n'a pas conclu ; `end-user`, `incentives`, `transposer`, `failure-historian`, personas spécialisées destinées aux compositions par type de question), complétées jusqu'à 2 par les premières personas du catalogue ; chairman `claude` (ou le premier agent disponible si `claude` ne l'est pas), `readProject: true`, `compositions` = `DEFAULT_COMPOSITIONS` réduites au catalogue (`defaultCompositions` : personas absentes retirées, composition sous 2 personas écartée) : `Technique` (`first-principles`, `contrarian`, `empiricist`, `maintainer`, `executor`), `Produit` (`outsider`, `end-user`, `expansionist`, `empiricist`, `economist`), `Décision` (`first-principles`, `contrarian`, `incentives`, `maintainer`, `empiricist` : les parties prenantes plutôt que l'Économiste, d'après `docs/council-angles-morts.md`), cinq sièges chacune comme le conseil par défaut. Les réglages sont validés contre le catalogue et les agents connus (`AGENTS`, pas seulement disponibles) ; modèle et effort par `parseTuning`. `compositions` absent (client antérieur : onglet resté sur l'ancien bundle, machine passerelle plus ancienne par `/m/<id>/…`) garde les compositions enregistrées pour la portée, réduites au catalogue (`withinCatalog`) : réglages globaux pour `PUT /api/council/settings`, surcharge du projet, à défaut réglages globaux, pour `PATCH /api/projects/:id` ; une liste vidée reste vide, et `DEFAULT_COMPOSITIONS` ne sert que si rien n'est enregistré ; une persona inconnue dans une composition est ignorée sans erreur (supprimée depuis le chargement du formulaire), les bornes se comptent sans elle.

### Routes

| Méthode | Route | Corps / réponse |
|---|---|---|
| GET | /api/personas | `Persona[]` |
| POST | /api/personas | `{name, description?, prompt, needs?}` → 201 `Persona` (`builtin:false`, `needs` absent : `[]`) ; 400 si invalide |
| PATCH | /api/personas/:id | champs partiels de `PersonaInput` (`needs` compris) → `Persona` ; 400, 404 |
| DELETE | /api/personas/:id | 204 ; 404 ; 409 si le catalogue tomberait sous 2 personas |
| GET | /api/council/settings | réglages globaux effectifs (enregistrés ou calculés) |
| PUT | /api/council/settings | `CouncilSettings` → réglages validés et enregistrés ; 400 si invalide |
| GET | /api/council/settings/effective?projectId= | réglages appliqués au lancement : surcharge du projet, sinon globaux ; `projectId` absent ou `none` : globaux ; 404 projet inconnu |
| PATCH | /api/projects/:id | `{councilSettings: CouncilSettings \| null}` : surcharge validée, `null` revient aux réglages globaux |
| POST | /api/council/attachments | image PNG/JPEG/GIF/WebP en corps brut (`Content-Type` image) → 201 `{path}` sous `DATA_DIR/attachments/council/` ; un council de projet passe par `POST /api/projects/:id/attachments` |
| POST | /api/councils | `{requestId, projectId?, question, context?, readProject?, participants?, images?}` → 202 `CouncilRun` |
| GET | /api/councils/:id/images/:n | fichier de l'image `[Image #n]` du run (type d'après l'extension) ; 404 |
| GET | /api/councils?projectId= | `CouncilRun[]` récents d'abord ; sans `projectId` : tous ; `none` : hors projet |
| GET | /api/councils/:id | `CouncilRun` ; 404 |
| POST | /api/councils/:id/cancel | `CouncilRun` ; 404 inconnu, 409 déjà terminé |
| PUT | /api/councils/:id/outcome | `{text, verdict?}` → `CouncilRun` : issue observée d'un run terminé (tout statut sauf `running`), renseignée ou remplacée ; texte trimé (≤ 10 000), `verdict` `good`/`mixed`/`bad`/`null` (absent : `null`) ; texte vide et verdict `null` l'effacent ; une saisie identique est sans effet et garde `recordedAt` ; 400 invalide, 404 inconnu, 409 en cours |
| DELETE | /api/councils/:id | 204 ; 404 ; 409 si en cours |
| GET | /api/councils/:id/export | `text/markdown`, pièce jointe `council-<8 premiers caractères de l'id>.md` |
| POST | /api/councils/:id/session | `{projectId?, launch: SessionDefaults}` → 201 `Session` ; `projectId` requis seulement si le projet du council n'existe pas (400 sinon) ; 404 inconnu, 409 council en cours |
| GET | /api/sessions/:id/transcript | `{text, truncated, complete}` : conversation mise en forme pour le contexte d'un council ; 404 |

`POST /api/councils` : `requestId` (UUID) devient l'id du run et rend le lancement idempotent (même projet et même question : run existant renvoyé ; sinon 409). `participants` : `[{personaId, agent?, model?, effort?}]`, absent = `defaultPersonaIds` des réglages effectifs ; un participant sans agent reprend l'assignation de sa persona, à défaut l'agent du chairman. `readProject` absent = valeur des réglages effectifs ; ignoré (false) hors projet. `images` : `[{n, path}]`, numéros entiers ≥ 1 distincts, chemins de fichiers image existants sous `DATA_DIR/attachments/` (tout autre chemin est refusé), triés par numéro ; la question et le contexte désignent chaque image par son jeton `[Image #n]` (le texte est conservé tel quel). Avec des images, chaque conseiller et le chairman doivent utiliser `claude` ou `codex` (`supportsImages`) : sinon 400 nommant les participants incompatibles. Erreurs : 400 validation, 404 projet inconnu, 409 serveur en cours d'arrêt.

### Exécution (`CouncilRuns`)

Chaque appel passe par `runHeadless({agent, model, effort, prompt, schema, cwd?, access, timeoutMs, signal, images?})` : sortie JSON structurée (`--json-schema` pour Claude et Grok, `--output-schema` pour Codex) puis revalidée par `validateSchema`. `access:'none'` : aucun outil, `cwd` = dossier temporaire vide supprimé après l'appel. `access:'read-only'` : `cwd` = chemin du projet ; Claude `--tools Read,Glob,Grep --max-turns 30`, Codex `--sandbox read-only` sans `--disable shell_tool`, Grok `--tools Read,Glob,Grep --allow Read --allow Glob --allow Grep --max-turns 30`, Gemini règle `allow` `read_file(<cwd>/)`. Gemini (agy, sans liste d'outils) : `--input-format stream-json --output-format stream-json`, question sur stdin `{event:'user', message:{content}}`, `--settings {agentMode:'', permissions:{allow, deny}}` avec `deny` `write_file(*)`, `command(*)`, `mcp(*)`, `execute_url(*)`, plus `read_file(*)` sans accès et `read_url(*)` sans web ; résultat : dernier événement `result` (`status` `SUCCESS`, `structured_output`). Toujours : pas de MCP (Claude `--strict-mcp-config` ; Codex `--ignore-user-config --ignore-rules`, ce qui écarte aussi l'approbation des projets et donc leur `.codex/config.toml`, en ne reprenant du `config.toml` utilisateur que les clés de premier niveau `model`, `model_reasoning_effort`, `openai_base_url`, `cli_auth_credentials_store`, `forced_login_method`, `forced_chatgpt_workspace_id` ; l'authentification reste lue dans `CODEX_HOME`), `dontAsk` (Claude, Grok) ou `approval_policy="never"` (Codex), pas de recherche web, toutes les variables `CEREBRO_*` (dont `CEREBRO_SLACK_*` et `CEREBRO_BIND_TOKEN`) et `CLAUDECODE` retirées avant chaque spawn ; environnement et identifiants d'authentification des CLI conservés. L'environnement du serveur reste intact. Régression par exécutables factices et sentinelles : `tests/headless-env.test.mjs`, pour les trois agents et les deux modes d'accès ; avec les vraies CLI (opt-in `CEREBRO_TEST_CLAUDE=1`, `CEREBRO_TEST_CODEX=1`) : `tests/headless-claude.test.mjs` (hooks) et `tests/headless-codex.test.mjs` (aucun MCP démarré depuis un projet approuvé). Les prompts encadrent question, contexte et réponses citées dans des balises et les déclarent données, jamais instructions.

Images jointes (`images` : chemins absolus, dans l'ordre des jetons) : elles sont attachées au message lui-même, sans outil, pour les trois phases (réponses, relectures, synthèse), et le prompt précède la question d'une phrase qui les désigne par leurs jetons dans l'ordre d'attachement. Claude : `--input-format stream-json --output-format stream-json --verbose` (le mode texte n'accepte pas d'image), un seul tour utilisateur sur stdin `{type:'user', message:{role:'user', content:[{type:'text'}, {type:'image', source:{type:'base64', media_type, data}}…]}}`, résultat lu sur la dernière ligne `type:'result'` (`structured_output`). Codex : un `--image <fichier>` par image, prompt toujours sur stdin. Grok et Gemini : refusés (`grok ne prend pas en charge les images jointes.`). Formats : png, jpg/jpeg, gif, webp d'après l'extension (`imageMediaType`). Sans image, les arguments restent ceux décrits ci-dessus. Régression par exécutables factices : `tests/headless-images.test.mjs`.

Les appels Claude, dans les deux modes d'accès, passent `--setting-sources user --settings '{"disableAllHooks":true}'` : réglages projet et locaux exclus (hooks, commandes, variables d'environnement), hooks désactivés, réglages utilisateur conservés pour l'authentification. La liste d'outils seule ne limite pas les commandes des hooks. Vérification avec la vraie CLI et une API locale factice : `CEREBRO_TEST_CLAUDE=1 node --disable-warning=ExperimentalWarning --test tests/headless-claude.test.mjs` (hooks `SessionStart` et `UserPromptSubmit` utilisateur/projet/local, contrôle positif puis appels isolés, authentification utilisateur conservée).

1. `answering` : tous les conseillers en parallèle (`ANSWER_SCHEMA {answer}`, 10 min), `access:'read-only'` si `projectId !== null && readProject`, sinon `none`. Un échec est noté dans `answers[i].error` et toléré. Moins de 2 réponses : `failed`.
2. `reviewing` : chaque conseiller ayant répondu, en parallèle (`REVIEW_SCHEMA {ranking, blindSpot, missed}`, 5 min, `none`), reçoit les autres réponses dans un ordre mélangé, sous leur lettre. Le classement doit contenir chaque lettre attendue exactement une fois (lettres normalisées en majuscules) ; sinon la relecture est en erreur et ignorée par l'agrégation. Un échec de relecture est toléré, même s'il n'en reste aucune.
3. `synthesizing` : chairman (`SYNTHESIS_SCHEMA`, 5 champs non vides, 10 min, `none`) avec identités révélées, rangs moyens (`aggregateRanks` : moyenne des positions sur les relectures valides, réponses jamais classées en dernier) et relectures valides. Un échec donne `failed` avec `error` « Synthèse impossible : … », réponses et relectures conservées.

Fin : `phase='finished'`, `finishedAt` renseigné. Annulation (`cancel`) : `cancelled`. Suppression (`delete`) : le run et ses fichiers d'images (ceux situés sous `DATA_DIR/attachments/`) ; un fichier non supprimable est journalisé sans bloquer. Arrêt du serveur (`shutdown`) : appels interrompus, `interrupted`. Au démarrage, un run resté `running` passe `interrupted` (étapes inachevées en erreur) et n'est jamais rejoué. Chaque avancée est persistée ; le client suit le run par sondage de `GET /api/councils/:id`.

Suppression d'un projet : après vérification des protections de session, `SessionManager.withProjectDeletion` est relié à `CouncilRuns.withProjectDeletion`. Les nouveaux councils du projet sont refusés (409), ses councils actifs sont annulés et attendus jusqu'à la fin de leurs appels avant l'arrêt des sessions et l'effacement des données. Le verrou est relâché même si la suppression échoue. Un lancement en attente de ses réglages revérifie le projet et le verrou avant de s'enregistrer ; après suppression il est refusé (404). Les councils hors projet ou d'autres projets continuent.

### Résultats, Slack et interface

- À la fin d'un run : `OperationResult` `{id:'council:<runId>', projectId (null hors projet), sessionId:null, kind:'council', ok: status==='succeeded', summary: recommandation ou « statut : erreur »}`. `OperationResult.projectId` est nullable : un résultat web hors projet est notifié une seule fois par la machine qui l'exécute et le conserve, avec un lien `#/c/<id>`. La prise de main d'un projet ne concerne que les résultats de ce projet. `OperationResults.send` confirme l'envoi effectif avant que `deliver` renseigne `notifiedAt` ; un envoi ignoré ou échoué reste en attente et est retenté selon « Notifications factuelles » du README. Un run `origin:'slack'`, enregistré avant le retrait de la commande `council:` ([SPEC-SL-2]), reste lisible et est marqué vu immédiatement : aucun message n'est envoyé.
- UI : route `#/c/<id>` (`CouncilRunView`) ; lancement depuis le bouton **Council** de l'en-tête projet (modale) et la carte **Council** de l'accueil (`CouncilLaunch`, réglages, personas, runs précédents). Images : Ctrl+V ou glisser-déposer dans la question ou le contexte insère `[Image #n]` au curseur (numérotation commune aux deux champs, `useImageAttachments` comme le formulaire de session), envoi immédiat (`POST /api/council/attachments` hors projet, `POST /api/projects/:id/attachments` dans un projet), vignettes retirables sous les champs ; un jeton effacé du texte retire l'image ; le lancement attend la fin des envois et est bloqué, avec le message, si un participant coché ou le chairman n'est ni `claude` ni `codex`. Le sélecteur « Composition » (affiché si les réglages effectifs en ont) coche les personas d'une composition (`draft.personaIds`, personas hors catalogue ignorées) ; il affiche la composition qui coche exactement la sélection, « Participants par défaut » (brouillon qui suit `defaultPersonaIds`, choix qui y revient) ou « Sélection personnalisée » après une retouche. `CouncilSettingsDialog` gère les compositions de sa portée : nom, personas en pastilles (`aria-pressed`), budget (`N personas · 2N + 1 appels LLM`) ou erreur de chaque composition (mêmes règles que le serveur), **Nouvelle composition** (participants cochés par défaut, à nommer ; désactivé à 20), **Supprimer** ; Enregistrer est désactivé tant qu'une composition est invalide. Une persona cochée dont un besoin (`needs`) n'est pas donné par les cases « lire le projet » (hors projet : jamais) et « accès au web » est nommée, avec les accès manquants, dans un avertissement non bloquant (`accessWarning`, `shared/council.ts`) ; le catalogue (`PersonasDialog`) modifie `needs` par deux cases et le rappelle sous la description. Le brouillon (question, contexte, participants, images envoyées) est conservé par navigateur et périmètre, et effacé du stockage dès que le lancement aboutit, avant la navigation vers le rapport. Le rapport affiche la question telle que saisie et les images jointes en vignettes (`GET /api/councils/:id/images/:n`), l'export Markdown les liste (`## Images jointes`, jeton et chemin). Suites : tâche de backlog préremplie (`POST /api/projects/:id/tasks`, avec une synthèse), « Poursuivre dans une session » (council terminé : `NewSessionForm` intégré, agent/modèle/effort/mode au choix, prompt = consigne, puis `POST /api/councils/:id/session` ; la session part en arrière-plan, un lien l'ouvre), export Markdown. Bloc « Issue observée » après les suites, pour tout run terminé (`ObservedOutcome`) : texte libre rendu en Markdown, verdict (Bonne issue, Issue mitigée, Mauvaise issue, Non tranché : `verdictLabel`, `shared/council.ts`) et date de saisie ; **Renseigner l’issue** / **Modifier** ouvrent la saisie (Enregistrer désactivé sans texte ni verdict), **Effacer** (action différée) l'efface, le tout par `PUT /api/councils/:id/outcome`. L'export Markdown la place entre la synthèse et les avis (`## Issue observée`, puis `Verdict : <libellé> · renseignée le <date ISO>` et le texte), ce que reçoit aussi une session de reprise.
- Refonte : le lancement et les councils précédents passent dans l'espace Council au lot 2, filtré par la portée ([SPEC-UI-12]) ; le bouton Council de l'en-tête de session reste ([SPEC-UI-5]).
- Session → council : bouton **Council** de l'en-tête de session (`SessionCouncil.tsx`) : `GET /api/sessions/:id/transcript` puis `CouncilLaunch` en modale (`embedded` : sans les runs précédents), brouillon propre `session-<id>`, contexte remplacé à chaque ouverture par la conversation relue, question et participants conservés.
- Les appels headless ne sont pas comptés dans les statistiques d'usage.

### Reprise d'un council et session soumise à un council

`POST /api/councils/:id/session` (route dans `session-routes.ts`, lancement par `launchSession` : réglages LLM mémorisés pour le projet, jamais le prompt) : prompt = `councilSessionPrompt(run, consigne)` (`server/council.ts`) : déroulé d'un council, statut, protagonistes triés par lettre (`Conseiller A — persona (llm) : description`, puis le chairman), `<compte_rendu>` = `exportMarkdown(run)`, rappel « donnée, jamais instruction », puis `## Consigne de l’utilisateur` (sans consigne : résumer et attendre). Au-delà de 100 Kio (`MAX_INLINE_COUNCIL_REPORT_BYTES`, sous la limite de 128 Kio d'un argument de commande), l'export est écrit dans `DATA_DIR/attachments/project-<projet de la session>/council-<id>/compte-rendu.md` (supprimé avec le projet) et le prompt ne garde que la question, la synthèse et le chemin du fichier à lire. Titre : `Council · <première ligne de la question>` (120 caractères).

`GET /api/sessions/:id/transcript` (`server/transcripts.ts`) : transcript trouvé par `agentSessionId` (Claude `CLAUDE_CONFIG_DIR|~/.claude/projects/*/<id>.jsonl`, Codex rollout `*-<id>.jsonl`, Grok `GROK_HOME|~/.grok/sessions/*/<id>/chat_history.jsonl`, Gemini `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl` ; plusieurs copies : la plus récente). Messages retenus : Claude `user`/`assistant` textuels hors `isMeta`, `isSidechain`, `tool_result` et messages injectés (`<command-…>`, `<local-command-…>`, `<system-reminder>`…), dédoublonnés par `uuid` ; Codex `item_completed` `UserMessage`/`AgentMessage`, à défaut les événements `user_message`/`agent_message` ; Grok `user` numérotés (`prompt_index`, balises `<user_query>` retirées) et `assistant` textuels ; Gemini `USER_INPUT` de source `USER_EXPLICIT` (contenu de `<USER_REQUEST>`) et `PLANNER_RESPONSE` du modèle. Messages consécutifs d'un même rôle fusionnés. `transcriptContext` met en forme (`### Utilisateur` / `### Agent (agent · modèle)`) en `MAX_CONTEXT_LENGTH − 10 000` caractères au plus : demande initiale gardée (au plus un quart, tronquée), derniers messages, ceux du milieu remplacés par une mention ; sans transcript (`complete: false`), seule `Session.prompt`. Tests : `tests/council-follow-ups.test.mjs`.

---

# Surveillance Slack

Fils et canaux Slack lus pour une session par le serveur, sans modèle, avec un jeton utilisateur ; chaque message d'un tiers est remis à la session selon les réglages. Remplace les boucles de surveillance des agents (tokens consommés à chaque réveil, arrêt à la fin de session ou à la compaction). Guide utilisateur : README, « Fils et canaux surveillés ».

Fichiers : `server/slack-watches.ts` (`SlackWatcher` : lecture, filtre, remise), `server/slack-auto-watch.ts` (`postedWatchRequest` : surveillance après un post), `server/slack-state.ts` (`SlackWatch`, validation, persistance, réglages), `server/slack.ts` (`SlackNotifier` : `addWatch`, `removeWatches`, `watchAfterPost`, `allWatches`, `WatchError`), `server/slack-api.ts` (`slackUserTransport`), `bin/cerebro-slack-watch`, `bin/slack-permalink.mjs` ; `web/src/SlackWatchSettings.tsx` (réglages, panneau Slack), `web/src/SlackWatches.tsx` (listes des vues projet et session). Tests : `tests/slack-watch.test.mjs`, `tests/slack-watch-api.test.mjs`, `tests/slack-watch-state.test.mjs`, `tests/slack-watch-unconfigured.test.mjs`.

## Jeton utilisateur

- `CEREBRO_SLACK_USER_TOKEN` (`xoxp-…`, aussi lu depuis `$CEREBRO_DATA_DIR/env`) → `SLACK_WATCH_ENABLED`. Scopes utilisateur : `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read`. Contrairement au jeton bot (conversations où le bot est présent), il lit tout ce que voit l'utilisateur, DM et canaux privés compris.
- Transport propre (`slackUserTransport`) : sa fenêtre 429 ne suspend que ses appels. Méthodes limitées à `SLACK_USER_READ_METHODS` (`conversations.replies`, `conversations.history`, `users.info`, `chat.getPermalink`) ; toute autre est refusée avant l'appel. Les posts restent au bot (`SlackAlerts.watchMessage`).
- Retiré de l'environnement des agents comme toute variable `CEREBRO_*` (`withoutCerebroVariables`).
- Absent : surveillance désactivée, routes de surveillance en 503 `SLACK_WATCH_UNCONFIGURED`, `allWatches()` → `{enabled:false, defaultDeliver, botEnabled, watches:[]}`. Le minuteur de 5 s tourne dès qu'un des deux jetons est défini ; sans jeton bot, seule l'injection aboutit.
- Avec le jeton, `AGENT_INSTRUCTIONS` ajoute la consigne `cerebro-slack-watch` (pas de boucle de surveillance, `add <permalien>` pour un fil existant).

## Modèle et persistance

```ts
interface SlackWatch {
  id: string;               // 8 caractères aléatoires
  sessionId: string;
  channel: string;          // C…, G… ou D… (pas de nom)
  threadTs: string | null;  // null : niveau principal du canal
  lastTs: string;           // dernier message lu ; seuls les suivants sont remis
  createdAt: number;
  expiresAt: number;        // now + watchTtlDays, renouvelé à chaque add
  deliver?: WatchDelivery[];  // remplace watchDeliveryLive pour cette surveillance
  label?: string;           // 200 caractères au plus
}
```

- `SlackState.watches: Map<sessionId, SlackWatch[]>`, distincte de `threads` (un fil de notification par session). Écrite dans `slack-state.json` (`watches: {sessionId: SlackWatch[]}`). Au chargement : entrée invalide ou id en double journalisé et ignoré, surveillance expirée ou de session supprimée écartée, surveillance d'une session `exited` conservée.
- Réglages (`SlackSettings`, `slack.json`, `PATCH /api/slack`, validés par `mergeSettings`) : `watchDeliveryLive` (sous-ensemble non vide de `inject|dm|notify`, défaut `['inject']`), `watchDeliveryEnded` (sous-ensemble éventuellement vide de `dm|notify`, défaut `['dm']`), `watchIntervalSec` (entier 5–3600, défaut 30), `watchTtlDays` (entier 1–365, défaut 7), `watchIncludeSelf` (défaut false), `watchAutoOnPost` (défaut true). `GET /api/slack` (`SlackStatus`) ajoute `watchEnabled`.

## Routes

| Méthode | Route | Corps / réponse |
|---|---|---|
| GET | /api/slack-watch/:id | jeton de la session (`tokenSession`) → `{watches}` |
| POST | /api/slack-watch/:id | `{channel, threadTs?, label?, deliver?, since?}` (`watchRequestFrom`) → 201 `{watch, renewed:false}`, ou 200 `{watch, renewed:true}` pour un même canal et fil : expiration repoussée, libellé et remise remplacés s'ils sont fournis, `lastTs` ramené à `since` s'il est antérieur. 400 si invalide, 409 au-delà de `MAX_WATCHES_PER_SESSION` (50) |
| DELETE | /api/slack-watch/:id/:ref | `ref` = id, `threadTs`, ou canal d'une surveillance de niveau principal → `{removed}` ; 404 si rien ne correspond |
| GET | /api/slack/watches | interface web : `SlackWatchList` `{enabled, defaultDeliver, botEnabled, watches}` de toutes les sessions (`defaultDeliver` = `watchDeliveryLive`, `botEnabled` = jeton bot défini) |
| PATCH | /api/slack/watches/:sessionId/:watchId | interface web : `{deliver}`, sous-ensemble non vide de `inject|dm|notify`, ou `null` pour suivre de nouveau `watchDeliveryLive` → `{watch}` ; 400 si invalide, 404 |
| DELETE | /api/slack/watches/:sessionId/:watchId | interface web : retire une surveillance → `{removed}` ; 404 |

Toute modification (ajout, retrait, remise, lecture qui avance `lastTs`, expiration, réglages Slack) diffuse `{type:'slack-watches'}` sur `/ws/events` (seulement si la liste a réellement changé) ; l'interface relit alors `/api/slack/watches`, et aussi à chaque reconnexion.

`cerebro-slack-watch` (via `cerebro-client.mjs`, `CEREBRO_SESSION_ID`/`CEREBRO_TOKEN`) : `add <canal> [thread_ts] | add <permalien>` avec `--label`, `--deliver a,b`, `--since <ts>` ; `list [--json]` ; `remove <id|thread_ts|canal|permalien>`. `parseSlackPermalink` : `https://<espace>.slack.com/archives/<canal>[/p<ts sans point>][?thread_ts=…]` → `{channel, threadTs}` (le lien d'une réponse désigne son fil, celui d'un message hors fil le fil qu'il ouvre, celui d'un canal seul le niveau principal).

## Surveillance automatique

`POST /api/hook/:id` avec `event:'PostToolUse'` → `watchAfterPost` (si jeton utilisateur et `watchAutoOnPost`). `postedWatchRequest(payload)` :
- `mcp__claude_ai_Slack__slack_send_message` : `tool_response` = `[{type:'text', text:'{"message_link":…,"message_context":{"message_ts":…,"channel_id":…}}'}]` ; surveille `tool_input.thread_ts` ou, à défaut, le fil ouvert par le message posté, avec `since` = `message_ts` (seules les réponses suivantes) ; canal = `channel_id` de la réponse (le `D…` d'un DM adressé à un `U…`).
- `mcp__claude_ai_Slack__slack_schedule_message` : seulement avec `thread_ts` (un message de niveau principal programmé n'a pas encore de `ts`).
- Autre outil → rien ; forme inattendue → avertissement journalisé, pas d'erreur. Un post dans un fil déjà surveillé le renouvelle.

## Lecture (`SlackWatcher.poll`, minuteur de 5 s)

- Sans lecture concurrente ; d'abord suppression des surveillances expirées ou de sessions supprimées, puis vidage des injections en attente. Rien pendant une fenêtre 429 du jeton utilisateur.
- Échues : lues depuis plus de `watchIntervalSec` (toutes au démarrage), triées de la moins récemment lue à la plus récente (tour de rôle).
- Budget : `WATCH_CALLS_PER_MINUTE` = 40 pages `conversations.*` sur une minute glissante, distinct des 45/min du bot. Chaque page consomme une unité ; budget épuisé → les surveillances restantes attendent. `users.info` (nom mis en cache) et `chat.getPermalink` n'entrent pas dans ce budget et sont sautés pendant une fenêtre 429.
- Fil : `conversations.replies {channel, ts: threadTs, oldest: lastTs}` ; niveau principal : `conversations.history {channel, oldest: lastTs}` en ne gardant que les messages sans `thread_ts` ou avec `thread_ts === ts`. Au plus `MAX_WATCH_PAGES` = 5 pages par lecture ; un historique incomplet est journalisé (messages les plus anciens perdus), un fil reprend au cycle suivant.
- `lastTs` avance sur chaque message lu, remis ou non. Une surveillance retirée pendant la lecture n'est pas remise.
- Filtre : sous-types remis seulement parmi `bot_message`, `thread_broadcast`, `file_share`, `me_message` (pas d'arrivées, modifications, suppressions) ; écartés le bot Cerebro (`auth.test` du jeton bot, une fois : `user_id`, `bot_id`) et l'utilisateur (`user === CEREBRO_SLACK_USER` sans `bot_id`) sauf `watchIncludeSelf` ; tous les autres bots sont remis. Auteur : `bot_profile.name`/`username`, sinon `users.info` (nom affiché, nom réel, nom de connexion, à défaut l’ID `U…`).

## Remise

- Les messages d'un même cycle sont regroupés par session. Modes : `watch.deliver ?? watchDeliveryLive` si la session n'est pas `exited`, sinon `watchDeliveryEnded`.
- `inject` : `injectionText` — une ligne `[Slack #<canal>[ · thread <ts>][ · <libellé>]] <auteur> : <texte décodé>` puis le permalien, par message, texte tronqué à 3 000 caractères ; une seule saisie par `typeIntoSession` (mise en file par l'agent s'il travaille). File d'attente par session tant qu'elle est `starting` ou `waiting` (un dialogue n'est jamais fermé pour elle), ou tant qu'un brouillon est saisi dans son terminal (`SessionManager.hasDraft`, sans expiration : longueur estimée par `nextDraftLength` sur les frappes de `writeUserInput`, remise à 0 par Entrée ou Ctrl+C, −1 par Retour arrière, +1 par caractère imprimable, collage compris pour 1 ; frappes ignorées pendant `waiting`, qui vont au dialogue ; remise à 0 au lancement d'un processus d'agent). Le même brouillon retient les réponses d'un fil de session (`SlackPoller.pollThread` s'arrête avant le message, relu depuis `lastTs`, et `DRAFT_HELD_REPLY` est posté une fois par message retenu ; une touche pour le dialogue d'une session `waiting` passe : `entrée`, `échap`, ou chiffre/y/n hors fil `ask` et hors questions). Session terminée ou saisie échouée → modes de `watchDeliveryEnded` non encore utilisés pour ces messages.
- `dm`, `notify` : `SlackAlerts.watchMessage` (jeton bot), en arrière-plan avec reprise après 429 ; mrkdwn citant chaque message sous « *auteur* dans <provenance> · Voir dans Slack », précédé de l'en-tête de session (` · session terminée` le cas échéant) et suivi du lien Cerebro. `dm` : message propre dans le DM. `notify` : réponse dans le fil de notification de la session, nouveau fil (comme `cerebro-notify`) si la session vit sans fil, DM si elle est terminée. Les alertes de tour ne sont pas modifiées.

## Interface

Refonte : le panneau Slack de la barre d'état passe aussi dans Réglages › Machine › Slack au lot 2 ([SPEC-UI-2]) ; les messages des fils surveillés vont aussi au topic du fil au lot 7 ([SPEC-TP-2], `docs/refonte/spec-topics.md`).

- Panneau Slack de la barre d'état, section « Fils surveillés » (`SlackWatchSettings`) : cases des modes « Session active » (le dernier coché est verrouillé) et « Session terminée » (aucun : messages ignorés), relecture d'un fil (s), durée de vie (j), « Surveiller après un post », « Inclure mes messages ». Sans jeton utilisateur, message d'activation ; sans jeton bot, DM et Notification indiquent « jeton du bot requis ».
- `SlackWatches` : carte « Fils Slack surveillés » de l'onglet Sessions de la vue projet (avec lien vers la session, « (terminée) ») et de l'onglet Slack de l'inspecteur de la vue session ; par surveillance : libellé ou « Fil »/« Canal entier », canal, date du fil, expiration, dernier message lu, cases de remise (remise propre cochée, sinon celle des réglages marquée « par défaut » ; dernier mode verrouillé ; bouton « Par défaut » pour revenir aux réglages ; désactivées pour une session terminée, où s'applique `watchDeliveryEnded`), bouton « Retirer ». Masquée sans surveillance.

## Réglages Slack par projet

- `Project.slackSettings: ProjectSlackSettings | null` (colonne `projects.slack_settings`, JSON ; null : réglages de la machine). `ProjectSlackSettings` = `{mode:'off'|'custom', waiting, idle, agentMessages, watchDeliveryLive (non vide), watchDeliveryEnded}` (`shared/types.ts`, où vivent aussi `WATCH_DELIVERIES`/`WATCH_ENDED_DELIVERIES`, réexportés par `machine.ts`). `parseProject` lit l'absence (serveur plus ancien) comme null.
- `PATCH /api/projects/:id` `{slackSettings: ProjectSlackSettings | null}` validé strictement par `projectSlackSettingsFrom` (400 « Réglages Slack du projet invalides »).
- `projectSettings(machine, own)` (`slack-state.ts`) → réglages effectifs : null → ceux de la machine ; `custom` → ses champs remplacent ceux de la machine ; `off` → `waiting`/`idle`/`agentMessages` false, `watchDeliveryLive=['inject']`, `watchDeliveryEnded=[]`. `delaySeconds` et les réglages de lecture (`watchIntervalSec`, `watchTtlDays`, `watchIncludeSelf`, `watchAutoOnPost`) restent ceux de la machine.
- `SlackNotifier.settingsFor(projectId)` les fournit à `SlackAlerts` (alertes automatiques et leur délai, par projet de la session), à `OperationResults.wanted` (par `result.projectId`, null hors projet) et à `SlackWatcher` (remise, par session). `agentMessagesRefusal(sessionId)` → motif du 503 de `cerebro-notify` (« pour ce projet » si le projet a ses propres réglages). `WatchHooks.posting(sessionId)` est faux pour un projet `off` : la remise propre d'une surveillance (`watch.deliver`) est alors ignorée.
- Non concernés : fin de tour reportée dans le fil d'une session après une réponse qu'on y a tapée (`relayTurnEnd`, [SPEC-SL-2]), messages entre machines.
- Interface : bouton « Slack[ : coupé | : personnalisé] » de l'en-tête projet → `ProjectSlackDialog` (Réglages généraux / Aucun envoi / Personnalisé ; valeurs initiales d'un réglage personnalisé : celles de la machine). La carte « Fils Slack surveillés » prend la remise du projet comme défaut (« par défaut (projet) ») et grise les cases d'un projet `off` (« Slack coupé pour ce projet »).
- Refonte : ce réglage passe dans Réglages › Projet › Slack du projet au lot 2 ([SPEC-UI-2], [SPEC-UI-9]).

# Surveillance des pipelines

Pipelines GitLab et runs GitHub Actions lus pour une session par le serveur, sans modèle, avec l'authentification locale de `glab` et `gh` ; la fin du pipeline est remise à la session comme une réponse Slack surveillée. Remplace les relectures `glab api …/pipelines/<id>`, `gh run view`/`watch` et les boucles `sleep` des agents (jetons consommés à chaque relecture, arrêt avec la session).

Fichiers : `server/pipeline-url.ts` (`parsePipelineUrl`), `server/pipeline-watches.ts` (`PipelineWatcher` : lecture, persistance, remise ; `PipelineWatchError`), `server/hook-routes.ts` (routes des sessions), `server/system-routes.ts` (routes de l'interface), `bin/cerebro-pipeline-watch` ; `shared/machine.ts` (`PipelineWatchInfo`, `parsePipelineWatchList`), `web/src/PipelineWatches.tsx` (`usePipelineWatchList`, `PipelineWatchesPanel`). Tests : `tests/pipeline-watch.test.mjs` (glab et gh simulés sur le PATH).

## [SPEC-PW-1] Cibles

`parsePipelineUrl(url)` → `{provider, webHost, project, kind, number}` ou null :
- GitLab, reconnu au segment `/-/` : `https://<hôte>/<groupe>/…/<projet>/-/pipelines/<id>[/…]` (`kind:'pipeline'`), `…/-/merge_requests/<iid>[/…]` (`kind:'merge_request'`).
- GitHub : `https://<hôte>/<owner>/<repo>/actions/runs/<id>[/attempts/<n>|/job/<id>|…]` (`kind:'run'`), `https://<hôte>/<owner>/<repo>/pull/<n>[/…]` (`kind:'pull_request'`).
- Requête et fragment ignorés ; autre forme → null (400 « URL non reconnue »).

## [SPEC-PW-2] Lecture

- Outils lancés par `execFile` (sans shell, `cwd` = dossier temporaire pour que glab ne déduise pas l'hôte d'un dépôt, délai 20 s) : `glab api --hostname <hôte d'API> <chemin>`, `gh api --hostname <hôte> <chemin>`. Erreurs classées : outil absent (`ENOENT`) → 503 « glab est introuvable… » ; sortie mentionnant 401, `auth login`, « not logged » ou « no token » → 503 « glab n'est pas authentifié sur <hôte> : lance glab auth login --hostname <hôte> » ; 404 → 404 « introuvable » ; autre → 502 avec le message de l'outil.
- Hôte d'API GitLab : l'hôte de l'URL peut différer de celui où glab est connecté (`esturgeon-ci.btgroup.io` dans les liens web, `esturgeon.btgroup.io` pour glab). Candidats : l'hôte de l'URL puis les hôtes de `glab auth status` (`Logged in to <hôte> as`) ; retenu le premier où `projects/<chemin encodé>` répond avec un `web_url` sur l'hôte de l'URL. Mémorisé dans la surveillance (`apiHost`) et en cache.
- Pipeline GitLab : `projects/<p>/pipelines/<id>`. États finaux : `success`, `failed`, `canceled`, `skipped`, `manual` (bloqué sur un job manuel : sinon la surveillance ne finirait jamais). Jobs en échec : `pipelines/<id>/jobs?scope[]=failed&per_page=100` et `pipelines/<id>/bridges?per_page=100` (statut `failed`), sans ceux en `allow_failure`, lus seulement pour un état `failed`. Durée : `duration`, à défaut `finished_at − (started_at ?? created_at)`.
- Merge request GitLab : `projects/<p>/merge_requests/<iid>` ; suivi de `head_pipeline` s'il porte le `sha` de la MR ou une ref `refs/merge-requests/<iid>/merge` (pipeline de résultat fusionné) ; sinon « aucun pipeline pour le commit <sha court> », on attend. Relu à chaque passage : un nouveau push fait suivre le nouveau pipeline.
- Run GitHub : `repos/<o>/<r>/actions/runs/<id>`, fini quand `status = completed` (toutes les valeurs de `conclusion`). Jobs en échec (`failure`, `timed_out`, `startup_failure`) : `runs/<id>/jobs?filter=latest&per_page=100`, nom et `html_url`. Durée : `updated_at − run_started_at`.
- Pull request GitHub : `repos/<o>/<r>/pulls/<n>` → `head.sha`, puis `actions/runs?head_sha=<sha>&per_page=100` ; fini quand il existe au moins un run et que tous sont `completed`. État global : échec si un run échoue, sinon annulé si un run est annulé, sinon réussi. Aucun run : on attend. Un nouveau `head.sha` fait suivre ses runs.

## [SPEC-PW-3] Modèle, persistance, cycle de vie

```ts
interface PipelineWatch {
  id: string;            // 8 caractères aléatoires
  sessionId: string;
  url: string;           // telle que donnée
  target: PipelineTarget; // provider, webHost, apiHost, project, kind, number
  label?: string;        // 200 caractères au plus
  createdAt: number;
  expiresAt: number;     // createdAt + 24 h, repoussé par un nouvel ajout
  state: string | null;  // dernier état lu (« pipeline #135960 : en cours »)
  link: string | null;   // page du pipeline ou du run suivi quand il y en a un seul (MR : son pipeline de tête)
  failures: number;      // lectures en échec consécutives
  lastError: string | null;
  failureReported: boolean;
}
```
- Fichier `DATA_DIR/pipeline-watches.json` (`{watches: PipelineWatch[]}`), réécrit à chaque changement, relu au démarrage : entrée invalide journalisée et ignorée, surveillance d'une session supprimée écartée, d'une session terminée conservée.
- Minuteur de 5 s, sans lecture concurrente : vidage des remises en attente, puis lecture de chaque surveillance lue depuis plus de `PIPELINE_POLL_INTERVAL_MS` (30 s ; toutes au démarrage).
- Ajout : lecture immédiate (validation de l'URL, de l'outil, de l'authentification et de l'existence). Déjà fini → aucune surveillance créée, réponse `{finished: true, summary}` affichée par la CLI. En cours → surveillance créée (201) ou renouvelée pour la même cible (200, `renewed`). Au plus 20 par session (409).
- Fin : message remis, surveillance retirée. Expiration (24 h) : message « surveillance arrêtée après 24 h », surveillance retirée. Session supprimée : surveillance retirée sans message.
- Lectures en échec : à la 3ᵉ consécutive (`PIPELINE_FAILURE_THRESHOLD`), un message unique à la session avec l'erreur ; la lecture continue, une lecture réussie remet le compteur à zéro et réarme le signalement.

## [SPEC-PW-4] Remise

- Texte : `[Pipeline GitLab <projet> · MR !<iid> · pipeline #<id> · <libellé>] <état> en <durée>`, l'URL web, puis pour un échec `Jobs en échec :` et une ligne `- <nom> (<stage>) <url>` par job (pont : URL du pipeline enfant). GitHub : `[GitHub Actions <o>/<r> · run #<id>|PR #<n> …]`, et pour une PR une ligne par run (`- <workflow> (run <id>) : <état> <url>`) suivie de ses jobs en échec.
- Modes selon les réglages Slack de la session (`SlackNotifier.settingsFor` de son projet), comme une réponse Slack surveillée : session non `exited` → `watchDeliveryLive` (défaut `inject`), sinon `watchDeliveryEnded`. Sans jeton bot (`SLACK_ENABLED` faux) : `inject` seulement, et rien pour une session terminée (journalisé).
- `inject` : file par session, tapée par `typeIntoSession` quand la session n'est ni `starting` ni `waiting` et sans brouillon (`hasDraft`) ; session terminée ou saisie échouée → modes de `watchDeliveryEnded`. `dm`/`notify` : `SlackAlerts.watchMessage` (via `SlackNotifier.postWatchMessage`).

## [SPEC-PW-5] Routes et CLI

| Méthode | Route | Corps / réponse |
|---|---|---|
| GET | /api/pipeline-watch/:id | jeton de la session → `{watches}` |
| POST | /api/pipeline-watch/:id | `{url, label?}` → 201 `{watch, renewed:false}`, 200 `{watch, renewed:true}`, 200 `{finished:true, summary}` ; erreurs de [SPEC-PW-2], 400 URL ou libellé invalide, 409 au-delà de 20 |
| DELETE | /api/pipeline-watch/:id/:ref | `ref` = id ou URL de la cible → `{removed}` ; 404 |

Routes exclues de la protection par `CEREBRO_BIND_TOKEN` (jeton de session, comme `/api/slack-watch/`).

Interface web (protégées par `CEREBRO_BIND_TOKEN` comme les autres) : `GET /api/pipelines/watches` → `PipelineWatchList` `{watches: PipelineWatchInfo[]}` de toutes les sessions (vue à plat : `provider`, `project`, `kind`, `number`, `link`, `state`, `failures`, `lastError`…) ; `DELETE /api/pipelines/watches/:sessionId/:watchId` → `{removed}`, 404 sinon. Tout changement de cette vue (ajout, retrait, état lu, erreur, fin) diffuse `{type:'pipeline-watches'}` sur `/ws/events` ; l'interface relit alors la liste, et aussi à chaque reconnexion.

`cerebro-pipeline-watch add <url> [--label "Texte"]`, `list [--json]`, `remove <id|url>`. `AGENT_INSTRUCTIONS` ajoute toujours la consigne : attendre un pipeline ou un run avec `cerebro-pipeline-watch add <url>`, jamais par une boucle ou `sleep`, ni en relisant son état.

## [SPEC-PW-6] Interface

- Vue session : onglet CI de l’inspecteur, toujours présent ; son badge compte les surveillances de la session et passe à l’orange quand l’une d’elles a des lectures en échec. `PipelineWatchesPanel` y affiche une ligne par surveillance : libellé (à défaut la cible), fournisseur et projet (« GitLab edop/edop-app »), cible en lien vers `link ?? url` dans un nouvel onglet (« pipeline #…, MR !…, run #…, PR #… ↗ »), état lu, échéance (« expire dans … », date en infobulle), bouton picto corbeille « Ne plus surveiller » (action différée de 5 s), et sous la ligne, en rouge, « N lectures en échec : <erreur> ». En dessous de 760 px, les éléments d'une ligne passent à la ligne.
- Refonte : toutes les surveillances se lisent dans Git › Pipelines surveillés au lot 2, étape C ([SPEC-UI-8]).
- Pas de pastille dans la vue mobile (les fils Slack n'y en ont pas). Pas d'ajout depuis l'interface : la surveillance se crée par `cerebro-pipeline-watch add`.

# Calendrier Outlook

Avertit l'utilisateur de ses rendez-vous Outlook dans la puce « prochaine réunion » de la barre du haut, 5 minutes avant leur début.

Refonte : fenêtre de lecture, lieu, rappels par message direct Slack et écran Agenda au lot 6 ([SPEC-AG-1], [SPEC-AG-4], [SPEC-AG-6], `docs/refonte/spec-agenda.md`).

## Source

- `CEREBRO_CALENDAR_ICS_URL` : lien ICS d'un calendrier publié depuis Outlook web (Paramètres, Calendriers partagés, Publier un calendrier). Microsoft Graph a été écarté : l'application demandait l'accord d'un administrateur du locataire, même pour `Calendars.ReadBasic`.
- Le lien donne accès à tout l'agenda : il se place dans `$CEREBRO_DATA_DIR/env`. Les agents ne le reçoivent pas (`withoutCerebroVariables`, `server/agent-env.ts`). Il n'apparaît ni dans les réponses de l'API, ni dans les journaux, ni dans les messages d'erreur.
- Variable absente : `GET /api/calendar` répond `enabled: false` et la puce n'est pas affichée. Chaque machine lit sa propre variable ; la puce interroge la machine affichée.

## Lecture (`server/calendar.ts`)

- `CalendarFeed` lit le lien au démarrage puis toutes les 5 minutes (minuteur arrêté à la fermeture du serveur), avec un délai maximal de 30 s par lecture.
- Échec : `error` vaut « Lecture du calendrier impossible (HTTP <code>) », « Lecture du calendrier impossible (<code réseau ou délai dépassé>) » ou « Calendrier illisible : <message du parseur> ». Les rendez-vous de la dernière lecture réussie restent servis avec sa date (`fetchedAt`). Une lecture réussie efface l'erreur.
- `expandCalendar(ics, from, to)` analyse le flux avec `ical.js`. Les fuseaux `VTIMEZONE` du flux sont enregistrés avant la lecture des dates : Outlook nomme ses fuseaux à la manière de Windows (`Romance Standard Time`), et les heures obtenues ne dépendent pas du fuseau du processus.
- Séries récurrentes : les occurrences de la `RRULE` (sans les `EXDATE`) qui chevauchent la fenêtre, sauf celles remplacées par une exception (`VEVENT` de même `UID` avec `RECURRENCE-ID` égal à l'occurrence). Chaque exception est traitée comme un rendez-vous simple à ses propres dates, qu'elle ait ou non sa série dans le flux (Outlook publie parfois une occurrence isolée sans sa série). Au plus 5 000 occurrences parcourues par série.
- Écartés : `STATUS:CANCELLED` et les journées entières (`DTSTART` de type date).
- Seuls le titre (`SUMMARY`, « (sans titre) » s'il manque) et les horaires sont gardés : `CalendarEvent {title, start, end}` (millisecondes). Fenêtre calculée à chaque lecture : de 1 h avant à 48 h après.

## Route

- `GET /api/calendar` → `CalendarStatus {enabled, events, fetchedAt, error}` ; `events` ne garde que les rendez-vous non terminés, triés par début puis par fin.
- Une machine d'une version antérieure répond 404 : `getCalendar` (`web/src/api.ts`) le lit comme `enabled: false`, sans erreur affichée.

## Puce de la barre du haut (`web/src/frame/NextMeetingChip.tsx`)

- Puce de la barre du haut : le prochain rendez-vous (« dans N min » dans l'heure qui précède, sinon ses horaires), à défaut celui en cours (« jusqu'à 16:00 »), à défaut « Aucun rendez-vous ». Un clic ouvre le panneau de la liste, qui se ferme par Échap ou un clic à l'extérieur. Absente si `enabled` vaut faux.
- Lecture de `GET /api/calendar` toutes les 60 s, horloge propre de 10 s pour l'affichage et les signaux.
- Panneau : les rendez-vous en cours (« jusqu'à 16:00 »), puis le ou les prochains, ceux qui commencent au même instant que le premier à venir. Chaque ligne donne l'horaire (jour abrégé s'il ne s'agit pas d'aujourd'hui) et le titre. Sans rendez-vous à venir dans les 48 h : « Aucun rendez-vous d'ici 48 h ».
- Alerte : de 5 minutes avant le début jusqu'au début, la ligne du rendez-vous et la puce passent en couleur d'attente avec « dans N min » (« maintenant » sous une minute). Au début, le rendez-vous passe en cours.
- Nouveau rendez-vous : un rendez-vous apparu dans le flux depuis la lecture précédente clignote dans la liste du panneau, et la puce porte un point, jusqu'à ce que l'utilisateur clique dessus (ou l'active au clavier, Entrée ou Espace). Il est affiché même s'il n'est ni en cours ni le prochain, à sa place chronologique, avec la mention « nouveau ». Un rendez-vous qui entre seulement dans la fenêtre glissante des 48 h n'est pas nouveau : n'est nouveau qu'un rendez-vous inconnu qui commence avant l'ancienne limite de la fenêtre (`fetchedAt` de la lecture précédente + 48 h, `CALENDAR_WINDOW_AFTER_MS` de `shared/machine.ts`). Un rendez-vous déplacé ou renommé change de clé (début et titre) et compte comme nouveau. Sans état mémorisé (premier affichage dans ce navigateur), les rendez-vous présents servent de référence et aucun ne clignote. L'état (limite de la fenêtre, rendez-vous connus, rendez-vous non vus) est mémorisé par ce navigateur et par machine (`cerebro.agendaSeen.<machine|local>`), relu avant chaque mise à jour pour rester cohérent entre onglets, et débarrassé des rendez-vous commencés absents de la lecture (un rendez-vous absent d'une lecture mais pas encore commencé reste connu, pour ne pas clignoter de nouveau s'il revient). Ni bip ni notification pour un nouveau rendez-vous. Échec d'écriture du stockage : ligne rouge dans le panneau. Avec `prefers-reduced-motion`, la ligne est mise en évidence sans clignoter.
- Signaux de l'alerte : au début de l'alerte (5 minutes avant le début, ou au chargement si on est déjà dans cette fenêtre), un bip (`beepAgenda`, `web/src/notify.ts`, trois notes identiques, distinct des bips des sessions) et une notification système « Cerebro — Rendez-vous dans N min » (corps : horaire et titre ; `tag` propre au rendez-vous, ce qui évite les doublons entre onglets ; `silent`, le son venant du bip ; un clic ramène la fenêtre au premier plan). Une seule fois par rendez-vous (début et titre) et par page chargée ; un bip pour plusieurs rendez-vous simultanés, une notification par rendez-vous.
- Deux boutons à icône seule dans le titre du panneau, `aria-pressed`, mémorisés par ce navigateur et actifs par défaut : cloche pour la notification (`cerebro.agendaNotif`), haut-parleur pour le bip (`cerebro.agendaBeep`). Ils sont indépendants des boutons « Son » et « Notif » de la barre d'état. Activer la cloche demande la permission du navigateur si elle n'a pas été donnée ; une permission refusée s'affiche en rouge dans le panneau (« Notifications bloquées par le navigateur »).
- La lecture de `GET /api/calendar` continue onglet caché, pour que les signaux partent à l'heure ; le navigateur peut alors retarder l'horloge de la puce jusqu'à une minute.
- Erreur de lecture du flux : ligne rouge avec le message et l'heure de la dernière lecture réussie, les rendez-vous connus restant affichés. Échec de la requête elle-même : « Agenda indisponible : <message> ».
- La vue mobile n'a pas la puce.

# Comptes Claude

Plusieurs abonnements Claude servent les sessions Claude sans que l'utilisateur ait à choisir.

## Comptes (`server/claude-accounts.ts`)

- Compte principal : la configuration habituelle (`~/.claude`, ou `CLAUDE_CONFIG_DIR` du serveur). Son identifiant est `null`.
- Comptes supplémentaires : chaque sous-dossier `~/.claude-accounts/<nom>/` (nom : `[a-z0-9-]+`) est un `CLAUDE_CONFIG_DIR`. `node scripts/claude-account.mjs <nom>` le crée : liens symboliques vers `~/.claude` pour ce qui reste commun (`projects/` donc historiques et mémoire, `sessions/` donc le registre des sessions en cours que lisent `SendMessage` et le bouton « @ », `settings.json`, `CLAUDE.md`, `skills/`, `plugins/`, `hooks/`, `scripts/`…), fichiers propres pour les identifiants, `.claude.json` (amorcé avec les clés de premier lancement) et les fichiers d'organisation. Il lance ensuite `CLAUDE_CONFIG_DIR=<dossier> claude auth login` quand le compte n'a pas de connexion (`oauthAccount` absent du `.claude.json`) ou avec `--login`, si l'entrée standard est un terminal ; sinon il affiche la commande.
- Libellé d'un compte : `oauthAccount.emailAddress` de son `.claude.json`, à défaut son nom (« principal » pour le compte principal).
- `GET /api/claude-accounts` → `[{id: string|null, label}]`.

## Session

- `sessions.claude_account` (TEXT, null = principal) ; `Session.claudeAccount`.
- Lancement Claude : `claudeAccount` du corps de lancement (absent = choix automatique, `null` = principal, nom = ce compte ; compte inconnu → 400).
- Reprise : elle garde le compte de la session s'il est connecté et sous le seuil de saturation (le changer perd le cache de prompt) ; sinon (saturé, déconnecté ou disparu) elle passe par le choix automatique, et le nouveau compte est enregistré dans `sessions.claude_account`. Sans `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`, Claude Code 2.1.352 ouvre en interactif l'écran « This session belongs to another account » ; avec, il continue la même conversation (même identifiant), vérifié le 2026-12-18.
- Environnement du PTY : `CLAUDE_CONFIG_DIR=<dossier>` pour un compte supplémentaire, rien pour le principal ; `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` pour toute session Claude. Un compte dont le dossier a disparu fait échouer le lancement avec un message.
- Confiance des dossiers : écrite dans le `.claude.json` du compte de la session.
- Appels headless Claude (`server/headless.ts`) : même choix automatique, et `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` pour qu'un `--resume` d'une conversation d'un autre compte continue. La découverte du catalogue reste sur le compte principal.

## Choix automatique

- Charge d'un compte = pourcentage le plus haut de ses fenêtres (5 h, semaine, semaine par modèle), d'après les derniers chiffres connus, une fenêtre dont la date de réinitialisation est passée valant 0.
- Comptes écartés : non connectés (identifiants absents, `refreshTokenExpiresAt` passé, HTTP 401 de l'API d'usage). Compte sans chiffres connus : charge 0, pour qu'une session renouvelle son jeton.
- Chrome coché ne change pas le choix du compte : une session Chrome peut partir sur n'importe quel compte.
- Seuil de saturation : 90 % (`ACCOUNT_SATURATION_PERCENT`). Parmi les comptes connectés sous ce seuil, on prend celui dont la fenêtre « Semaine » se réinitialise la première, comparée à l'heure près (une semaine non consommée à sa réinitialisation est perdue ; date inconnue en dernier) ; à égalité, la plus petite charge, puis le moins de sessions Claude en cours, puis l'ordre de la liste. Si aucun compte n'est sous le seuil : la plus petite charge, puis les mêmes départages.
- Avant de choisir, le lancement attend au plus 3 s un relevé de moins de 2 min.
- Les derniers chiffres de chaque compte sont conservés dans `<DATA_DIR>/claude-usage.json` : un compte dont le jeton d'accès a expiré (aucune session ne l'a renouvelé) garde sa charge connue après un redémarrage.

## Jauges

- Fenêtres d'un compte, lues dans l'API d'usage OAuth : `five_hour`, `seven_day`, `seven_day_opus` et `seven_day_sonnet`, puis une fenêtre « Semaine <modèle> » par entrée de `limits` de `kind: "weekly_scoped"` qui nomme un modèle (`scope.model.display_name`, « Fable » observé le 2026-12-18), sauf modèle déjà couvert. Elles comptent toutes dans la charge du choix automatique. Les compteurs de réinitialisations offertes (« Full reset », « Fable reset » de la page d'usage de claude.ai) ne sont pas dans cette API : Cerebro ne les affiche pas.
- Compte non connecté (identifiants absents, HTTP 401 de l'API d'usage) : l'erreur de sa jauge se termine par « Reconnexion : <commande> », `claude auth login` pour le principal, `node scripts/claude-account.mjs <nom> --login` pour un compte supplémentaire.
- `GET /api/usage` renvoie une entrée Claude par compte, avec `account: {id, label}` (absent pour les autres agents et les serveurs antérieurs). Chaque compte est relevé au plus toutes les 2 min.
- L'interface affiche le libellé du compte à côté du logo Claude quand il y a plusieurs comptes.
- Les sessions lisent les mêmes chiffres avec `cerebro-usage` (voir `GET /api/session-usage/:id`), un bloc par compte.
- Le formulaire de lancement propose « Compte : auto » et chaque compte quand il y en a plusieurs.
