# Refonte · dépendances, gouttière et carte

Tâches du backlog : fc37 (« proposer une représentation dense, compacte et intelligible des taches avec leurs dépendance ») et la partie « dépendance » de b0b8. Maquettes : « Tâches · liste », « Tâches · carte » (`docs/refonte/maquettes.html`).

Lot 3 du plan (`docs/refonte/PLAN.md`). Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-DP-1] Dépendances entre tâches

- Inchangé : `Task.dependsOn`, table `task_dependencies`, validation de `server/task-routes.ts:47` (tâches existantes, sans cycle : refus « Cette dépendance créerait un cycle »), `cerebro-backlog --depends`, en-tête `after:` de l'entrée standard.
- Une tâche attend que ses dépendances soient terminées. Pour une tâche lancée par la file ([SPEC-PL-6]), une dépendance du même projet compte aussi sa réintégration : la copie de la tâche part du code de la dépendance ([SPEC-WS-2]).
- L'analyse peut proposer des dépendances ([SPEC-PL-2]) ; elles passent par la même validation.
- Une dépendance supprimée parce que sa tâche ou son projet a été supprimé (cascade de `task_dependencies`) est notée dans l'historique de la tâche qui en dépendait. Cet historique (`task_events`, [SPEC-PL-13]) arrive au lot 4 : la note est livrée avec lui, pas au lot 3.

## [SPEC-DP-2] Dépendance vers un autre projet de la même machine

- `dependsOn` accepte une tâche d'un autre projet de la machine (choix de cette spec) : `task_dependencies` ne contraint pas le projet en SQL. Le commentaire de `shared/types.ts:488` devient « Tâches à terminer avant de pouvoir lancer celle-ci, du même projet ou d'un autre projet de cette machine ».
- Code qui suppose aujourd'hui le même projet, à changer : `checkDependencies` reçoit les seules tâches du projet de ses deux appelants, `PATCH /api/tasks/:id` (`server/task-routes.ts:170-174`) et `cerebro-backlog --depends` (`server/backlog-routes.ts:308`), et y cherche aussi les cycles : il reçoit toutes les tâches de la machine. L'ajout par l'entrée standard n'accepte qu'un identifiant du projet (`existing`, `server/backlog-routes.ts:214`, contrôle aux lignes 243-253, message « identifiant d'une tâche du projet ou numéro d'une tâche précédente de l'envoi »). L'interface résout les dépendances dans la liste des tâches du projet (`web/src/backlog/tasks.ts:21`, `web/src/backlog/TaskRow.tsx:34`) : une dépendance d'un autre projet y serait invisible et ne compterait pas comme bloquante ; elle se résout dans les tâches de la machine. Le choix d'une dépendance passe aujourd'hui par un `select` des tâches du projet (`web/src/backlog/TaskRow.tsx:157`), remplacé par une recherche ([SPEC-UI-15]).
- Déjà indépendant du projet, rien à changer : les contrôles « dépendance non terminée » de `server/commands.ts:187`, `server/delegation-routes.ts:44` et `server/epic-runner.ts:630`, qui lisent chaque tâche par son identifiant.
- Import de findings : `taskDependencies` reste limité aux tâches du projet de la session (`server/findings.ts:121`).
- Désignation : par identifiant dans l'inspecteur (recherche dans tous les projets), `cerebro-backlog --depends <id>` et l'en-tête `after: <id>`. Une dépendance d'un autre projet compte dès que sa tâche est terminée : elle n'a pas de copie à réintégrer dans ce projet.
- Délégation (`originTaskId`) : inchangée. Elle reste locale à la machine (`origin_task_id` référence `tasks` de la même base, `server/db.ts:600`) et n'est pas une dépendance.
- Exécution d'epic (`EpicRunner`) : une dépendance hors epic non terminée bloque déjà le plan (« prérequis hors epic non terminé », SPEC.md, « Opérations déterministes ») ; une dépendance d'un autre projet suit la même règle. Code à changer : `plan` et `replanOrder` (`server/epic-runner.ts`) ne passent à `taskOrder` que les tâches du projet, et `taskOrder` répond « Dépendance introuvable. » pour une tâche d'un autre projet, même terminée ; ils lisent les tâches de la machine.
- Affichage : « ↗ <projet> » à côté de l'identifiant (liste, carte, Pipeline).

Tests attendus : dépendance vers une tâche d'un autre projet de la machine acceptée par `PATCH /api/tasks/:id`, par `cerebro-backlog --depends` et par l'en-tête `after:` ; cycle traversant deux projets refusé ; identifiant inconnu refusé (400) ; plan d'un epic refusé tant qu'une dépendance d'un autre projet est ouverte, accepté une fois qu'elle est terminée ; suppression du projet dépendu → dépendance retirée, et notée dans l'historique à partir du lot 4.

## [SPEC-DP-3] Liste des tâches et gouttière

- Vue « Liste » de l'espace Tâches : une tâche par ligne de 26 à 30 px ([SPEC-UI-15]), le titre d'abord : la session liée et « Attend : … » se placent à sa droite et se coupent avant lui, la session jusqu'à sa seule pastille d'état. Colonnes Dép., #, Tâche, Triage, Échéance, Exécution ; tâches groupées par epic (« issu de 140d », progression n/m, échéance) puis « Sans epic » ; regroupement et filtres en groupes de boutons (statut, epic, triage).
- Gouttière « Dép. » : une voie verticale par lien de dépendance entre deux lignes visibles ; un trait plein pour une dépendance bloquante, estompé pour une dépendance satisfaite, losange pour un autre projet. Un epic replié garde ses liens sortants sur sa ligne d'en-tête. Précisions (choix de cette spec) : un lien sortant est tout lien entre une tâche de l'epic et une ligne hors de lui, dans un sens ou dans l'autre ; le losange se met sur la tâche qui attend ; un lien vers une tâche que la liste ne montre pas (filtre, terminée masquée) ne dessine rien, « Attend : … » la nomme encore ; plusieurs liens entre les mêmes deux lignes n'en font qu'un, bloquant si l'un l'est.
- Table à l'étroit (inspecteur ouvert sur un écran de 1440 px) : le titre garde 28 caractères au moins sur la base de test, lignes de 26 à 30 px. La colonne Exécution quitte d'abord le tableau (sous 900 px de large : l'inspecteur dit la même chose), puis le ▷ de la ligne (sous 760 px : l'inspecteur porte le même), et « Attend : … » se coupe avant le titre. Choix de cette spec (21/12/2026) ; les largeurs sont celles où la base de test tient ce critère avec les colonnes Triage et Échéance à leur largeur habituelle (22/12/2026 : sans la colonne État, qui a rejoint Triage comme dans la maquette, et avec le ▷ à la place du bouton « Traiter dans une session… »).
- Colonne Triage (22/12/2026 : elle porte aussi ce que disait la colonne État, comme dans la maquette : « Terminée », « En cours », « À valider », « Bloquée », « À faire », voir `rowStatus`) : verdict et confiance (« Autonome · 0,95 · algorithme pur », « Humain · 1 question », « Attend d41f, 9a77 »), calculés par [SPEC-PL-1].
- Colonne Exécution : « nouvelle session », « session de l'epic », « copie isolée », « planifiée jeu. 21:00 », « étape 2 · à valider ».
- Bandeau « Lancement automatique · N en file » ; saisie « Nouvelle tâche » en une ligne (Ctrl+V pour joindre une image), avec Avec agent / Commande, Échéance, Epic, Nouvel epic.
- Inspecteur à droite, dans l'ordre de la maquette : en-tête et gestes, question ou verdict ([SPEC-PL-10]), Amont (tâches dont elle dépend, bloquantes ou non, indirectes comprises), Aval (tâches qu'elle débloque), Exécution, description, sous-tâches, fichiers prévus, topics liés (à partir du lot 7), historique.
- Fonctions du backlog actuel gardées dans cette vue : édition du texte et des images jointes, échéance d'une tâche et d'un epic, création, renommage et suppression d'un epic, tâches de commande (« Commande »), « Supprimer les tâches terminées », « Traiter l'epic » et « Déléguer » sur l'en-tête d'un epic, « Rattacher » une tâche à une session. « Traiter » devient « Traiter dans une session… » ([SPEC-PL-4]).
- Colonne Triage d'une tâche de commande : « Commande », avec « heure posée » quand elle est planifiée ; elle n'est jamais analysée ([SPEC-PL-2]). Les maquettes écrivent « Autonome · heure posée » pour 58f1.

## [SPEC-DP-4] Carte des dépendances

- Vue « Carte » de l'espace Tâches : un couloir par epic, un couloir « Sans epic » pour les tâches sans epic qui ont un lien de dépendance, « Hors graphe » pour celles qui n'en ont aucun, une colonne par niveau topologique (« Niveau 0 · sans prérequis », « Niveau 1 », …), un couloir « Autres projets » pour les prérequis d'autres projets et les délégations. La bande « Hors graphe » est repliée au départ et porte son nombre de tâches (un backlog réel en compte surtout de celles-là) ; elle se déplie et son état est mémorisé par machine. En portée « Tous », les couloirs sont préfixés du nom du projet et il n'y a pas de couloir « Autres projets » : tous les projets de la machine sont déjà sur la carte.
- Niveau d'une tâche : 0 sans dépendance ouverte, sinon 1 + le plus haut niveau de ses dépendances ouvertes. Calcul pur côté client, à partir de la liste des tâches (`web/src/backlog/`, à côté de `tasks.ts`) ; tests sur trois graphes dont un cycle.
- Cycle présent dans des données anciennes (la validation l'interdit depuis `server/task-routes.ts:60`) : les tâches du cycle sont placées après les autres et signalées dans « Alertes du graphe » ; le calcul se termine toujours.
- Afficher : « Chemin critique » (plus longue chaîne de tâches ouvertes, mise en évidence), « Terminées masquées (N) », « Autres projets (N) » ; zoom − 100 % +.
- Panneaux : « Goulots » (tâches qui débloquent le plus, directement ou par une chaîne), « Décisions qui bloquent des agents » (questions de [SPEC-PL-3] triées par sous-tâches bloquées), « Alertes du graphe » (étape d'epic à valider qui bloque, cycle, analyse en cours).
- Inspecteur : celui de la liste, plus « Dans le graphe » (niveau, ce qu'elle débloque, chemin critique, epic) et « Message de lancement » en aperçu. L'aperçu du message arrive au lot 5, avec sa composition ([SPEC-PL-7]).
- Couleurs de la légende : autonome, humain, prérequis, en cours, en analyse, bloquante, chemin critique, autre projet.

## [SPEC-DP-5] Schéma, redémarrage, machine plus ancienne, hors périmètre

- Schéma : aucun changement de table ; [SPEC-DP-2] change la validation côté serveur et la résolution des dépendances côté interface. Pas de test de migration ; tests de validation ci-dessus.
- Redémarrage : rien de persistant n'est ajouté.
- Machine plus ancienne : la liste et la carte d'une machine distante se calculent avec ses tâches telles qu'elle les renvoie ; une machine plus ancienne refuse une dépendance vers un autre projet avec son propre message.
- Hors périmètre : dépendance vers une tâche d'une autre machine ; création d'une dépendance en traçant un lien sur la carte ; carte sur mobile.
- Écart avec les maquettes : elles montrent 77c9 qui attend 7a41, tâche d'un autre projet « en cours sur PC ». Chaque machine a sa base et son backlog : ce lien entre deux machines n'est pas couvert. Le couloir « Autres projets » ne montre que des tâches de la machine affichée.
