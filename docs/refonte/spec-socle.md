# Refonte · socle : dossier de travail et fin des commandes Slack

Décisions de l'utilisateur des 19 et 20 décembre 2026, reprises des maquettes (`docs/refonte/maquettes.html`, Synthèse). Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible d'un mot.

Lots : [SPEC-WS-1] et [SPEC-SL-1] à [SPEC-SL-4] au lot 1 du plan (`docs/refonte/PLAN.md`), [SPEC-WS-2] au lot 5 avec le planificateur.

## [SPEC-WS-1] Dossier du projet par défaut

- Un projet créé sans `workspaceMode` part en `shared` (« Dossier du projet »). Deux défauts changent : celui du paramètre de `CerebroDatabase.createProject` (`server/db.ts:954`) et celui de `POST /api/projects`, qui retient aujourd'hui `isolated` quand le champ est absent (`server/project-routes.ts:157` ; une valeur inconnue reçoit un 400 avant, lignes 152-153). `isolated` (« Worktree Git par conversation ») reste accepté par la route et se choisit ensuite dans les réglages du projet ou dans la fenêtre « Nouvelle session ».
- Projets existants : aucune migration de données (choix de cette spec). La valeur enregistrée ne distingue pas un choix explicite de l'ancien défaut. Sur la machine principale, 20 projets sur 23 sont déjà en `shared` (lecture seule de `~/.cerebro/cerebro.db` le 20/12/2026).
- `parseProject` (`shared/types.ts:862`) garde `isolated` pour un projet reçu sans `workspaceMode` d'une machine plus ancienne : ce défaut décrit le comportement de cette machine.
- Le défaut SQL de `projects.workspace_mode` reste `'isolated'` : l'insertion passe toujours la valeur (`server/db.ts:978`), et changer le défaut d'une colonne demande de reconstruire la table.
- Les sessions ouvertes à la main suivent le mode du projet. Les lancements automatiques suivent [SPEC-WS-2].
- Interface : le formulaire « Nouveau projet » (`web/src/NewProjectForm.tsx`) n'envoie que le nom et le chemin et ne change pas ; la vue mobile ne crée pas de projet. Le groupe de boutons « Dossier » (`WorkspaceModeControl`) affiche le mode du projet, donc « Dossier du projet » pour un nouveau projet.

Tests attendus : `createProject` et `POST /api/projects` sans mode → `shared` ; avec `isolated` → `isolated` ; valeur inconnue → 400, comme aujourd'hui ; base existante rouverte par le nouveau code : aucun projet ne change de mode.

## [SPEC-WS-2] Copie isolée par tâche lancée automatiquement

- Une tâche lancée par le planificateur ([SPEC-PL-6]) travaille dans sa propre copie isolée (worktree Git), quel que soit le mode du projet. Ses sous-tâches s'y succèdent, chacune partant du code laissé par la précédente.
- La copie est créée au lancement de la première sous-tâche, depuis la branche courante du dossier du projet, comme la copie d'une conversation (`server/provenance.ts` : `git worktree add`, lien symbolique `node_modules`, contenu de départ). Elle entre dans l'inventaire des copies (`worktree_inventory`) ; son record JSON reçoit `taskId`, comme il reçoit déjà `conflictResolution`. Les sessions des sous-tâches s'y rattachent l'une après l'autre, comme les étapes d'un epic partagent aujourd'hui un même dossier.
- À la fin de la dernière sous-tâche, Cerebro commite le travail de la copie par le commit automatique existant (`Project.commitSettings`, sans push) ([SPEC-PL-7]).
- Valider la tâche réintègre la copie dans la branche du dossier du projet par l'intégration existante (`prepare-merge`, `merge`), avec ses blocages : dossier cible non propre, session au travail dans le dossier, conflits prévus. Un blocage laisse la tâche « À valider » avec le blocage nommé ; rien n'est forcé.
- Intégrer la copie d'une tâche « À valider » depuis l'écran Git ([SPEC-UI-8]) vaut « Valider » : la tâche est terminée de la même façon. Tant que la tâche travaille, sa copie n'offre que « Diff ».
- Un conflit prévu se règle dans la copie avant la réintégration, comme aujourd'hui (`update-from-target`, « Résoudre avec l'IA », `server/conflict-resolution.ts`). La fin de la résolution reste un geste de l'utilisateur.
- Dans un epic, chaque tâche a sa copie. Une tâche qui en attend une autre ([SPEC-DP-1]) crée la sienne après la réintégration de celle-ci, donc à partir de son code.
- Un epic confié à une session imposée ([SPEC-PL-8]) enchaîne ses tâches dans cette session et dans le dossier de l'epic (`epic_workspaces`), comme le mode « une seule session » actuel (`EpicRun.singleSession`, `server/epic-runner.ts`).
- Après la réintégration, la copie suit le nettoyage automatique existant (copie intégrée, propre et inutilisée). Ce nettoyage ne retient aujourd'hui que les copies rattachées à une session (`r.sessionId !== null`, `server/worktrees.ts:2258`) : il s'étend aux copies qui portent un `taskId`, dont la dernière session est fermée.
- Le push suit le réglage du projet : « Push dès qu'un commit arrive sur la branche du dossier du projet » (`auto_push`) pousse le merge. Une tâche sans relecture demandée est réintégrée sans regard humain ([SPEC-PL-7], choix de cette spec) : avec ce réglage, son code part aussitôt sur le dépôt distant.

Tests attendus : un projet en `shared` dont une tâche part seule crée une copie ; deux sous-tâches de la même tâche voient le même dossier ; une tâche dont la dépendance n'est pas réintégrée ne crée pas de copie ; un dossier cible modifié bloque la réintégration et laisse la tâche « À valider ».

## [SPEC-SL-1] Entrées Slack : ce qui part, ce qui reste

La vue mobile remplace les commandes Slack et fait plus. Les alertes et les fils surveillés restent.

| Entrée | Code actuel | Devenir |
|---|---|---|
| DM `help`, `aide`, `?` | `SlackDmCommands.handle`, `helpText` (`server/slack-commands.ts`) | supprimée |
| DM `list`, `liste`, `projets` | `projectListText` | supprimée |
| DM `? question`, dont les formulations factuelles (`? etat …`) | `answerQuestion` (`server/ask.ts`), `answerFactQuestion` (`server/facts.ts`) | supprimée |
| DM `council: …` | `parseCouncilCommand`, `answerCouncil`, council `origin: 'slack'` | supprimée |
| DM `projet: instruction` | `parseDmCommand`, `injectDmMessage`, `DRAFT_PENDING_REPLY` | supprimée |
| Autre message tapé dans le DM | réponse « Message non reconnu. » | plus lu |
| Réponse dans le fil d'une commande | fils `fromDm`, créés par `server/slack-commands.ts:172-183` | disparaît avec les commandes |
| Réponse dans le fil de notification d'une session | `SlackPoller.pollThread`, `answerQuestions`, `injectReply`, `DRAFT_HELD_REPLY` ; fin de tour suivante reportée dans le fil par `armReply` (`server/slack-state.ts:296`) et `relayTurnEnd` (`server/slack-alerts.ts:319`) | gardée, report de la fin de tour compris |
| Fils et canaux surveillés | `SlackWatcher` (SPEC.md, « Surveillance Slack ») | gardés ; leurs messages vont aussi au topic du fil ([SPEC-TP-3]) |
| Alertes, `cerebro-notify`, résultats d'opérations | `SlackAlerts`, `OperationResults` | gardés |

Réponse dans le fil de notification d'une session gardée (choix de cette spec) : SPEC.md distingue les commandes (DM) des réponses (fil d'une session), la demande vise les commandes, et répondre à une autorisation depuis sa notification reste plus court que d'ouvrir la vue mobile.

## [SPEC-SL-2] Retraits

- `SlackPoller.pollDm` disparaît : le DM n'est plus lu par `conversations.history`, et ses pages rendent leur part du budget de lecture aux fils. `SlackState.dmCursor` n'est plus écrit ; un `slack-state.json` qui le contient se lit sans erreur.
- Fichiers supprimés : `server/slack-commands.ts`, `server/ask.ts` et `server/facts.ts`, dont les commandes étaient le seul appelant (relevé le 20/12/2026). Retirés aussi : `DRAFT_PENDING_REPLY` (`server/slack-format.ts`), le champ `fromDm` des fils (`server/slack-state.ts`, lu comme absent dans un ancien fichier) et la clause de `keepThread` qui le lit (`server/slack-polling.ts:152`), le paramètre `onDmMessage` de `SlackPoller`, et dans `server/slack.ts` l'import de `slack-commands.ts`, le champ `commands`, `handleDmMessage`, `answerDmQuestion` et `injectDmMessage`.
- Gardé : `relayTurnEnd` (`server/slack-alerts.ts:319`). Il ne sert pas qu'aux commandes : après une réponse tapée depuis le fil de notification d'une session, `armReply` (`server/slack-polling.ts:232`) arme `awaitingReply`, et `relayTurnEnd` reporte la fin de tour suivante dans ce fil. Seule disparaît la création des fils `fromDm`.
- `server/ask.ts` était le seul appelant de `query` du SDK avec `server/catalog.ts` : `claudeQueryOptions` (`server/agents.ts:264`) et la dépendance `@anthropic-ai/claude-agent-sdk` restent, pour la découverte du catalogue.
- Élection du répondant général supprimée : `peers.generalResponder`, `generalStatus`, `acquireGeneral`, le claim général, leurs routes (`server/system-routes.ts:63-72`), `GeneralSlackLead` (`web/src/Sidebar.tsx:277`), `GeneralSlackStatus` et `parseGeneralSlackStatus` (`shared/machine.ts:50`, `:368`), `getGeneralSlack` et `acquireGeneralSlack` (`web/src/api.ts:266-272`). Seules les commandes sans projet l'utilisaient (`server/slack-commands.ts:85` ; commentaire de `server/slack-alerts.ts:406`). Un claim général présent dans l'état des pairs est ignoré à la lecture.
- Gardée : la prise de main par projet (`peers.owns`, `acquire`, `projectStatus`, `SlackLead` de l'en-tête projet). Elle ne décide plus qu'une chose : quelle machine envoie sur Slack les résultats d'opérations d'un projet commun à plusieurs machines (`server/slack-alerts.ts:410`, seul appelant restant de `owns`). Une machine qui n'a pas la main n'envoie pas les résultats des opérations qu'elle lance sur ce projet, et aucune autre ne les envoie à sa place : un résultat reste sur la machine qui l'a produit (comportement d'avant la refonte, fixé par `tests/notifications.test.mjs`, « an operation skipped for another project owner stays pending until an actual post »). Les textes affichés le disent. Choix revu le 22/12/2026 et conservé ; un détenteur hors ligne garde la main jusqu'à sept jours, et un résultat écarté de moins de 24 h part une fois quand la machine prend la main (`PeerSync.onLead`, `OperationResults.restore(projectId)`) : voir SPEC.md, bloc « Projet commun à plusieurs machines ». Ses libellés (`web/src/ProjectView.tsx`, `web/src/ProjectSlackDialog.tsx`), son commentaire et ses trois notices de prise de main (`announceOwnership`, `server/peers.ts`) le disent à la place de « traiter ses commandes Slack ».
- Conflit de nom (même nom, autre dépôt) : il ne bloquait que les commandes. Sans elles il n'a plus d'effet : `ownerOf` rend nul, `owns` vaut vrai sur les deux machines, et chacune envoie les résultats de son propre projet. Son annonce disparaît : notice et message `:no_entry:` de `announceConflicts`, bandeau de `SlackLead`, état `announced`, lu sans erreur dans un `peers.json` plus ancien. Le champ `conflict` de `ProjectSlackStatus` reste servi, pour l'interface d'une machine plus ancienne.
- Code sans appelant après ces retraits, supprimé avec ses tests : dans `server/peers.ts`, `knownRemotely`, `unreachableMachines`, `activePeerProjects`, `conflictResponder`, `conflictMachines` et `peersKnowing` ; dans `server/slack-format.ts`, `councilSlackText` et `councilAccessSlackText`, avec leur réexport de `server/slack.ts` ; `tests/slack-offline-peer.test.mjs` en entier. `server/state.ts` (`collectMachines`) part aussi : seuls `server/ask.ts` et `server/facts.ts` l'importaient. `tests/peer-dns-starvation.test.mjs` perd ce consommateur et garde les trois autres (relais HTTP, relais WebSocket, synchronisation des pairs) ; il doit encore échouer quand la limite de résolutions DNS est retirée. Les résultats de council envoyés par `OperationResults` ont leur propre texte (`server/slack-alerts.ts:418`).
- Council : les runs `origin: 'slack'` déjà enregistrés restent lisibles (`shared/types.ts:799`) et gardent leur traitement (`server/index.ts:240`) ; aucun nouveau n'est créé.
- Instructions des agents (`server/agents.ts`) : aucune ne parle des commandes (relevé le 20/12/2026), rien à changer.
- Documentation à mettre à jour : README, partout où il parle des commandes (« Notifications Slack » : commandes du DM, `council:`, `? question`, réponses factuelles ; phrase sur la réponse d'une commande dans « Réglages par projet » ; nouvelles sessions et agent choisis depuis Slack ; council lancé depuis Slack ; « Slack partagé entre machines », réécrit autour de l'envoi des résultats d'opérations), aide Slack de la barre latérale, passages de SPEC.md listés dans PLAN.md. Le scope `im:history` du bot reste demandé dans le README, rattaché aux réponses dans les fils de session : ces fils sont postés dans le message privé ouvert par `openDm` (`server/slack-api.ts:212`) et lus par `conversations.replies` (`server/slack-polling.ts:207`), et la page de ce scope sur docs.slack.dev le décrit comme l'accès aux messages des messages privés, avec `conversations.replies` parmi ses méthodes (page lue le 20/12/2026 par une lecture automatique, non relue ici).
- Tests à retirer ou adapter, relevés par `rg -l "SlackDmCommands|parseDmCommand|slack-commands|\banswerQuestion\b|generalResponder|parseCouncilCommand" tests` : `council-notifications`, `council-slack`, `session-defaults`, `gemini`, `facts`, `slack-watch`. `session-input` n'est pas concerné : il ne cite que `answerQuestions`, les réponses aux questions d'un agent, qui restent. S'y ajoutent, relevés par `rg -l "fromDm|pollDm|dmCursor|GeneralSlack" tests` : `notifications` (fil `fromDm`), `project-color-ui` (`getGeneralSlack`, `acquireGeneralSlack`), `slack-pagination` (`pollDm`, `dmCursor`), `slack-poll-budget` (fil `fromDm`), `slack-watch-state` (`dmCursor`). Chaque fichier garde ses cas étrangers aux commandes.

Tests attendus : un message tapé dans le DM ne déclenche aucun appel `conversations.history` ni aucune réponse ; une réponse dans le fil de notification d'une session est toujours tapée dans la session, et la fin de tour qui suit est toujours reportée dans ce fil ; un état `slack-state.json` avec `dmCursor` et des fils `fromDm` se charge.

## [SPEC-SL-3] Questions de Cerebro sur Slack

- Les questions de l'analyse ([SPEC-PL-3]) et les propositions de topic ([SPEC-TP-3]) partent par message direct du bot avec le lien vers leur écran dans Cerebro. On y répond dans Cerebro, sur le bureau ou la vue mobile ; une réponse dans leur fil Slack n'est pas lue.
- Ces messages suivent le réglage Slack du projet de la tâche ou du topic (`Project.slackSettings`) : rien n'est envoyé pour un projet en « Aucun envoi ». Une proposition de topic sans projet suit les réglages Slack de la machine.
- Les réglages Slack actuels ont trois cases : « Confirmations » (`waiting`), « Fins de tour » (`idle`) et « Messages des agents » (`agentMessages`) (`SlackSettings`, `shared/machine.ts:79` ; `ProjectSlackSettings`, `shared/types.ts:283`). Ces messages comptent comme des confirmations : ils partent quand « Confirmations » est coché (choix de cette spec : pas de quatrième case à régler).
- Les rappels de réunion par message direct : [SPEC-AG-4].

## [SPEC-SL-4] Schéma, redémarrage, machine plus ancienne, hors périmètre

- Schéma : aucun changement de table. Les runs de council `origin: 'slack'` restent valides.
- Redémarrage : rien de neuf n'est persisté ; les champs retirés de `slack-state.json` (`dmCursor`, `fromDm`) sont ignorés à la lecture et disparaissent à la prochaine écriture.
- Machine plus ancienne : pendant la mise à jour, les commandes Slack ne sont plus fiables. Une machine restée à l'ancienne version traite encore celles des projets dont elle a la main. Celles d'un projet dont une machine à jour a la main, et les commandes générales quand le répondant général désigné est une machine à jour, ne sont lues par personne (déduit de `ownerOf` et `generalOwner` de `server/peers.ts`, non exécuté). Après la mise à jour de toutes les machines, plus aucune ne les lit.
- L'interface d'une machine plus ancienne qui affiche une machine à jour reçoit un 404 de `GET /api/slack/general` et affiche « Route introuvable » dans son panneau Slack : `errorMessage` (`web/src/format.ts`) rend le message de l'erreur, qui est le texte du 404 du serveur (lu dans le code, non exécuté).
- Version : retirer ces deux routes change une route relayée par `/m/<id>/…`, ce que `server/version.ts` classe en version majeure ; deux machines de majeures différentes suspendent leur échange (`server/peers.ts`, « Échange suspendu »). Aucun lot ne modifie la version de `package.json` : elle se décide à la fusion ([SPEC-DEV-7]).
- Hors périmètre : commandes slash Slack, boutons interactifs dans les messages, réponse aux questions de l'analyse depuis Slack.
