# Refonte · interface

Demande de l'utilisateur du 19/12/2026 : adapter l'interface aux quatre fonctions du backlog, avec un design moderne, épuré et dense, sans espace vide à l'écran. Maquettes de référence : `docs/refonte/maquettes.html` (11 écrans et la Synthèse, version du 20/12/2026). Les maquettes montrent des données d'exemple ; la spec fait foi en cas d'écart.

Lot 2 du plan (`docs/refonte/PLAN.md`) pour le cadre et les écrans réorganisés ; les écrans des nouvelles fonctions arrivent avec leur lot. Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-UI-1] Cadre

- Barre du haut : sélecteur de machine (inchangé), portée (onglet « Tous » puis onglets de projets, avec leurs couleurs, alertes, commits à tirer, déplacement par glisser-déposer, projets en pause et « + »), puce « prochaine réunion » ([SPEC-AG-4]), ⌘K, cloche « À traiter » ([SPEC-UI-3]), « Todo », « + Session ».
- Rail vertical d'espaces : Accueil, Sessions, Tâches, Agenda, Topics, Git, Council, Stats, Réglages (⚙). Badges, comme dans les maquettes et filtrés par la portée : Sessions (sessions à traiter), Tâches (éléments « à trancher » : questions de l'analyse, confirmations, actions), Topics (topics suivis enrichis, [SPEC-TP-1]), Git (copies à intégrer).
- Barre d'état : connexion, Slack, son, notifications, Advisor, Trust, extensions, « Planificateur : N exécutions restantes aujourd'hui », jauges de quota (trait au plafond de 90 % sur chaque jauge, « hors lancements » à côté d'un compte au plafond), version. Quand la ligne ne suffit pas, la barre garde des comptes entiers (le nom et toutes ses jauges) et « +N » compte les jauges des comptes laissés de côté ; le panneau des jauges les montre toutes (choix de cette spec). Quand même le premier compte ne tient pas entier, la barre garde son nom et celles de ses jauges qui tiennent entières : aucune jauge n'est coupée à mi-largeur.
- La portée filtre tous les espaces : « Tous » ou un projet. L'accueil et la page projet deviennent le même écran filtré.
- Chaque espace suit le même schéma : liste dense pleine hauteur à gauche, inspecteur à droite, création en une ligne.
- La barre latérale disparaît ; ses fonctions sont réparties selon [SPEC-UI-2].
- Moins de 800 px de large : le rail se replie derrière un bouton menu, comme le tiroir actuel ; la puce « prochaine réunion » et la version ne sont plus affichées, et le rappel avant une réunion continue (choix de cette spec). La vue mobile `/mobile` garde ses écrans ([SPEC-UI-13]).
- Avant le lot qui crée sa donnée, un élément du cadre ou de l'accueil n'est pas affiché, ni vide ni avec un nombre d'exemple (choix de cette spec) : badge Tâches « à trancher » et indicateur « à trancher » (lot 4) ; « Planificateur : N exécutions restantes aujourd'hui », trait de 90 % et « hors lancements » des jauges, indicateurs « en file » et « exécutions restantes », panneau Pipeline de l'accueil (lot 5) ; exécutions du panneau « Aujourd'hui », qui liste d'ici là les réunions du jour lues par `GET /api/calendar` (lot 6) ; badge Topics, indicateur « topics enrichis », panneau « Topics actifs » et onglet Topics de l'inspecteur de session (lot 7) ; cartes de Réglages Automatisation (lot 4), Planification et Planificateur (lot 5), Topics du projet et Topics de la machine (lot 7) ; raccourci « G puis C », qui attend la Carte du lot 3. Les panneaux présents occupent toute la hauteur ([SPEC-UI-4]).

## [SPEC-UI-2] Où va chaque fonction

| Aujourd'hui | Dans la refonte |
|---|---|
| Compteurs de l'accueil | Accueil : bandeau d'indicateurs |
| Sessions (accueil et projet), onglets de sessions | Sessions : liste groupée par epic |
| Protéger, reprendre, supprimer une session | Sessions : survol de la liste ; bouclier « Protéger » de l'en-tête de session |
| Formulaire « Nouvelle session » (Mode code, Claude in Chrome, Compte Claude) | Fenêtre « Nouvelle session » ([SPEC-UI-10]) |
| Actions sur la sélection du terminal | Session : barre de sélection |
| « Citer dans le message » | Session : arborescence des fichiers |
| Panneaux au-dessus du terminal | Inspecteur à droite du terminal |
| « Valider l'étape et poursuivre » | Accueil : À traiter ; Tâches : inspecteur |
| Échap : retour au projet | inchangé : accueil filtré sur le projet de la session |
| « Épingler la session dans son projet » | Session : épingle de l'en-tête, inchangée |
| Backlog global, « Dispatcher » | Tâches, portée « Tous » |
| Backlog du projet | Tâches : Pipeline, Liste, Carte, décision |
| Copies de travail, état Git de l'en-tête, Pull, Push | Git : dépôts, copies, pipelines |
| Résolution des fichiers à examiner et des conflits | Git : « Résoudre… » ; Réglages : carte du projet |
| Council (accueil et projet) | Council, filtré par la portée |
| Statistiques, analyse Claude/GPT | Stats |
| À traiter (barre latérale) | Cloche de la barre du haut, panneau de l'accueil |
| Todo-list, présente sur tous les écrans | Bouton « Todo » de la barre du haut ; Todo perso de l'accueil |
| Widget agenda, rappel 5 min avant avec bip | Puce « prochaine réunion », Agenda ; réglage : Agenda Outlook |
| Jauges, réinitialisations, « Reconnexion dans… », mises à jour auto | Barre d'état ; détail : Réglages › Comptes LLM |
| Slack, son, notifications, Advisor, Trust, extensions | Barre d'état ; réglages : Réglages › Machine |
| Remise des fils Slack : Injecter, DM, Notification | Réglages › Slack ; Slack du projet en mode personnalisé |
| Surveillances Slack du projet | Topics ; onglet Slack de l'inspecteur de session |
| Réglages du projet, LLM, Slack du projet | Réglages › Projet, cartes en colonnes |
| Projet épinglé (ouvert en basculant de machine) | Réglages › Général ; sélecteur de machine inchangé |
| Prise de main Slack d'un projet commun à plusieurs machines (`SlackLead`, en-tête projet) | Réglages › Projet › Slack du projet |
| Prise de main Slack générale (`GeneralSlackLead`) | supprimée ([SPEC-SL-2]) |
| Aperçu de l'écran d'une session en attente, touches rapides Entrée et Échap | Sessions et À traiter : survol et réponses directes ([SPEC-UI-3]) |
| « Supprimer les sessions » d'un epic | Sessions : en-tête du groupe d'epic |
| Projet : mettre en pause ou reprendre (menu de son onglet) | inchangé |
| Projet : nom et chemin (`ProjectSettings`) ; bouton VS Code de l'en-tête | Réglages › Projet › Général ; Git : action VS Code du dépôt |
| Écran « Token requis », bandeau « Dimensions imposées par un autre écran » | inchangés |

## [SPEC-UI-3] À traiter et cloche

- La cloche compte ce qui arrête une session déjà lancée : autorisation, question de session, étape d'epic à valider, tour terminé à relire, findings à importer. S'y ajoutent avec leur lot : tâche à valider quand sa relecture est demandée (nommée « étape » quand elle appartient à un epic, comme « Étape 2 · Récurrence » dans les maquettes), échec d'une exécution, tour terminé sans clôture de la sous-tâche ([SPEC-PL-7]), question posée en cours de travail ([SPEC-PL-9]), confirmation demandée avant une exécution planifiée ([SPEC-AG-3]). Les questions de l'analyse restent sur le badge Tâches et l'indicateur « à trancher » ; elles partent sur mobile et par Slack dès qu'elles sont posées. Sur les écrans sans panneau « À traiter » (Session, Agenda, Topics, Git, Réglages), le badge du rail Tâches suffit : la barre du haut, pleine à 1440 px, ne reçoit pas d'indicateur de plus.
- Panneau « À traiter » (accueil, et ouvert par la cloche) : les éléments bloquants d'abord, puis du plus ancien au plus récent ; filtres Tout, Questions, Relectures. Réponse directe : Accepter ⏎ et Refuser ⎋ pour une autorisation ; options numérotées pour une question ; « Valider l'étape et poursuivre », « Voir le diff » pour une étape ; « Voir les findings », « Importer dans le backlog » pour une review ; « Relire », « Répondre… », « Acquitter » pour un tour terminé ; « Relancer », « Annuler » pour un échec d'exécution ; « Lancer », « Sauter » pour une confirmation d'exécution planifiée ; « Ouvrir » partout.
- Décompte unique (`attentionCounts`) : favicon, titre de l'onglet (`(2) Cerebro`), cloche, badge Sessions du rail, onglets de portée, machines et groupes d'epic comptent les mêmes sessions. Une session compte quand elle attend une autorisation ou une réponse (`status` à `waiting`), que son alerte ait été lue ou non, quand l'alerte de sa fin de tour n'est pas lue, ou quand des findings restent à importer. Ouvrir une session en attente ne la retire donc plus du décompte : elle en sort quand elle reçoit sa réponse, et « Acquitter » n'est proposé que pour un tour terminé. La vue mobile applique déjà cette règle à son onglet « À traiter » (`isAwaiting`, `web/src/format.ts`). Une étape d'epic à valider compte tant que l'alerte de fin de tour de sa session n'est pas lue ; elle comptera par son état quand la tâche « À valider » existera ([SPEC-PL-7], lot 5). Choix de cette spec : la décision enregistrée dit que la cloche compte ce qui arrête une session déjà lancée, et le code du 20/12/2026 retirait du décompte une session ouverte puis laissée sans réponse.
- Dans le panneau : bloquants = autorisation, question, étape d'epic à valider ; filtre Questions = autorisations et questions ; filtre Relectures = tours terminés, findings, étapes d'epic. « Importer dans le backlog » importe d'un clic tous les findings non importés de la session, dans son epic quand elle en a un ; le choix finding par finding reste dans le panneau des findings (choix de cette spec).
- Notifications et bips : inchangés (SPEC.md, « UI web › Alertes »).

## [SPEC-UI-4] Accueil

- Bandeau d'indicateurs : en cours, à traiter (dont questions), inactives, en file (départ auto), à trancher, exécutions restantes aujourd'hui, topics enrichis, copies à intégrer (les copies dont l'action de ligne de l'espace Git est « Intégrer » : État « Prêt à intégrer », et intégration échouée ou interrompue, à reprendre ; une copie au travail non enregistré ou aux conflits prévus n'est pas prête et ne compte pas, pas plus qu'une copie dont l'intégration est en cours ou bloquée, par exemple par une session qui y travaille encore : son bouton « Intégrer » est alors grisé), pipelines en échec (surveillances terminées en échec depuis moins de 48 h, [SPEC-UI-8]). Chaque nombre correspond aux lignes qu'il compte et mène à l'espace concerné.
- Panneaux pleine hauteur : À traiter ([SPEC-UI-3]) ; Sessions de la portée (par activité ; Actives, En sommeil, Toutes) ; Aujourd'hui ([SPEC-AG-6]) ; Pipeline (comptes par colonne, À trancher, Prochains départs, sans toi, [SPEC-PL-10]) ; Topics actifs ([SPEC-TP-7]) ; Git et pipelines ; Todo perso.
- Un panneau trop court reçoit le contenu suivant (demain, historique, terminées) au lieu de laisser une bande vide.

## [SPEC-UI-5] Sessions et vue session

- Liste : À traiter, En cours, groupes d'epic (repliables, compteurs « en cours » et « à traiter » visibles repliés, règles actuelles de SPEC.md), Inactives, En sommeil (« Purger ») ; colonnes Session, Projet, Suivi (sous-tâches terminées n/m : celles de la tâche pour une session de sous-tâche, celles de la session sinon), Activité. La colonne Suivi lit un champ calculé de plus sur `Session`, `subtasks` (`done`, `total` hors sous-tâches annulées), produit par la requête qui calcule déjà `openSubtasks` (`server/db.ts`), sans table ni colonne ; le champ est facultatif dans le parseur partagé, et face à une machine plus ancienne la colonne montre le nombre de sous-tâches ouvertes. Gardés du code actuel : aperçu des dernières lignes de l'écran au survol d'une session en attente, « Supprimer les sessions » sur l'en-tête d'un groupe d'epic, lien vers les findings non importés.
- Dans la vue session, cette liste reste affichée à gauche, réduite à la portée (À traiter, Actives, Toutes) : elle remplace la rangée d'onglets de sessions.
- En-tête de session sur une ligne : titre renommable, Arrêter ou Reprendre, agent, modèle, effort, mode, compte, dossier et branche, démarrage, tâche rattachée ou « Rattacher une tâche… », bouclier « Protéger », épingle ; boutons Fichiers, Code review, Commit / push, Council (« Soumettre à un council ») et Redimensionner.
- Arborescence des fichiers à gauche (panneau « Fichiers » actuel, « Citer dans le message ») ; terminal au centre, avec la barre de sélection (Nouvelle session depuis la sélection, Ajouter au backlog, Copier) et le champ « Envoyer un message » ; inspecteur à droite à onglets : Suivi (sous-tâches), Backlog, Slack, CI, Topics, Findings. L'inspecteur ne recouvre ni ne repousse le terminal.
- Fenêtre étroite : sous 1200 px la liste de gauche quitte la grille, sous 800 px l'inspecteur aussi ; chacun s'ouvre alors par un bouton de l'en-tête, en tiroir par-dessus le terminal, fermé par Échap ou par un clic hors du tiroir (choix de cette spec : aucune fonction ne disparaît avec la largeur). Les onglets de l'inspecteur ne coupent aucun libellé : ils tiennent sur la ligne ou passent sur une seconde rangée (une rangée qui défile laisserait un libellé coupé au repos).
- Session d'une sous-tâche lancée par la file : en tête, la tâche et le rang (« Grille semaine de l'agenda, sous-tâche 3 sur 6 »), la copie isolée et sa branche ; dans l'inspecteur, le résumé reçu de la sous-tâche précédente et le lien vers la tâche.

## [SPEC-UI-6] Tâches

- Bascule Pipeline · Liste · Carte, filtres en groupes de boutons, portée de la barre du haut. Pipeline : [SPEC-PL-10] ; Liste : [SPEC-DP-3] ; Carte : [SPEC-DP-4] ; inspecteur de décision : [SPEC-PL-10].
- Portée « Tous » : le backlog global en tête (tâches à dispatcher), puis les tâches de tous les projets de la machine, une section repliable par projet en Liste et des couloirs préfixés du nom du projet en Carte ; l'état replié est mémorisé par machine (choix de cette spec : la portée de la barre du haut vaut pour les tâches comme pour les sessions).
- Avant les lots 3 à 5, l'espace Tâches présente le backlog actuel (`web/src/backlog/`) dans le schéma liste et inspecteur : saisie en une ligne, epics, échéances, Traiter, Déléguer, Rattacher, Dispatcher (portée « Tous »).

## [SPEC-UI-7] Agenda et Topics

- Agenda : [SPEC-AG-6]. Avant le lot 6, l'espace Agenda montre les réunions lues par `GET /api/calendar` sur la fenêtre actuelle.
- Topics : [SPEC-TP-7]. Avant le lot 7, l'espace Topics montre les surveillances Slack et de pipelines existantes (`SlackWatches`, surveillances de pipelines).

## [SPEC-UI-8] Git

- Dépôts : une ligne par projet de la portée (Projet, Branche, Écart, Modif., Dernier commit, Quand, Sessions, CI) ; actions Push, Pull, Commit…, Review, VS Code ; « Actualiser », « Tout tirer ». « Dernier commit » et « Quand » lisent un champ facultatif de plus de `GitInfo`, `lastCommit` (sujet et date du commit de `HEAD`, un `git log -1`), servi par `GET /api/projects/:id/git` ; sans lui (machine plus ancienne, dépôt sans commit) les deux cellules portent un tiret. CI se déduit dans l'interface des surveillances de pipelines des sessions du projet, avec un tiret quand rien n'est surveillé : elle montre la cible la plus grave du projet (échec, puis en cours, puis réussi ; la plus récente à égalité) et « +N » pour les autres échecs. « Tout tirer » ouvre un seul dialogue qui lance le pull de chaque dépôt ayant des commits à tirer et dont le pull n'est pas bloqué. Chaque ligne se déplie (flèche en tête de ligne) sur ce que l'en-tête du projet montrait et que le tableau ne dit pas : la liste des fichiers modifiés, les aperçus des commits à pousser et à tirer (`GET /api/projects/:id/git?commits=true` et `?incoming=true`), et les lignes « Avant de commiter » (sessions qui travaillent dans le dossier, fichiers déjà indexés), avec les composants actuels de `GitStatus.tsx`. « Commit… » applique le découpage réglé pour le projet ([SPEC-UI-9]) et son infobulle le dit.
- Copies de travail : copies de tâches et de sessions (Tâche ou session, Projet, Branche, Cycle, État, Diff, Conflits ; Cycle montre en pastilles les quatre étapes du parcours : commit, mise à jour, intégration, publication) ; Intégrer, Diff, Résoudre… ; Actives, Historique. Le parcours en quatre étapes de SPEC.md (« Commit / push en un clic ») est conservé dans l'inspecteur, avec « Retirer le contenu de départ ». Diff dit ce qui distingue la copie de sa cible avec ce que l'inventaire sert déjà : les fichiers modifiés non commités (`changesSinceCreation.count`) et les commits d'avance sur la cible (`ahead`), par exemple « 3 fichiers · 2 commits » ; un seul des deux quand l'autre est nul ou inconnu, un tiret quand les deux le sont. Une copie dont tout le travail est commité affiche donc ses commits, pas « 0 fichier ». Le serveur ne compte pas les lignes (choix de cette spec, les maquettes montrent « +883 −129 »).
- Pipelines surveillés : Session, Hébergeur, Cible, État, Durée, Jobs en échec, Notifiée ; « Terminées · dernières 48 h ». Le serveur garde 48 h chaque surveillance arrivée à son terme (pipeline ou run fini, arrêt après 24 h) dans un tableau `finished` de `pipeline-watches.json` : identifiant, session, cible, libellé, lien, état final, date de fin, durée lue à la fin (nulle si inconnue), jobs en échec avec leur lien, et la remise du résultat à la session, `pending` tant que le message attend d'être tapé, `done` avec sa date une fois tapé dans la session ou accepté par Slack, `lost` quand aucun mode de remise ne s'applique ou que l'envoi échoue. Ne sont pas gardés : une surveillance retirée à la main ou avec sa session, un pipeline déjà fini à l'ajout (la commande a rendu son résultat). Une entrée sort du fichier 48 h après sa fin, ou avec sa session. `GET /api/pipelines/watches` sert ces entrées dans un champ facultatif `finished`, et chaque surveillance en cours gagne un champ facultatif `startedAt` (début du pipeline ou du run suivi quand il y en a un seul) ; un fichier ou une machine plus anciens n'ont ni l'un ni l'autre, le bloc « Terminées » ne s'affiche alors pas et Durée porte un tiret. Lignes : une surveillance en cours montre l'état lu, la durée écoulée depuis `startedAt`, et un tiret pour Jobs en échec et Notifiée ; une surveillance terminée montre son état final, sa durée, ses jobs en échec en liens, et dans Notifiée la date de la remise, « en attente » ou « non remise ». Le tableau du haut garde les surveillances en cours et celles dont le résultat n'est pas encore remis ; les autres passent sous « Terminées · dernières 48 h ». La ligne « planifiée » des maquettes n'a aucune source et ne s'affiche pas. La colonne CI des dépôts et l'indicateur « pipelines en échec » de l'accueil ([SPEC-UI-4]) lisent, par cible, la surveillance la plus récente, en cours ou terminée : un échec ne compte plus dès qu'une surveillance plus récente de la même cible existe (choix de cette spec : les maquettes montrent ces colonnes et [SPEC-PW-3] ne gardait rien après la fin).
- Inspecteur d'une copie : Intégrer dans <branche>, Code review, « Mettre à jour avec <branche> » (les maquettes disent « Rebaser » : l'action du serveur, `update-from-target`, fusionne la cible dans la copie, et le libellé actuel le dit), VS Code par `POST /api/worktrees/:id/vscode` (l'identifiant désigne la copie de l'inventaire, aucun chemin ne vient de la requête) ; Vérifications ; Fichiers ; diff. « Vérifications » liste ce que le serveur contrôle déjà avant une intégration (`WorktreeView` : `mergeBlockers`, intégration, publication, fusion en cours, sessions actives). Les lignes tests, types et lint des maquettes n'ont aucune source et ne s'affichent pas (choix de cette spec : aucun lot ne lance ces commandes dans une copie).

## [SPEC-UI-9] Réglages

- Projet et machine côte à côte, menu à gauche, recherche « Chercher un réglage… », enregistrement automatique. Avec la portée « Tous », la colonne Projet invite à choisir un projet dans la barre du haut.
- Projet : Général, Sessions par défaut, Commit et push, Résolution des conflits, Copies de travail, Planification ([SPEC-PL-11]), Topics du projet ([SPEC-TP-8]), Automatisation ([SPEC-PL-11]), Council, Slack du projet, Extensions, Supprimer le projet. Machine : Comptes LLM, Slack, Notifications et son, Agenda Outlook ([SPEC-AG-4]), Advisor et Trust, Planificateur ([SPEC-PL-11]), Topics de la machine ([SPEC-TP-8]), Machines.
- Enregistrement : un choix s'enregistre au clic, un texte libre à la sortie du champ. La même règle vaut pour la fenêtre Advisor de la barre d'état : un clic hors de la fenêtre vaut sortie du champ et enregistre le texte, Échap l'abandonne. Quand un clic sur un choix suit un texte non enregistré, le clic l'emporte : une seule valeur part, celle du choix. Le nom et le dossier du projet gardent un bouton « Enregistrer » (« Parcourir » réécrit le champ à chaque dossier traversé : un enregistrement automatique déplacerait le projet sans décision). La carte Council dit si le projet suit les réglages globaux ou les siens et ouvre les fenêtres actuelles de réglages et de personas, dont le formulaire ne s'enregistre pas tant qu'il manque des conseillers. Une carte dont la donnée arrive avec un lot suivant reste absente jusque-là ([SPEC-UI-1]).
- Carte « Commit et push » : elle porte aussi « Découpage » (un seul commit, ou un commit par intention ; `commitSettings.strategy`, déjà dans le schéma). Les deux boutons de l'ancien en-tête de projet choisissaient ce découpage à chaque lancement ; il devient un réglage du projet, comme sur les maquettes (choix de cette spec).
- Encadré « Portée » : la machine fixe les plafonds, le projet les valeurs par défaut des sessions et des tâches, une tâche ses valeurs sous les plafonds ; compte et options Claude se choisissent au lancement et ne sont jamais mémorisés.
- Encadré « Rassemble ici » : d'où vient chaque carte (Réglages LLM, Réglages Slack du projet, réglages et personas du council, catalogue des extensions, Slack de la barre latérale, Advisor et dossiers de confiance, jauges et mises à jour).
- Les cartes reprennent les contrôles actuels (`ProjectSettings`, `CommitSettingsDialog`, `SlackWatchSettings`, `UsageGauges`, `LlmSelector`, `ChoiceGroup`, `WorkspaceModeControl`, `TrustFoldersSettings`, `SlackLead`) ; aucune liste déroulante.

## [SPEC-UI-10] Nouvelle session

- Fenêtre ouverte par « + Session » (projet de l'onglet courant), « Nouvelle session depuis la sélection » (la sélection devient le prompt), « Traiter dans une session… » sur une tâche (session rattachée à la tâche, [SPEC-PL-4]) et ⌘K « Nouvelle session avec ce texte… ». Le bouton « Lancer » d'une tâche ne l'ouvre pas : il confie la tâche à la file ([SPEC-PL-4]). Avec la portée « Tous », la fenêtre commence par un champ de recherche du projet ([SPEC-UI-15]).
- Champs du formulaire actuel (`NewSessionForm`) : Agent, Modèle, Effort, Mode ; pour Claude, Mode code et Chrome ; Compte Claude (« Auto » et chaque compte avec sa charge : le pourcentage le plus haut de ses fenêtres de quota, une fenêtre dont la réinitialisation est passée comptant 0, comme le choix automatique du serveur ; un compte à 100 % reste sélectionnable, sa charge en rouge, parce que le serveur lance sur le compte demandé quelle que soit sa charge, et les maquettes le montrent grisé) ; Extensions ; Dossier (« Worktree Git par conversation », « Dossier du projet ») ; Prompt (⌘+Entrée, images jointes). Bouton « Lancer dans le dossier du projet » ou « Lancer dans un worktree ».
- Règles de mémorisation inchangées (SPEC.md, « UI web › Vue projet »).

## [SPEC-UI-11] Palette et raccourcis

- ⌘K ouvre la palette depuis tout écran : recherche dans les sessions, tâches, topics, agenda et actions de tous les projets, tâches du backlog global comprises (leur ligne dit « Backlog global » et ouvre l'espace Tâches de « Tous » sur la tâche) ; filtres Tout, Sessions, Tâches, Topics, Agenda, Actions ; ↑ ↓ pour choisir, Entrée pour ouvrir, Tab pour filtrer, Échap pour fermer. Actions : « Planifier une tâche récurrente… », « Nouvelle session avec ce texte… », « Ajouter au backlog : … ».
- ⌘1 à ⌘9 : onglets de projet dans l'ordre affiché. G puis A, T, C ou G : Agenda, Tâches, Carte, Git. Hors d'un champ de saisie et hors du terminal.
- Raccourcis existants inchangés : ⌘+Entrée, Ctrl+V et glisser-déposer d'image, Échap dans le terminal.

## [SPEC-UI-12] Council et Stats

- Même schéma que les autres espaces : liste à gauche (councils précédents, périodes), détail à droite, filtrés par la portée. Contenus actuels (`CouncilRunView`, formulaire du council, statistiques) repris sans changement de fonction.

## [SPEC-UI-13] Vue mobile

- La vue mobile garde ses écrans (SPEC.md, « Interface › Vue mobile »). S'y ajoutent avec leur lot : réponses aux questions de l'analyse dans l'onglet « À traiter » ([SPEC-PL-3]) ; réunions et exécutions du jour sur l'accueil ([SPEC-AG-6]) ; propositions de topic dans « À traiter », avec Créer et Ignorer, « Rattacher à… » restant sur le bureau ([SPEC-TP-3], choix de cette spec).
- Onglets en bas d'écran calqués sur le rail : hors périmètre de cette refonte (choix de cette spec : non maquettés, et la vue mobile actuelle remplace déjà les commandes Slack).

## [SPEC-UI-14] Écrans non maquettés

- Dispatcher : Tâches, portée « Tous », action de la liste. Soumettre à un council : bouton Council de l'en-tête de session ([SPEC-UI-5]). Retirer le contenu de départ : Git, inspecteur d'une copie. Résultats de review : onglet Findings de l'inspecteur de session. Agenda Jour, Mois, Liste : [SPEC-AG-6]. Topics, fusion et « Suivre un fil Slack » : [SPEC-TP-6], [SPEC-TP-7].
- Chacun reprend le comportement actuel décrit dans SPEC.md à son nouvel emplacement.

## [SPEC-UI-15] Routes de l'interface, densité, compatibilité

- Routes par hash : `#/<espace>` pour la portée « Tous », `#/p/<projectId>/<espace>` pour un projet, avec les espaces `sessions`, `tasks`, `agenda`, `topics`, `git`, `council`, `stats` et `settings` (`#/` est l'accueil, `#/council` l'espace et `#/c/<id>` un council) ; `#/p/<projectId>` ouvre l'accueil filtré sur le projet ; `#/s/<id>`, `#/s/<id>/findings`, `#/c/<id>` et `#/m/<machine>/…` restent valides, car les notifications, Slack et la vue mobile les utilisent.
- Densité : police de base 13 px et jetons de couleur actuels ; lignes de 26 à 30 px ; données en tableaux ; actions au survol ou dans l'inspecteur ; aucun formulaire permanent.
- Aucune liste déroulante sur le bureau. Le code en compte 15 le 20/12/2026 (`grep -rc "<select" web/src`, hors le commentaire de `ChoiceGroup.tsx`), dont 14 sur le bureau : `CouncilRunView`, `ClaimControls`, `Findings`, `CouncilLaunch`, `SlackWatches`, `backlog/GlobalBacklog` (2), `Dialog`, `backlog/EpicSelect`, `SessionTasks`, `backlog/Delegation`, `backlog/TaskRow`, `backlog/CommandTasks`, `worktrees/IntegrateStep` ; le quinzième est dans `mobile/CouncilsTab`. Remplacement au lot 2, sur tous les écrans du bureau : un groupe de boutons (`ChoiceGroup`) quand les choix sont connus et tiennent sur une ligne ; sinon un champ de recherche dont les résultats s'affichent en liste dans l'inspecteur ou la fenêtre, pour choisir une tâche, une session, un projet, un epic, une commande ou une branche (choix de cette spec : un groupe de boutons ne tient pas pour 23 projets ou 100 tâches). La vue mobile garde le sélecteur natif du téléphone.
- Machine plus ancienne choisie dans le sélecteur : les espaces dont la route répond 404 affichent « indisponible sur cette machine » (Pipeline, planification de l'agenda, Topics) ; le reste fonctionne avec les routes existantes.
- Schéma : aucun changement de table. Préférences d'affichage (portée, vues, panneaux repliés) dans le stockage du navigateur, par machine.
- Tests attendus : rendu des espaces sur une instance de test à 1440 × 900 et 1920 × 1080 sans débordement ni bande vide de plus de 40 px ; anciennes routes toujours servies ; aucune liste déroulante (`select`) dans le DOM du bureau ; raccourcis essayés dans Chrome, où ⌘1 à ⌘9 changent par défaut d'onglet du navigateur.
- Hors périmètre : thème clair, onglets mobiles calqués sur le rail.
