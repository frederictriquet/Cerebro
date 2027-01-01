# Refonte de Cerebro · plan d'implémentation

Branche `refonte`, worktree `~/Code/Cerebro-refonte`, créé depuis `master` (56855f7) le 20/12/2026. Les sept specs comptent 735 lignes (`wc -l`, 20/12/2026, après relecture), au-delà du seuil de 500 : ce plan les découpe en lots et renvoie à leurs blocs.

| Fichier | Blocs | Sujet |
|---|---|---|
| `spec-outillage.md` | [SPEC-DEV-1] à [SPEC-DEV-9] | worktree, instance de test, répétition des migrations, fusion |
| `spec-socle.md` | [SPEC-WS-1], [SPEC-WS-2], [SPEC-SL-1] à [SPEC-SL-4] | dossier du projet par défaut, copie par tâche, fin des commandes Slack |
| `spec-interface.md` | [SPEC-UI-1] à [SPEC-UI-15] | cadre, espaces, réglages, palette, mobile |
| `spec-dependances.md` | [SPEC-DP-1] à [SPEC-DP-5] | dépendances, autre projet, gouttière, carte |
| `spec-pipeline.md` | [SPEC-PL-1] à [SPEC-PL-16] | analyse, sous-tâches, questions, file, plafonds, exécution, écran Pipeline |
| `spec-agenda.md` | [SPEC-AG-1] à [SPEC-AG-9] | réunions, éléments planifiés, rappels, rattrapage, écran Agenda |
| `spec-topics.md` | [SPEC-TP-1] à [SPEC-TP-12] | collecte, classement, synthèse, sessions abonnées |
| `maquettes.html` | | maquettes et Synthèse du 20/12/2026 (version c033 de l'artefact) ; suivi par Git depuis le 23/12/2026, noms réels acceptés dans ce seul fichier ([SPEC-DEV-8]) |

## Règles communes

- Avant chaque lot, relire ses blocs ; chaque changement de code cite le bloc qu'il implémente (`[SPEC-PL-6]`).
- Un lot laisse l'application utilisable et les vérifications vertes : une fusion reste possible après n'importe quel lot ([SPEC-DEV-7]).
- Un lot qui change le schéma livre ses tests de migration ([SPEC-DEV-4]) et passe la répétition sur une copie de la base réelle ([SPEC-DEV-3]).
- Chaque lot réécrit les passages de SPEC.md qu'il change et retire leur ligne « Refonte : … » ([SPEC-DEV-8]).
- L'instance de test (`~/.cerebro-refonte`, 4318 et 5174) reste lancée pour l'utilisateur ; les captures et les contrôles d'un lot passent par une instance jetable sur d'autres ports ([SPEC-DEV-5]).
- Aucune étape n'attend l'utilisateur (demande du 20/12/2026) : une question de conception est tranchée par la session de pilotage, écrite dans la spec concernée et listée dans « Choix tranchés » ; un lot s'enchaîne sur le suivant sans accord préalable, les retouches arrivant ensuite. Restent ses gestes, après le lot 7 : push, fusion et version ([SPEC-DEV-7]), sort de `maquettes.html`, essais qui demandent un clavier, un vrai fil Slack ou une seconde machine.
- Un défaut hérité de `master` rencontré en chemin se corrige dans la branche quand un lot à venir en dépend, dans un commit `fix:` à part, reprenable seul sur `master`, avec le défaut reproduit avant et constaté disparu après. Premier cas (21/12/2026) : un lancement en copie isolée pouvait être refusé au hasard (« Le projet a changé pendant son isolation ») parce que `projectState` lisait l'index avant un `git diff` qui le réécrit parfois (`server/provenance.ts`) ; la file du lot 5 lance ces sessions sans personne devant l'écran.
- Une route `/api` appelée par l'interface est relayée vers une machine distante seulement si elle figure dans `RELAYED_API_ROUTES` (`server/remotes.ts`). Chaque lot qui en ajoute une l'y inscrit, ou la déclare locale dans le test qui compare les routes appelées par `web/src` à cette liste ; sans cela, l'écran d'une machine distante répond « Route non relayée ».
- Un seul lot à la fois : un seul worktree, et deux sessions dans le même dossier se gêneraient (tests, fichiers, commits).
- Ordre : 0 à 7. Le lot 7 ne dépend que du lot 2, et du lot 6 pour sa source « notes de réunion » : il peut passer avant le lot 3 si l'utilisateur le préfère.

## Lot 0 · outillage

- Blocs : [SPEC-DEV-1] à [SPEC-DEV-9].
- Travail : `npm ci` dans le worktree ; formatage de `scripts/claude-account.mjs`, `tests/session-files.test.mjs` et `web/src/SessionFiles.tsx`, déjà en échec de `npm run format:check` sur `master` le 20/12/2026 ; `CEREBRO_VITE_PORT` (`server/ports.ts`, `web/vite.config.ts`, `server/origin.ts`) ; `CEREBRO_SKIP_AGENT_HOOKS` (`server/index.ts`) ; `scripts/refonte-dev.mjs` et `npm run dev:refonte` ; `scripts/refonte-test-base.mjs` ; `scripts/refonte-rehearse.mjs` ; gabarits de schéma `tests/fixtures/`. Action de l'utilisateur : projet « Cerebro refonte » dans l'instance principale ([SPEC-DEV-2]).
- SPEC.md : « Fonctions complémentaires › Serveur », point `npm run dev` (port de Vite réglable, instance de test).
- Vérifications : les deux instances tournent ensemble (4317 et 5173, 4318 et 5174) ; `dev:refonte` refuse `~/.cerebro`, le port 4317 et un `remotes.json` ; après un démarrage de l'instance de test, `~/.grok/hooks/cerebro.json` et `~/.gemini/config/plugins/cerebro/hooks.json` nomment toujours le relais de `~/Code/Cerebro` ([SPEC-DEV-5]) ; la répétition passe sur une copie de la base réelle avec le code de `master` (référence : aucune différence attendue hors ordre des colonnes et texte SQL).

## Lot 1 · socle

- Blocs : [SPEC-WS-1], [SPEC-SL-1] à [SPEC-SL-4].
- Travail : défaut `shared` à la création (`server/db.ts` et `POST /api/projects`) ; retrait de `server/slack-commands.ts`, `server/ask.ts`, `server/facts.ts`, `pollDm`, `fromDm`, `DRAFT_PENDING_REPLY`, du répondant général, de `GeneralSlackLead` et de `GeneralSlackStatus` ; `relayTurnEnd` reste ([SPEC-SL-2]) ; tests et README.
- SPEC.md : « UI web › Vue projet » (nouvelles sessions Slack), « Opérations déterministes » (commandes Slack, `? etat`), « Choix du dossier de travail », « Council » (fichiers, commande `council:`), « Surveillance Slack › Remise » et « Réglages Slack par projet » (fils de commande).
- Schéma : aucun changement.
- Vérifications sur l'instance de test : nouveau projet en « Dossier du projet » ; une réponse dans le fil de notification d'une session est tapée dans la session, et la fin de tour suivante revient dans ce fil (avec un bot Slack de test seulement, sinon par les tests automatisés).

## Lot 2 · cadre de l'interface

- Blocs : [SPEC-UI-1] à [SPEC-UI-15], sauf les écrans des lots suivants, qui gardent le contenu actuel dans le nouveau cadre ([SPEC-UI-6], [SPEC-UI-7]).
- Travail : barre du haut, rail, barre d'état, portée, routes, accueil, Sessions et vue session, Git, Réglages, fenêtre « Nouvelle session », palette ⌘K et raccourcis, Council et Stats dans le schéma liste et inspecteur ; remplacement des 14 listes déroulantes du bureau ([SPEC-UI-15]) ; disparition de la barre latérale ; puce « prochaine réunion » avec le comportement actuel du widget ; les éléments dont la donnée arrive avec un lot suivant restent masqués ([SPEC-UI-1]).
- SPEC.md : « UI web », « Interface » (hors vue mobile), « Surveillance Slack › Interface », « Calendrier Outlook › Widget », et les passages d'interface de « Inventaire indépendant des worktrees », « Commit / push en un clic », « Council › Résultats, Slack et interface », « Réglages Slack par projet » et [SPEC-PW-6].
- Schéma : aucun changement. Deux champs calculés facultatifs s'ajoutent aux réponses existantes : `Session.subtasks` ([SPEC-UI-5]) et `GitInfo.lastCommit` ([SPEC-UI-8]). Le fichier `pipeline-watches.json` garde 48 h les surveillances de pipelines terminées, servies par les champs facultatifs `finished` et `startedAt` de `GET /api/pipelines/watches` ([SPEC-UI-8], étape C) ; SPEC.md [SPEC-PW-3], [SPEC-PW-5] et [SPEC-PW-6] sont mis à jour avec. Une route s'ajoute : `POST /api/worktrees/:id/vscode`, pour le bouton VS Code d'une copie ([SPEC-UI-8]).
- Vérifications : rendu à 1440 × 900 et 1920 × 1080 comparé aux maquettes ; anciennes routes (`#/p/`, `#/s/`, `#/s/<id>/findings`, `#/c/`, `#/m/`) servies ; aucun `select` dans le DOM du bureau ; chaque fonction du tableau [SPEC-UI-2] atteinte à sa nouvelle place.

## Lot 3 · dépendances et carte

- Blocs : [SPEC-DP-1] à [SPEC-DP-5].
- Travail : validation des dépendances vers un autre projet (`server/task-routes.ts`, `server/backlog-routes.ts`), résolution des dépendances dans les tâches de la machine côté interface, affichage « ↗ projet », vue Liste et gouttière, vue Carte et calcul des niveaux. La note d'historique d'une dépendance supprimée arrive au lot 4, avec `task_events` ([SPEC-DP-1]).
- SPEC.md : nouvelle section « Dépendances et carte » ; commentaire de `Task.dependsOn`.
- Schéma : aucun changement ; tests de validation et du calcul des niveaux (trois graphes dont un cycle).
- Vérifications : sur la base de test, carte des quatre epics des maquettes ; dépendance vers un autre projet acceptée, cycle entre deux projets refusé.

## Lot 4 · analyse, sous-tâches, questions

- Blocs : [SPEC-PL-1] à [SPEC-PL-4] ; inspecteur de décision de [SPEC-PL-10] ; routes d'analyse et de questions de [SPEC-PL-12] ; tables `task_analyses`, `task_subtasks`, `task_questions`, `subtask_prerequisites`, `task_events` et colonnes `tasks.automation`, `tasks.validated_at`, `tasks.run_settings`, `projects.automation_settings` de [SPEC-PL-13] ; carte Automatisation de [SPEC-PL-11] ; messages Slack de [SPEC-SL-3].
- SPEC.md : nouvelle section « Analyse des tâches » ; « Modèle de données ».
- Tests de migration : projets existants en `launch: validated`, tâches existantes sans analyse, idempotence ; répétition sur une copie de la base réelle.
- Vérifications : une tâche créée est analysée (sous-tâches, questions, fichiers prévus) ; répondre ajoute la décision au texte et relance l'analyse ; « Corriger le verdict » garde l'analyse d'origine ; aucune tâche ne part encore seule.

## Lot 5 · file, places, lancement automatique, écran Pipeline

- Blocs : [SPEC-PL-5] à [SPEC-PL-16] ; [SPEC-WS-2] ; tables `task_runs` et colonnes `tasks.queue_rank`, `tasks.subtasks_edited_at`, `sessions.subtask_id`, `projects.planning_settings` ; cartes Planification et Planificateur ; `cerebro-backlog --step-done` et `--step-fail` ; plafonds bas dans la base de test ([SPEC-DEV-5]).
- SPEC.md : nouvelle section « Planificateur et pipeline » ; « Opérations déterministes » (partage avec `EpicRunner`) ; « Choix du dossier de travail » (copie par tâche) ; « Inventaire indépendant des worktrees » (copies de tâches).
- Tests de migration ; répétition sur une copie de la base réelle ; tests du planificateur (ordre de la file, plafonds machine et projet, sessions ouvertes à la main comptées, quota, suspension, analyse en cours qui retient la tâche, redémarrage pendant un lancement, suppression d'office des sessions de sous-tâche fermées). L'heure posée d'une tâche ou d'un epic attend les éléments planifiés du lot 6.
- Vérifications sur l'instance de test, plafond à 1 : une tâche validée part seule ; ses sous-tâches s'enchaînent dans sa copie et leurs sessions se ferment sans apparaître dans « En sommeil » ; `cerebro-backlog --done` refusé dans une session de sous-tâche ; commit puis réintégration ; tâche à relire laissée « À valider » ; échec avec Relancer, Ouvrir, Annuler ; question en cours de travail ; « Suspendre ».

## Lot 6 · agenda

- Blocs : [SPEC-AG-1] à [SPEC-AG-9] ; dépend du planificateur du lot 5.
- Travail : fenêtre ICS, `windowEnd` et lieu, rappels par message direct, éléments planifiés, heure posée d'une tâche et d'un epic (départ à l'heure, tête de file sans place libre, [SPEC-PL-6], [SPEC-PL-8]), récurrence, session imposée, garde-fous, rattrapage, écran Agenda, panneau « Aujourd'hui ». L'aperçu « Message de lancement » de l'inspecteur de la carte ([SPEC-DP-4]) est fait au lot 5 (`GET /api/tasks/:id/launch-message`).
- SPEC.md : « Calendrier Outlook » réécrit.
- Tests de migration (`scheduled_items`, `scheduled_runs`, `calendar_reminders`, colonnes de `todos`) ; tests de récurrence (jours ouvrés, cron, changement d'heure) et de rattrapage avec une horloge simulée ; répétition.
- Vérifications : grille de la semaine avec le flux ICS de la machine ; un modèle récurrent part à l'heure dans une nouvelle session ; session imposée occupée, en sommeil, supprimée ; occurrence déplacée ; rappel envoyé une seule fois.

## Lot 7 · topics

- Blocs : [SPEC-TP-1] à [SPEC-TP-11] ; [SPEC-TP-12] écrit à la clôture : choix, constaté, non fait.
- Travail : collecte (Slack, pipelines, prompts, fins de tour, notes de réunion, fichiers suivis, tâches liées), rattachement par règle, lots de classement, propositions, synthèse, sessions abonnées et relais `bin/cerebro-hook.mjs`, `cerebro-topic`, écran Topics, réglages.
- SPEC.md : nouvelle section « Topics (lot 7) » ; « Surveillance Slack » (surveillances de topic) ; « Relais de hook » (réponse de `UserPromptSubmit`) ; rail, accueil, inspecteur de session, palette et réglages (fait à la clôture).
- Tests de migration ; tests de classement avec un agent simulé ; répétition.
- Vérifications : un message d'un fil surveillé arrive dans la session et dans le topic ; un lot classe les éléments en attente ; une proposition attend la décision ; une session abonnée reçoit les nouveautés au tour suivant ; essai de la réponse du hook `UserPromptSubmit` sur une session Claude réelle (forme JSON, sinon texte brut, [SPEC-TP-5]).

## Passages de SPEC.md contredits

Lignes de SPEC.md de `master` au 20/12/2026. Dans SPEC.md du worktree, chacun de ces passages est suivi d'une ligne « Refonte : … » qui renvoie à son bloc (les numéros y sont décalés de ces ajouts). Au lot 5, les passages « Inventaire indépendant des worktrees » (395) et « Choix du dossier de travail » (420-428) sont réécrits pour la copie par tâche, et la section « Planificateur et pipeline » est ajoutée.

| Lignes | Section | Bloc | Lot |
|---|---|---|---|
| 92-93 | API REST : Trust réglé dans la barre latérale | [SPEC-UI-2] | 2 |
| 207-228 | UI web (routes, barre latérale, vue projet) | [SPEC-UI-1], [SPEC-UI-10], [SPEC-UI-15] ; [SPEC-SL-1] pour les sessions Slack | 2, 1 |
| 286-313 | Interface | [SPEC-UI-2] à [SPEC-UI-5] | 2 |
| 380-381 | Opérations déterministes : commandes Slack | [SPEC-SL-1] | 1 |
| 383 | Opérations déterministes : `? etat` | [SPEC-SL-2] | 1 |
| 395 | Inventaire indépendant des worktrees : inventaire visible dans le projet et sur l'accueil | [SPEC-UI-8], [SPEC-WS-2] | 2, 5 |
| 418 | Commit / push en un clic : parcours d'une copie | [SPEC-UI-8] | 2 |
| 420-428 | Choix du dossier de travail | [SPEC-WS-1], [SPEC-WS-2] | 1, 5 |
| 432 | Council : fichiers (`server/slack-commands.ts`) | [SPEC-SL-2] | 1 |
| 534 | Council : commande Slack `council:` | [SPEC-SL-1] | 1 |
| 535 | Council : lancement depuis l'en-tête projet et l'accueil | [SPEC-UI-12], [SPEC-UI-5] | 2 |
| 614 | Surveillance Slack › Remise : `DRAFT_PENDING_REPLY` | [SPEC-SL-2] | 1 |
| 617-621 | Surveillance Slack › Interface : panneau de la barre latérale | [SPEC-UI-2], [SPEC-TP-2] | 2, 7 |
| 628 | Réglages Slack par projet : fils de commande | [SPEC-SL-1], [SPEC-SL-2] | 1 |
| 629 | Réglages Slack par projet : bouton « Slack » de l'en-tête projet | [SPEC-UI-2], [SPEC-UI-9] | 2 |
| 699 | Surveillance des pipelines, [SPEC-PW-6] : pastille et tiroir de la vue session | [SPEC-UI-5], [SPEC-UI-8] | 2 |
| 702-738 | Calendrier Outlook : fenêtre, widget, règle « nouveau » | [SPEC-UI-2], [SPEC-AG-1], [SPEC-AG-4] | 2, 6 |
| 757 | Comptes Claude › Session : questions Slack (`server/ask.ts`) | [SPEC-SL-2] | 1 |

## Choix tranchés en écrivant les specs

Chacun est marqué « choix de cette spec » dans son bloc et reste réversible d'un mot. Les deux premiers ont le plus d'effet.

- Projets existants en « après ma validation », nouveaux projets en « automatique » ; la maquette Réglages montrait Cerebro en « automatique » ([SPEC-PL-11]).
- Tâche sans relecture demandée réintégrée sans regard humain, et poussée si le push automatique du projet est actif ([SPEC-PL-7], [SPEC-WS-2]).
- Projets existants gardent leur mode de dossier ([SPEC-WS-1]).
- Réponses dans le fil de notification d'une session gardées ([SPEC-SL-1]).
- Analyse avec lecture du dépôt, une à la fois, sans relance automatique, tâches existantes non analysées d'office ([SPEC-PL-2]).
- Décision ajoutée au texte de la tâche, un seul niveau d'analyse ([SPEC-PL-3]).
- Validation gardée après une réanalyse ([SPEC-PL-4]).
- Projet en pause : ni analyse ni lancement ([SPEC-PL-6]).
- Sous-tâche suivante sur la place de la précédente ([SPEC-PL-6]).
- Mode de permission des sessions de la file : celui des sessions par défaut du projet ([SPEC-PL-7]).
- Échec jamais relancé seul ([SPEC-PL-7]) ; analyse interrompue rejouée ([SPEC-PL-14]).
- Lieu des réunions lu ; session imposée jamais arrêtée par la durée maximale ([SPEC-AG-1], [SPEC-AG-2]).
- Surveillances de topic dans le lecteur Slack existant ; abonnement d'office des sessions d'une tâche liée ; résumés envoyés en message direct ([SPEC-TP-2], [SPEC-TP-5], [SPEC-TP-7]).
- Onglets mobiles calqués sur le rail hors périmètre ([SPEC-UI-13]).
- Instance de test sans projet réel, base reconstruite ([SPEC-DEV-5]).

Ajoutés à la relecture des specs (20/12/2026), marqués de même dans leur bloc :

- Dépendance vers une tâche d'une autre machine hors périmètre, alors que les maquettes montrent 77c9 qui attend 7a41, tâche d'un autre projet en cours sur le PC ([SPEC-DP-5], [SPEC-PL-10]).
- « Lancer » confie la tâche à la file ; l'ancien « Traiter » devient « Traiter dans une session… » et sort la tâche de l'automatisation ([SPEC-PL-4], [SPEC-UI-10]).
- Aucune sous-tâche d'une tâche ne part tant qu'une de ses analyses est en file ou en cours ([SPEC-PL-2]).
- Sessions de sous-tâche fermées : hors des listes de sessions, supprimées 30 jours après la fin de leur tâche ; relecture facultative classée d'office après 48 h ([SPEC-PL-7]).
- « Confier à une session » vaut validation des tâches de l'epic ([SPEC-PL-8]).
- Découpage modifié à la main gardé par les analyses suivantes ([SPEC-PL-10]).
- Messages de Cerebro sur Slack réglés par la case « Confirmations » des réglages Slack ([SPEC-SL-3]).
- Fenêtre de lecture de l'agenda étendue au mois en cours, au-delà de la semaine en cours et de la suivante décidées ([SPEC-AG-1]).
- Rappel par message direct Slack décoché par défaut quand d'autres machines sont déclarées ([SPEC-AG-4]).
- Prompts composés par Cerebro non collectés ; un élément ne se compare qu'aux topics de son projet et aux topics sans projet ([SPEC-TP-2], [SPEC-TP-3]).
- Badge Topics du rail : topics suivis enrichis, comme dans les maquettes ; une proposition se notifie par Slack et la vue mobile, sans le navigateur ([SPEC-TP-3], [SPEC-UI-1], [SPEC-UI-13]).
- Listes déroulantes du bureau remplacées par un groupe de boutons ou une recherche ([SPEC-UI-15]).
- Élément du cadre ou de l'accueil masqué jusqu'au lot qui crée sa donnée, sans emplacement vide ni nombre d'exemple ([SPEC-UI-1]).
- Barre d'état trop étroite : comptes entiers seulement et « +N » pour les jauges des autres ; sous 800 px, ni puce « prochaine réunion » ni version, le rappel avant une réunion continue ([SPEC-UI-1]).
- Décompte unique élargi : une session qui attend une autorisation ou une réponse compte jusqu'à sa réponse, alerte lue ou non ; l'étape d'epic à valider compte par son état à partir du lot 5 ([SPEC-UI-3]).
- Panneau « À traiter » : contenu des filtres Questions et Relectures, et « Importer dans le backlog » qui importe d'un clic tous les findings non importés de la session ([SPEC-UI-3]).
- Espace Git : colonne Diff d'une copie en nombre de fichiers et de commits, sans les lignes ajoutées et retirées du tableau (l'inventaire ne lit pas Git fichier par fichier ; l'inspecteur les compte), « Vérifications » limitées aux contrôles d'intégration existants, sans les lignes tests, types et lint des maquettes ([SPEC-UI-8]).
- Espace Topics, alignement du 22/12/2026 : la liste montre le nom de chaque source avec son nombre (« Slack 14 ») au lieu d'une icône colorée ; une décision dit « 1 contribution » à droite au lieu du nom de sa source (la source demanderait de lire toute la chronologie) ([SPEC-TP-7]).
- Espace Topics, alignement du 23/12/2026 : les fils Slack surveillés et les pipelines surveillés, qui n'ont pas de place dans la maquette, sont repliés au pied de la colonne de gauche ; « Suivre » garde son texte à côté des trois gestes en icônes ([SPEC-TP-7]).
- Défilement par panneau : l'Agenda sous 1 101 px, Topics et Git sous 1 361 px empilent leurs colonnes et gardent le défilement de la page ; les maquettes ne montrent que le bureau large ([SPEC-UI-7], [SPEC-UI-8]).
- Agenda, alignement du 22/12/2026 : « Agendas » ne montre que l'état du flux Outlook, sans les cases à cocher de la maquette ni les lignes Tâches récurrentes et ponctuelles (les filtres de la barre en tiennent lieu, avec leur nombre) ; choisir une exécution montre sa fiche, l'éditeur s'ouvre par « Modifier l'élément » au lieu d'être déjà ouvert ([SPEC-AG-6]).
- Vue session en fenêtre étroite : la liste (sous 1200 px) et l'inspecteur (sous 800 px) s'ouvrent en tiroir par un bouton de l'en-tête ; aucun libellé d'onglet coupé ([SPEC-UI-5]).
- Espace Git et Réglages : chaque ligne de dépôt se déplie sur les fichiers modifiés, les commits à pousser et à tirer et les lignes « Avant de commiter » de l'ancien en-tête ([SPEC-UI-8]) ; le découpage des commits devient un réglage du projet au lieu d'un choix à chaque lancement ; règles d'enregistrement des Réglages ([SPEC-UI-9]).
- Pipelines surveillés : le serveur garde 48 h les surveillances terminées (état final, durée, jobs en échec, remise à la session) pour le bloc « Terminées · dernières 48 h », la colonne CI et l'indicateur « pipelines en échec » ; un échec ne compte plus dès qu'une surveillance plus récente de la même cible existe ; la ligne « planifiée » des maquettes n'est pas reprise ([SPEC-UI-8]).
- Palette ⌘K : ⌘1 à ⌘9 lus sur la position de la touche (⌘& sur un clavier AZERTY) ; tâches du backlog global cherchées ; filtre Topics au lot 7, « G puis C » au lot 3, « Planifier une tâche récurrente… » au lot 6 ([SPEC-UI-11]).
- Écarts de mise en page du lot 2 avec les maquettes, acceptés : textes d'aide non repris dans la fenêtre « Nouvelle session » (ils passent en infobulle, règle du 23/12/2026 ; l'écart des cases à cocher est levé, voir plus bas) ; dans Tâches, onglets « Avec agent » et « Commande » avant le champ, « ⌘+Entrée pour ajouter », saisie réduite en « Tous » ; Council et Stats, sans maquette, suivent le schéma des autres espaces ([SPEC-UI-5], [SPEC-UI-6], [SPEC-UI-9], [SPEC-UI-10], [SPEC-UI-12]).
- Espace Tâches en « Tous » : backlog global en tête, puis les tâches de tous les projets de la machine ([SPEC-UI-6]) ; en vue Pipeline, le tableau seul, comme les maquettes ([SPEC-PL-10]). Écart avec les maquettes, voulu par l'utilisateur le 23/12 : la Liste et la Carte reprennent la structure du Pipeline (bascule et barres à la racine, puis les panneaux, aucun panneau dans un panneau) au lieu d'un panneau unique ([SPEC-UI-6]).
- Défaut hérité de `master` corrigé dans la branche : lancement en copie isolée refusé au hasard, commit 857dcdb, reprenable seul sur `master`.

Ajoutés au lot 4 (21/12/2026), détaillés dans [SPEC-PL-17] :

- Analyse déclenchée par un écouteur de `createTask` et `updateTask` enregistré par `buildServer` : un script qui écrit par la base n'enfile rien ([SPEC-PL-2]).
- Plafond de quota de l'analyse : 90 % du compte Claude retenu, en constante jusqu'au lot 5 ([SPEC-PL-2], [SPEC-PL-5]). Remplacé le 24/12/2026 (demande de l'utilisateur) : l'analyse et les lots des topics lisent `quotaPercent` de `scheduler.json`, comme le planificateur ; `QUOTA_CAP_PERCENT` et `BATCH_QUOTA_CAP_PERCENT` sont retirés.
- Pas de colonne Analyse avant le lot 5 : l'échec s'écrit dans Triage et l'inspecteur ; `Task.triage` calculé, `GET /api/tasks/:id/decision` et `GET /api/task-questions` ([SPEC-PL-12]).
- « Lancer » valide seulement jusqu'au lot 5, boutons « Valider » et « Valider, relecture à la fin » ([SPEC-PL-4]).
- « Traiter dans une session… » et « Rattacher » sortent la tâche de l'automatisation ; le bouton de la ligne et celui de l'inspecteur portent ce libellé ([SPEC-PL-4]).
- Projet en pause : l'analyse reste en file et reprend avec le projet ([SPEC-PL-6]).
- Non analysées en plus : tâche source d'une délégation, tâche de relecture d'epic ([SPEC-PL-2]).
- Question sans sous-tâche visée : bloque toute la tâche ; décision trop longue refusée ; cycle dans la sortie rejeté ([SPEC-PL-3]).
- Message direct d'une question de l'analyse : un par analyse, `notified_at` après envoi réussi, échec écrit dans l'historique de la tâche ; lien `#/p/<projet>/tasks/<tâche>` ([SPEC-SL-3], [SPEC-PL-13]).
- Aucune notification du navigateur pour une proposition de topic ([SPEC-TP-3]) ; une question de l'analyse en a une depuis le 30/12/2026 ([SPEC-PL-3]).
- Redémarrage : une analyse `queued` repart ; projet en pause, analyse gardée ([SPEC-PL-14]).
- Découpage : alias `sonnet`, effort `high` par défaut ; résolution de l'alias déduite, non vérifiée ([SPEC-PL-2]).
- Liste à l'étroit : la colonne Exécution, puis le bouton de la ligne, quittent le tableau pour garder 28 caractères au titre ([SPEC-DP-3]).

Ajoutés au lot 5 (21/12/2026), détaillés dans [SPEC-PL-18] :

- Plafond de machine dans `scheduler.json`, 0 valide, fichier illisible = planificateur suspendu avec le message du serveur ; réglages de projet dans `projects.planning_settings` ([SPEC-PL-5], [SPEC-PL-11]).
- Copie de la tâche par l'option `isolateForTask`, rattachée à sa première session ; une copie dont la tâche a une exécution ouverte n'est jamais retirée automatiquement ([SPEC-WS-2]).
- « Lancer » valide puis démarre, hors plafonds, quota, fenêtre et pause ; « Lancer quand même » ignore les dépendances ouvertes, rien d'autre ([SPEC-PL-4]). Le serveur lit `force`.
- `--step-done` et `--step-fail` par `POST /api/backlog/:sessionId/step` ; `--done` refusé (409) dans une session de sous-tâche ([SPEC-PL-7]).
- Commit puis réintégration en fin de tâche, sans push ; un blocage laisse l'exécution « À valider » avec la raison, sans rien forcer ; une tâche sans changement se termine sans merge ([SPEC-PL-7]).
- Sessions de sous-tâche fermées : hors des listes, supprimées avec leur tâche ou 30 jours après la fin de l'exécution ([SPEC-PL-7]).
- Ordre de la file : enchaînement de la même tâche, rang manuel, sous-tâches débloquées, ancienneté, rang dans la tâche ; `POST /api/tasks/:id/queue { before }`, `null` en fin de file ([SPEC-PL-6]).
- Découpage modifié à la main gardé (`subtasks_edited_at`) ; « Ré-analyser » le remplace seulement avec `replaceEdited: true` ([SPEC-PL-10]).
- Epic confié à une session : refus d'une session déjà prise, aucune copie ni commit, la session reste à son propriétaire ([SPEC-PL-8]).
- Question en cours de travail : une question `session` pour `--ask`, rien pour un dialogue d'autorisation ; la réponse est tapée sous le plafond de machine, sans regarder quota ni fenêtre ([SPEC-PL-9]).
- Écran Pipeline : la Liste reste la vue par défaut ; pas d'écran mobile ([SPEC-PL-10]). « Nouvelle tâche » ne ramène plus à la Liste depuis l'alignement sur les maquettes (22/12/2026) : elle place le curseur dans la colonne Analyse.
- Accueil : panneau « Pipeline » et indicateur « en file » ; trait de plafond de quota et « hors lancements » sur les jauges ; « Sur une autre machine » relu toutes les 30 s, 404 omis ([SPEC-PL-10], [SPEC-PL-5], [SPEC-PL-15]).
- Rechargement de la page entière à tout changement sous `web/` sur une instance qui définit `CEREBRO_VITE_PORT` ([SPEC-DEV-5]).
- Base de test : plafonds bas à la reconstruction et par `--add-caps` ; l'instance de l'utilisateur reste verrouillée à 0 jusqu'à la clôture du lot ([SPEC-DEV-5]).
- Un commit automatique appelle un second agent avec le réglage « Commit » du projet, pas le modèle de la tâche : constaté dans l'essai réel.


Ajoutés à l'alignement sur les maquettes (22/12/2026), écran par écran ; la maquette fait foi, seuls ces écarts restent :

- Explications en infobulle, partout hors téléphone (demande de l'utilisateur, 23/12/2026) : la maquette écrit l'aide sous les réglages, sous les titres de colonne du Pipeline et sous les sections de Git ; Cerebro l'ouvre depuis le libellé ou le titre (règle de [SPEC-UI-1]). Restent écrits, parce qu'ils disent un état, un avertissement ou une absence : « Ce projet suit les réglages globaux du council », les erreurs de lecture des comptes, « Slack n'est pas configuré… », « Surveillance désactivée… », « Cette machine ne lit aucun agenda Outlook… », « Aucune autre machine n'est reliée à celle-ci », « Aucun pipeline surveillé… », « Ce projet utilise directement son dossier. » (Git, dossier partagé), « Statut Slack de la machine indisponible… » et les valeurs (« 3 éléments en attente », « Prochaine place : … », « machine 4 · Fournil 2 · quota 90 % »). Une phrase qui explique et décrit un état à la fois est coupée : l'état reste, l'explication passe dans l'infobulle. Les `title` natifs existants (boutons, interrupteurs, puces) ne changent pas. La vue mobile garde ses textes visibles. Le défilement ferme la bulle ouverte à la souris (un libellé qui bouge n'a plus sa bulle dessous) ; celle d'un libellé qui a le focus reste ouverte et le suit, car le focus fait défiler la colonne jusqu'au libellé après l'ouverture de la bulle.
- Réglage machine « Session imposée » retiré de Machine › Planificateur (demande de l'utilisateur, 24/12/2026) : la clé `oneEntrustedRunAtATime` de `scheduler.json` n'était lue par aucun code du serveur. La garde réelle est la case « Une exécution à la fois par session imposée » de l'éditeur de l'Agenda ([SPEC-AG-3]), inchangée. Un `scheduler.json` qui porte encore la clé reste lisible ; elle disparaît à la prochaine écriture.
- Raison d'attente des analyses (demande de l'utilisateur, 24/12/2026) : une analyse en file que le quota retient dit pourquoi, sans survol ([SPEC-PL-2], [SPEC-PL-10]) : « En attente : quota de claude 2 à 91 % (plafond 90 %) » en entier dans l'en-tête de l'inspecteur et au-dessus de la colonne Analyse, en court (« quota 91 % ») sur la carte du Pipeline, dans la cellule de la Liste et sur la pastille de la Carte. Écarts : la colonne `task_analyses.waiting` est nouvelle ; l'analyseur diffuse désormais `{type:'task'}` à chaque changement d'analyse (il ne diffusait que `{type:'pipeline'}`, que la liste des tâches ne relit pas) ; le plafond affiché est le `quotaPercent` de `scheduler.json` (voir la puce précédente). Sans compte Claude connecté l'analyse n'attend pas, elle part et échoue comme avant (comportement inchangé).
- Colonnes du Pipeline (demande de l'utilisateur, 25/12/2026) : la maquette donne la même largeur aux six colonnes et mêle les relectures facultatives aux autres cartes de « À valider » ; une colonne sans carte ni historique est un bandeau de 36 px, et les relectures facultatives forment un groupe à part, hors du compte de la colonne ([SPEC-PL-10]).
- Libellé et contrôle sur la même ligne, partout (demande de l'utilisateur, 23/12/2026) : les cartes de Réglages de la maquette mettent le libellé d'un groupe de boutons au-dessus (agent, modèle, effort, mode : la maquette les marque comme des rangées à libellé au-dessus) ; le code les met à droite du libellé tant qu'ils tiennent ([SPEC-UI-1]).
- « Nouvelle session » et palette ⌘K, alignement du 23/12/2026 sur l'écran `#s-new` : les interrupteurs de Mode code et Claude in Chrome sont repris (barre de 36 px avec projet, machine et Échap, champ du prompt de 112 px) ; les annotations de la maquette (« existe · réorganisé », « nouveau · absent du code », la pastille « nouveau » de « Planifier… ») et son panneau « Points d'entrée » ne sont pas dessinés ([SPEC-UI-10], [SPEC-UI-11]).
- Palette, écarts gardés : la seconde ligne d'une session dit « N sur M étapes » (le store les porte) au lieu du diff « +980 −120 », qui demanderait un appel git par session ; celle d'une tâche garde le projet (« code · projet · epic · étapes »), la palette cherchant dans tous les projets ; les états sont ceux de la liste des sessions (« à traiter », « inactif », « en sommeil ») et non « à valider » ; la section Agenda ne cherche que les réunions, les lignes « Exécutions récurrentes de la semaine » et « Modèles récurrents » de la maquette étant des raccourcis vers l'Agenda filtré, que ses filtres donnent déjà ; « Nouvelle session avec ce texte… » reste la première action, parce qu'Entrée atteint d'abord celle qui n'écrit rien ; la fenêtre fait 680 px fixes (676 à 760 px dans la maquette, selon sa mise en page de documentation).
- « Nouvelle session », écarts gardés : le texte d'en-tête (« Agent, modèle, effort, mode et dossier sont enregistrés… ») et les phrases d'aide visibles de la maquette passent en infobulle avec la règle du 23/12/2026 (le titre de la fenêtre porte la première ; « Mode code » et « Claude in Chrome » portent la leur ; « Travail dans le dossier du projet, sur sa branche courante. » reste écrit : c'est l'état du projet) ; les noms de modèle viennent du catalogue de l'agent (« Opus », pas « Opus 5.5 ») ; un compte à 100 % reste sélectionnable ; l'aide du champ du prompt est son texte indicatif natif, qui disparaît à la saisie, et non une ligne fixe sous le texte ; les pastilles d'images jointes n'ont pas été comparées (aucune image dans l'instance de mesure).

- Accueil : « Rendez-vous » au lieu de « Outlook » dans la légende d'Aujourd'hui (le flux est un ICS quelconque), pas de source ni de lieu des réunions ; nom de la machine absent de l'en-tête de Sessions (arrive avec les onglets de machine) ; Todo perso garde sa ligne d'ajout, sans échéances (la todo n'en a pas) ; ce qui attend l'utilisateur est dans « À traiter » seulement, où il y répond : le panneau Pipeline n'a pas de liste « Attend ta réponse » et le bandeau pas de tuile de ce nom (demande de l'utilisateur, 01/01/2027 ; [SPEC-UI-3], [SPEC-UI-4], [SPEC-PL-10])
- Bandeau et barre d'état : puce de réunion avec une icône de calendrier au lieu d'une caméra (le flux ICS ne dit pas si la réunion est en ligne) ; version écrite « Cerebro 1.0.0+… » ; pas d'élément Advisor : le réglage `claude --advisor` est retiré de Cerebro à la demande de l'utilisateur (23/12/2026) ; une jauge par compte lue de `GET /api/usage` ([SPEC-UI-1])
- Pipeline : bascule des vues sans icônes ; champ « Précision » absent des questions de « À trancher » ; boutons « Monter » et « Descendre » gardés avec le glisser-déposer ; gestes d'une carte montrés quand elle est choisie, sauf dans « À valider » ; « Sur une autre machine » lu par `GET /api/pipeline` des machines de `remotes.json`, donc sans la dépendance entre machines des maquettes ([SPEC-PL-10], [SPEC-DP-5]).
- Tâches (Liste) : bascule des vues sans icônes ; « Ajouter » visible une fois un texte saisi (la maquette n'a que ⏎) ; le ▷ de la ligne sans le bouton « … » (les autres gestes sont dans l'inspecteur) ; « Terminées » sans limite de 48 h ni date de clôture dans la colonne Triage (la tâche ne garde pas cette date) ; pas de raison courte après la confiance (« composant isolé » : le triage d'une tâche ne la porte pas, elle est dans l'inspecteur) ; ligne d'epic gardée (repli, titre, `n/m terminées` avec barre, session, échéance, délégation, boutons au survol) sans « issu de … » ni compteurs ; pastille de lancement lue du Pipeline du projet (file du projet, places de la machine en info-bulle)
- Tâches (inspecteur) : « Corriger le verdict » s'ouvre à la demande sous la carte du verdict (la maquette l'a ouvert) ; « Ce que la réponse relance » nomme les sous-tâches que la question retient et ce qu'elles attendent d'autre, sans « attendu : autonome » (le serveur ne calcule pas ce que donnerait une réponse) ; « Compte » se lit sans se changer ; « Traiter dans un autre projet… », « Rattacher à une session… », « Je m'en charge » et « Supprimer » sont sous « … » (la maquette ne les dessine pas) ; une carte et un « Où répondre » par question ouverte (la maquette en montre une) ; le bouton ✕ ne ferme que l'inspecteur de la Liste (la Carte et la portée « Tous » le reçoivent avec l'écran Carte) ; « Topics liés » absent jusqu'au lot 7 ; la base d'alignement n'a aucune tâche jugée autonome ni prérequis : la carte du verdict n'y est montrée qu'avec « Pas encore analysée » et « Analyse échouée »
- Vue session : allégée le 25/12/2026 à la demande de l'utilisateur (en-tête sur une ligne, menu « … », panneau de droite fermé par défaut et sans onglet vide, « Contexte » déplacé dans le menu) ; les détails n'ont pas la ligne « Contexte 127 k / 1 M tokens » (le serveur ne lit pas l'état du contexte de l'agent) et « Fichiers touchés » n'a pas les « +N » de lignes ; pour la session du dossier du projet la liste est celle des fichiers modifiés du dossier, dite telle quelle, faute de pouvoir attribuer les changements ; « Topic suivi » montre la synthèse et la dernière contribution, pas l'aperçu de ce qui sera injecté ; « Arrêter » et « Reprendre » sont des boutons avec leur libellé, la ligne d'aide « Échap » reste sous le champ du message et le bouton de dictée n'existe pas (aucune dictée vocale dans Cerebro) ; l'onglet Findings n'apparaît que lorsque la session a une review à lire ; le terminal des sessions de la base d'alignement est vide, aucun agent n'y tourne ([SPEC-UI-5]).
- Carte : « Hors graphe » reste repliée au départ ([SPEC-DP-4] l'a écrit : un backlog réel compte surtout de ces tâches) ; l'en-tête d'un couloir garde la couleur du texte, la maquette en donne une à chaque epic et le modèle d'epic n'a pas de couleur ; « Couloirs : epics » et « Colonnes : niveaux » disent la disposition sans la commander ; la légende garde « en attente », « à valider », « satisfaite » et « délégation » que la maquette n'a pas, et passe sur deux lignes quand la largeur manque ; le panneau « Alertes du graphe » ne dit pas « depuis 12:58 » ni « il y a 2 min » (le serveur ne garde pas ces instants) ; les pastilles des « Décisions » disent « retient N sous-tâches », pas la tâche nommée (« bloque c2d8·4 ») ; la carte du « Tous » n'a pas de filtre « Epic » (un epic par projet) ; la base d'alignement a trois niveaux et une tâche d'un autre projet, pas les cinq epics de la maquette.
- Réglages : pas de pastilles « nouveau » (un repère permanent deviendrait faux) ; « Comptes LLM » ajoute la colonne 5 h demandée à la maquette, qui n'a que la semaine, et dit la connexion et les erreurs sous le compte ; la case « Màj auto » n'est que sur la ligne principale d'un agent (le CLI est commun à ses comptes) ; « N alerte(s) » du menu compte les comptes en erreur de lecture ou de connexion ; sous 1180 px les trois panneaux s'empilent dans une page qui défile, la maquette ne dessine qu'une largeur ([SPEC-UI-9]).

Ajoutés au lot 7 (22/12/2026), détaillés dans [SPEC-TP-12] :

- Surveillance de topic dans le lecteur Slack existant, un seul budget ; prompts composés par Cerebro non collectés ([SPEC-TP-2]).
- Retenue des lots et des synthèses par la clé `held` de `topics.json` ; fichier illisible = retenue ([SPEC-TP-8]). Demande du 23/12 : Réglages › Machine › Topics de la machine la lève et la repose par l'interrupteur « Lots retenus » (`PATCH /api/topic-settings` écrit `held`, sans confirmation ; un fichier illisible refuse l'écriture) ; `scripts/hold-launches.mjs` ne change pas et l'édition du fichier reste possible.
- Contribution non lue par colonne ; passage du minuteur : sans agent d'abord, puis un lot, puis cinq synthèses au plus ([SPEC-TP-4]).
- S'abonner ne tape rien ; bloc de nouveautés par le hook (8 000 caractères) pour Claude, par le prochain texte tapé (3 000 caractères) pour les autres ([SPEC-TP-5]).
- Forme JSON de la réponse du hook acceptée par Claude Code 2.1.355, pour un prompt en argument et pour un prompt tapé : pas de repli en texte brut ([SPEC-TP-5], essai du 22/12/2026).
- Proposition de topic annoncée par un message direct par projet et par lot, jamais par le navigateur ; une proposition créée seule n'est pas annoncée ([SPEC-TP-3]).
- « Résumer sur Slack » et « Poser sur Slack » écrivent à l'utilisateur seul ([SPEC-TP-7]).
- Tâche créée depuis un topic sans projet : backlog global, titre du topic dans le texte ([SPEC-TP-7]).
- Badge Topics du rail : « ! » quand la lecture échoue ; palette : topics archivés cherchés ([SPEC-TP-7]).
- Répétition de migration : invariant du lot 7 dans `LOT_INVARIANTS` ([SPEC-TP-10]).
- Reste après le lot : saisie d'une note de réunion, bloc de nouveautés du champ de message et des étapes d'epic pour Codex, Gemini et Grok, topics dans la base de test, classement et synthèse avec un agent réel (retenue levée par l'utilisateur).
