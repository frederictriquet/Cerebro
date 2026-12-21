# Refonte · agenda

Tâche du backlog 140d : vue calendrier des réunions et des tâches agentiques planifiées et planifiables, édition visuelle (CRUD), tâches récurrentes, déclenchement automatique dans une session imposée par la configuration de la tâche ou dans une nouvelle session. Maquettes : « Agenda », Accueil (« Aujourd'hui »), Réglages (`docs/refonte/maquettes.html`).

Décisions de l'utilisateur : l'agenda rappelle les réunions (l'utilisateur vit dans Cerebro et Slack et ne consulte pas son calendrier) et organise visuellement son planning ; les réunions n'empêchent ni ne décalent aucun lancement ni aucune exécution ; nouvelle session ou session imposée se choisit dans l'éditeur de chaque tâche.

Lot 6 du plan (`docs/refonte/PLAN.md`), après le planificateur du lot 5. Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-AG-1] Réunions Outlook

- Source inchangée : `CEREBRO_CALENDAR_ICS_URL`, propre à chaque machine, absent de l'environnement des agents, jamais dans l'API, les journaux ni les messages d'erreur (SPEC.md, « Calendrier Outlook »). Lecture seule : aucune écriture vers Outlook.
- Fenêtre de lecture : du plus tôt entre le lundi de la semaine en cours et le 1er du mois, au plus tard entre la fin de la semaine suivante et la fin du mois (au lieu de 1 h avant à 48 h après). Un jeudi, la vue semaine montre encore lundi, mardi et mercredi. La décision de l'utilisateur porte sur la semaine en cours, depuis lundi, et la suivante ; le mois en cours s'y ajoute pour la vue Mois (choix de cette spec). `CALENDAR_WINDOW_AFTER_MS` (`shared/machine.ts:185`) laisse place à une fonction de fenêtre partagée par le serveur et l'interface.
- Hors de cette fenêtre, l'agenda n'a pas de réunion à montrer : les vues Semaine et Mois se parcourent sans limite pour les exécutions, gardées en base, et affichent « réunions non lues pour cette période » au-delà.
- `CalendarEvent` reçoit `location` (propriété `LOCATION`, « salle Ada », « Teams »), affichée dans l'agenda et dans les rappels (choix de cette spec : les maquettes l'affichent, et le lien ICS donne déjà accès à tout l'agenda). Participants et descriptions restent non lus.
- `GET /api/calendar` garde son contrat (`events` : rendez-vous non terminés, triés par début puis par fin), sur la nouvelle fenêtre, et reçoit `windowEnd`, la limite de la fenêtre de cette lecture. Les rendez-vous terminés de la période ne passent que par `GET /api/agenda` ([SPEC-AG-7]) : le widget d'une interface plus ancienne traiterait un rendez-vous terminé comme un rendez-vous à venir.
- Règle « nouveau » : un rendez-vous inconnu qui commence avant la limite de la fenêtre de la lecture précédente. Cette limite est le `windowEnd` de la lecture précédente ; face à une machine plus ancienne, qui ne le renvoie pas, elle reste `fetchedAt` + 48 h. Elle passe du widget à la puce de la barre du haut et à la liste « À venir » de l'agenda ; même mémorisation par navigateur et par machine.

## [SPEC-AG-2] Éléments planifiés

- Quatre sortes d'éléments dans la grille :
  - tâche du backlog planifiée : s'exécute une fois à l'heure posée ; sa consigne et son statut restent ceux du backlog ; poser l'heure vaut validation, même sous le seuil de 0,90 ([SPEC-PL-4]) ; sa première sous-tâche part à l'heure posée si une place est libre, sinon en tête de file ([SPEC-PL-6]) ; si un prérequis la bloque encore à cette heure (question ouverte, tâche attendue), elle reste planifiée, affichée « en retard · attend … », et part dès qu'il est levé ;
  - modèle récurrent : consigne libre, ne crée aucune tâche dans le backlog ; une exécution par occurrence ;
  - epic confié à une session imposée à une heure ([SPEC-PL-8]) ;
  - élément de la todo-list posé dans la grille (`todos`, « todo perso · 17:00–18:00 ») : rappel personnel, rien ne s'exécute.
- Tâche de commande (`execution.type === 'command'`) : planifiable comme une tâche du backlog ; elle lance son exécution de commande à l'heure posée, sans session ni place.
- Récurrence d'un modèle : Une fois, Quotidienne, Jours ouvrés, Hebdomadaire (jours cochés L M M J V S D), Cron (expression à 5 champs) ; heure ; fin (« jamais » ou date). Calcul des occurrences dans le fuseau de la machine, passage à l'heure d'hiver et d'été compris.
- Machine : un modèle appartient à la machine qui l'exécute et vit dans sa base ; le champ « Machine » de l'éditeur choisit cette machine, et la grille montre les réunions du flux ICS de la machine affichée.
- Durée maximale d'un modèle (défaut 30 min ; une tâche du backlog planifiée n'en a pas, ses sous-tâches suivent la file) : à son terme, Cerebro arrête la session créée pour l'exécution et note « durée maximale dépassée » ; une session imposée n'est jamais arrêtée, seule la note est posée (choix de cette spec : la session imposée appartient à l'utilisateur).
- Projet : un modèle « Nouvelle session » vise un projet (dossier, réglages par défaut), obligatoire : une session appartient toujours à un projet (`sessions.project_id`) et le code n'a pas de session hors projet ; création et édition répondent 400 sans projet (décision du lot 6). Un modèle « Session imposée » peut n'en nommer aucun : il prend alors le projet de sa session, qui sert à en rouvrir une si la sienne est supprimée ([SPEC-AG-3]).

## [SPEC-AG-3] Exécution et session imposée

- Exécution « Nouvelle session à chaque fois » : agent, modèle, effort et compte du modèle (« le moins chargé » par défaut), dans le dossier du projet. Une exécution occupe une place et respecte les plafonds ([SPEC-PL-5]) : sans place libre à son heure, elle passe en tête de file (`waiting-place`) ; une réunion ne bloque ni ne décale rien.
- « Session imposée » : l'exécution est tapée dans cette session. Cas :
  - occupée (`starting`, `running`) : attendre la fin du tour, 30 min au plus, puis reporter au créneau suivant ;
  - en attente d'une réponse (`waiting`) : ne rien envoyer, notifier, reporter au créneau suivant ;
  - en sommeil : une session `idle` reçoit l'envoi telle quelle ; une session `exited` est d'abord reprise (`sessions.resume`), et une reprise impossible se traite comme une session supprimée ;
  - supprimée : nouvelle session avec les réglages du projet, et alerte.
- « Reporter au créneau suivant » : l'occurrence est notée « non lancée » avec sa raison et la suivante part à son heure. Un élément « Une fois » n'a pas de créneau suivant : il reste « non lancée », avec une notification et « Lancer maintenant ».
- Garde-fous de l'éditeur, valeurs par défaut entre parenthèses : « Rattraper au réveil de la machine » (coché, [SPEC-AG-5]) ; « Une exécution à la fois par session imposée » (coché, plafond de la machine) ; « Si la session imposée dépasse le plafond : nouvelle session sur le compte le moins chargé » (coché ; sinon « non lancée · quota ») ; « Demander confirmation avant de lancer » (décoché ; coché, l'exécution attend une réponse dans « À traiter », au plus jusqu'à l'occurrence suivante) ; « Notifier en cas d'échec » (coché).
- Précédence : la machine fixe les plafonds (quota 90 %), le projet les valeurs par défaut ; un modèle modifie ces valeurs sans dépasser les plafonds.
- Résultat d'une exécution : réussite, échec ou « non lancée » avec la raison (« claude 2 à 100 %, plafond 90 % »), durée, extrait du dernier message de fin de tour, lien vers la session.

## [SPEC-AG-4] Rappels de réunion

- Réglages › Machine › Agenda Outlook : Rappel (minutes avant, défaut 5), canaux bip, notification et message direct Slack (nouveau).
- Message direct Slack coché par défaut quand le jeton du bot est défini et qu'aucune autre machine n'est déclarée (`remotes.json`) ; sinon décoché, avec la mention « à activer sur une seule machine » (choix de cette spec : deux machines qui lisent le même agenda enverraient chacune le rappel).
- Bip et notification du navigateur : comportement actuel du widget (`beepAgenda`, notification `silent` au `tag` propre au rendez-vous, une fois par rendez-vous et par page), porté par la puce « prochaine réunion » de la barre du haut, montée sur tous les écrans. Les boutons cloche et haut-parleur passent dans l'en-tête de l'agenda (« Rappels : bip, notif, Slack »).
- Message direct Slack : envoyé par le serveur, navigateur fermé compris, une fois par rendez-vous (début et titre) ; l'envoi est noté dans `calendar_reminders` pour ne pas se répéter après un redémarrage. Contenu : horaire, titre, lieu.
- « Silence pendant les réunions Outlook » (Réglages › Notifications et son, décoché par défaut) : pendant une réunion en cours, les bips et notifications des sessions se taisent ; les alertes restent comptées.

## [SPEC-AG-5] Rattrapage après une veille

- Le planificateur traite chaque occurrence dont l'heure est passée depuis son dernier examen. Une occurrence en retard de plus de 60 s est un rattrapage : machine en veille, serveur arrêté.
- Rattrapage autorisé (garde-fou coché) et retard sous la fenêtre de la machine (Planificateur › Rattrapage, défaut 2 h) : l'exécution part au réveil. Au-delà, ou garde-fou décoché : « non lancée · machine en veille » et notification.
- Une seule exécution par occurrence (index unique sur l'élément et l'heure prévue) : plusieurs occurrences manquées d'un même modèle donnent une seule exécution de rattrapage, la plus récente ; les autres sont notées « non lancée ».

## [SPEC-AG-6] Écran Agenda

- Barre : semaine (« 14 – 20 décembre 2026, semaine 51 »), Aujourd'hui, Jour, Semaine, Mois, Liste, « Planifier » ; filtres Réunions Outlook, Récurrentes, Ponctuelles, Non planifiées, Passées ; Rappels (bip, notif, Slack).
- Semaine : sept colonnes, week-ends étroits ; plage de jour 9 h – 20 h ; nuit et soirée en bandes resserrées qui listent leurs exécutions en puces ; réunions en lecture seule avec leur rappel ; exécutions (faite ✓, en cours, à valider, non lancée) ; éléments de la todo-list. Une exécution qui chevauche une réunion partage la colonne avec elle.
- Jour : la même grille sur une colonne. Liste : éléments et réunions dans l'ordre chronologique. Mois : une case par jour avec le nombre de réunions et d'exécutions.
- « Non planifiées » : sessions lancées par la file, par un epic ou à la main, affichées de leur démarrage à leur dernière activité (`Session.createdAt`, `Session.updatedAt`) ; une session supprimée n'y figure plus.
- Inspecteur d'une réunion : horaire, lieu, rappel prévu, et à partir du lot 7 ses notes, saisies ici et versées aux topics ([SPEC-TP-2]).
- Colonne de gauche : mini-calendrier ; agendas (flux ICS de la machine) ; « Planifiables » (tâches autonomes à glisser dans la grille) ; « Ma todo-list » ; « Modèles récurrents » ; « À venir », tous projets ; « Non lancées ».
- Glisser-déposer : une tâche planifiable ou un élément de la todo-list posé dans la grille reçoit cette heure ; une occurrence d'un modèle déplacée ne change que cette occurrence. Glisser vaut validation.
- Éditeur d'un élément (inspecteur) : nom, consigne, machine, heure, durée max., récurrence, fin, exécution (nouvelle session ou session imposée, avec l'état de chaque session proposée), cas de la session imposée, garde-fous, précédence, prochaines exécutions, historique (« 3 sur 4 réussies »), Lancer maintenant, Dupliquer, Supprimer, Annuler, Enregistrer. Groupes de boutons, aucune liste déroulante.
- Accueil, panneau « Aujourd'hui » : réunions et exécutions du jour puis du lendemain ; barre d'état : « Planificateur : N exécutions restantes aujourd'hui ».

## [SPEC-AG-7] Routes, événements

| Méthode | Route | Rôle |
|---|---|---|
| GET | /api/agenda?from=&to= | réunions, éléments planifiés, exécutions et todos planifiées de la période |
| GET, POST | /api/scheduled-items | liste, création d'un élément (modèle, tâche, epic) |
| PATCH, DELETE | /api/scheduled-items/:id | édition, suppression (les exécutions de l'élément partent avec lui, voir ci-dessous) |
| POST | /api/scheduled-items/:id/run-now | « Lancer maintenant » |
| PATCH | /api/scheduled-runs/:id | `{dueAt}` : déplacer une occurrence ; `{status: 'skipped'}` : la sauter |
| PATCH | /api/todos/:id | accepte `plannedAt` et `plannedMinutes` |

- `/ws/events` diffuse `{type:'agenda'}` à chaque changement d'élément ou d'exécution.
- Suppression d'un élément (décision du lot 6) : ses exécutions partent avec lui, parce que `scheduled_runs.item_id` est en cascade ([SPEC-AG-8], schéma accepté) ; les sessions qu'elles ont ouvertes restent. Garder l'historique d'un élément supprimé demanderait un `item_id` nul et le titre copié dans chaque exécution, ce que le schéma ne prévoit pas ; l'historique d'un élément (« 3 sur 4 réussies », [SPEC-AG-6]) se lit sur l'élément qui existe.

## [SPEC-AG-8] Schéma

- `scheduled_items` : `id`, `kind` (`template`, `task`, `epic`), `project_id` (→ `projects`, cascade, nullable pour un modèle sans projet), `task_id` (cascade), `epic_id` (cascade), `title`, `instructions`, `recurrence` (JSON), `max_minutes`, `execution` (JSON : nouvelle session et ses réglages, ou session imposée), `guards` (JSON), `enabled`, `created_at`, `updated_at`.
- `scheduled_runs` : `id`, `item_id` (cascade), `due_at`, `original_due_at` (heure prévue par la récurrence, gardée quand l'occurrence est déplacée ; vide pour « Lancer maintenant »), `status` (`pending`, `waiting-confirm`, `waiting-place`, `launching`, `running`, `succeeded`, `failed`, `missed`, `skipped`, `cancelled`), `reason`, `session_id` (SET NULL), `task_run_id` (SET NULL), `started_at`, `finished_at`, `summary` ; index unique sur `(item_id, original_due_at)`.
- `calendar_reminders` : `event_key` (début et titre), `sent_at` ; lignes de plus de 7 jours supprimées au démarrage.
- Colonnes : `todos.planned_at`, `todos.planned_minutes`.
- Tests de migration : base au schéma de `master` rouverte → tables et colonnes présentes, todos existantes sans heure ; rouvrir deux fois ne change rien.

## [SPEC-AG-9] Redémarrage, machine plus ancienne, hors périmètre

- Redémarrage : exécution `launching` → `failed`, « Lancement interrompu par un redémarrage », jamais relancée ; `running` rattachée à sa session ; occurrences passées pendant l'arrêt traitées par [SPEC-AG-5] ; rappels déjà envoyés retrouvés dans `calendar_reminders`.
- Machine plus ancienne : `GET /api/agenda` en 404 → l'agenda montre les réunions lues par `GET /api/calendar` et « Planification indisponible sur cette machine » ; aucun élément ne se crée sur elle.
- Hors périmètre : écriture vers Outlook ; lecture des participants et descriptions ; calendriers autres que le flux ICS ; notes de réunion automatiques (saisies à la main, [SPEC-TP-2]) ; agenda sur mobile au-delà du panneau « Aujourd'hui ».
