# Refonte · tâches analysées, sous-tâches et pipeline

Objectif fixé par l'utilisateur le 19/12/2026 : Cerebro fait avancer le travail sans qu'on lui demande quoi lancer. Chaque tâche est analysée et découpée en sous-tâches dès sa création, avec les prérequis de chacune ; toutes les questions sont posées au plus tôt ; une sous-tâche sans prérequis part seule, sous les plafonds de sessions et de quota. Maquettes : « Tâches · pipeline », « Tâches · décision », Accueil (`docs/refonte/maquettes.html`).

Lots (`docs/refonte/PLAN.md`) : [SPEC-PL-1] à [SPEC-PL-4] au lot 4, avec l'inspecteur de décision de [SPEC-PL-10] et les réglages, routes et tables de [SPEC-PL-11] à [SPEC-PL-13] qu'ils demandent ; le reste, jusqu'à [SPEC-PL-16], au lot 5. Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-PL-1] Vocabulaire

- Tâche : tâche du backlog (`tasks`), identifiée dans l'interface par les 4 premiers caractères de son identifiant (`c2d8`).
- Sous-tâche : étape d'une tâche produite par l'analyse, notée `c2d8·2` (2e sous-tâche de `c2d8`) ; une tâche qui tient en une sous-tâche garde son seul identifiant. Statuts repris des sous-tâches de session (`SESSION_TASK_STATUSES`, `shared/backlog.ts:113`) : À faire (`todo`), En cours (`in_progress`), Bloquée (`blocked`), Terminée (`done`), Annulée (`cancelled`). « Bloquée » nomme son prérequis.
- Prérequis d'une sous-tâche : une réponse ou une action de l'utilisateur (question, action, confirmation), une autre sous-tâche de la même tâche. Ceux de la tâche valent pour toutes ses sous-tâches : une autre tâche ([SPEC-DP-1]), une heure posée ([SPEC-AG-2]). Place et quota ne sont pas des prérequis enregistrés : le planificateur les vérifie au départ.
- Verdict d'une tâche, calculé : « humain » si une question, une action ou une confirmation ouverte bloque une de ses sous-tâches ; sinon « prérequis » si elle attend une autre tâche ; sinon « autonome ». Le verdict corrigé par l'utilisateur le remplace ([SPEC-PL-4]).
- Confiance d'une tâche, affichée avec son verdict (« Autonome · 0,86 · sous le seuil ») : la plus basse de ses sous-tâches restantes. Le verdict et la confiance rendus par une analyse restent dans son historique (`task_analyses`) ; l'état affiché se recalcule à chaque prérequis levé.
- Place : une session au travail (statut `starting` ou `running`) sur la machine ; elle compte aussi pour son projet (`Session.projectId`). Une session qui attend une réponse, une autorisation ou un message (`waiting`, `idle`) n'occupe pas de place : la place suit le travail de la session, pas son ouverture.
- File : l'ordre de départ des sous-tâches prêtes, un seul rang pour toute la machine ([SPEC-PL-6]).

## [SPEC-PL-2] Analyse d'une tâche

- Déclencheurs, chacun réglable par projet (Réglages › Projet › Automatisation › Analyse) : création de la tâche, quelle que soit son origine (interface, `cerebro-backlog`, import de findings, délégation, dispatch d'une idée du backlog global, analysée à ce moment puisqu'elle n'a pas de projet avant) ; fin d'une tâche dont elle dépend ; changement de sa description (édition, `--note`, réponse à une question). « Ré-analyser » (inspecteur) lance une analyse à la demande.
- Jamais analysées : tâche terminée, tâche de commande (`Task.execution.type === 'command'`), tâche démarrée par une session ouverte à la main, tâche d'un projet en pause.
- Tâches existantes à la mise à jour : aucune analyse rétroactive (choix de cette spec : éviter une rafale d'appels sur tous les backlogs). La carte Automatisation et la colonne Analyse proposent « Analyser les N tâches ouvertes jamais analysées » pour le projet.
- Agent : `runHeadless` (`server/headless.ts`) avec l'agent, le modèle et l'effort du réglage « Découpage » du projet (défaut : claude, Sonnet 5.5, high), accès `read-only` dans le dossier du projet, sans recherche web, délai de 180 s. Lecture du dépôt autorisée (choix de cette spec) : découper en sous-tâches, nommer les fichiers prévus et repérer un prérequis demande de voir le code, comme les conseillers du council qui lisent le projet.
- Entrée : texte de la tâche (notes et décisions comprises), titre et description de son epic, sous-tâches déjà terminées ou en cours (figées), liste des tâches ouvertes du projet (identifiant, première ligne, statut, epic), seuil de confiance du projet.
- Sortie validée par schéma JSON : `{verdict, confidence, reasons[], files[], subtasks[{key, title, detail, doneCriterion, confidence, after[], questions[]}], questions[{key, kind: 'question'|'action', text, options[{label, detail, proposed}], blocks[]}], dependsOn[]}`. Au plus 12 sous-tâches et 6 questions ; `after` et `blocks` citent des clés de la même réponse, `dependsOn` des identifiants de tâches ouvertes du projet.
- Application du résultat : les sous-tâches terminées ou en cours restent telles quelles ; les autres sont remplacées, sauf dans un découpage modifié à la main ([SPEC-PL-10]). Une question de même texte qu'une question déjà répondue garde sa réponse ; une question ouverte que la nouvelle analyse ne pose plus passe `dropped`. Les dépendances proposées s'ajoutent à `task_dependencies` après la validation habituelle (tâche existante, sans cycle ; l'analyse ne propose que des tâches du projet, [SPEC-DP-2] ouvre les autres projets à l'utilisateur) ; une dépendance refusée est notée dans l'historique de la tâche.
- File des analyses : une analyse à la fois par machine, dans l'ordre d'arrivée (choix de cette spec : une consommation de quota prévisible). Une tâche déjà en file n'y entre pas deux fois. Une description modifiée pendant l'analyse rend son résultat obsolète (empreinte du texte différente) : il est écarté et la tâche repasse en file.
- Tant qu'une analyse d'une tâche est en file ou en cours, aucune nouvelle sous-tâche de cette tâche ne part (choix de cette spec : le résultat peut remplacer ses sous-tâches à faire ; une analyse dure moins d'une minute). Une analyse en échec laisse le découpage précédent valable.
- Compte : choix automatique des appels headless (SPEC.md, « Comptes Claude »). Quand le compte retenu dépasse le plafond de quota de la machine ([SPEC-PL-5]), la file attend sans rien perdre.
- Échec (délai, sortie invalide, agent absent) : analyse `failed` avec son message, visible dans la colonne Analyse avec « Ré-analyser ». Aucune relance automatique (choix de cette spec : un échec qui se répète coûterait à chaque tentative).
- Les analyses n'occupent pas de place : elles n'ouvrent aucune session.

## [SPEC-PL-3] Questions, actions et confirmations

- Toutes les questions de la chaîne sont posées dès l'analyse. Trois sortes : question (options proposées, dont une marquée « proposé », et « Autre réponse… »), action (« La clé de signature du store n'est pas sur cette machine » → « Clé ajoutée »), confirmation (« Lancer sans relecture ? », [SPEC-PL-4]).
- « À trancher » les trie par nombre de sous-tâches bloquées, directement ou par une chaîne de prérequis, puis de la plus ancienne à la plus récente.
- Répondre à une question ajoute au texte de la tâche un paragraphe « Décision du AAAA-MM-JJ (c2d8·2, <titre de la question>) : <réponse>. Précision : <note> », comme `cerebro-backlog --note`, et lève le prérequis aussitôt. La description ayant changé, la tâche est réanalysée si le projet l'a réglé ainsi. Un seul niveau d'analyse, celui de la tâche (choix de cette spec) : la décision reste dans le texte que lit toute session suivante. Les maquettes écrivent « ajouté à la description de c2d8·2 » : la note nomme la sous-tâche, dans le texte de la tâche.
- « Clé ajoutée » et les autres actions lèvent le prérequis sans réanalyse.
- Signal : badge du rail Tâches et indicateur « à trancher » ; accueil et onglet « À traiter » de la vue mobile ; message direct Slack selon le réglage Slack du projet ([SPEC-SL-3]). La cloche ne les compte pas : elle compte ce qui arrête une session déjà lancée ([SPEC-UI-3]). On répond dans Cerebro, sur le bureau ou la vue mobile.
- La vue mobile n'a pas de notification poussée quand l'application est fermée (aucun mécanisme dans le code au 20/12/2026) : le message direct Slack en tient lieu.

## [SPEC-PL-4] Seuil, validation et correction du verdict

- Seuil de confiance par projet (Automatisation › Seuil), défaut 0,90. Une sous-tâche sans prérequis dont la confiance atteint le seuil part sans l'utilisateur quand le lancement du projet est « automatique ».
- Sous le seuil, l'analyse pose une confirmation pour la tâche, avec les sous-tâches concernées : « Lancer » (validée), « Lancer, relecture à la fin » (validée, relecture demandée), « Je m'en charge » (la tâche sort de l'automatisation : `tasks.automation = 'manual'`).
- Lancement « après ma validation » (réglage du projet) : chaque tâche reçoit cette confirmation, quel que soit son score.
- Valent validation : répondre « Lancer », le bouton « Lancer » d'une tâche (Tâches, Carte, Agenda), poser une heure dans l'agenda, confier son epic à une session ([SPEC-PL-8]). La validation est gardée (`tasks.validated_at`) ; une réanalyse ultérieure sous le seuil ne la redemande pas (choix de cette spec : l'utilisateur a déjà accepté la tâche), mais ses nouvelles questions bloquent leurs sous-tâches.
- Le bouton « Lancer » d'une tâche valide et fait partir sa première sous-tâche prête tout de suite, hors plafonds, comme une session ouverte à la main ; « Lancer quand même » fait de même en ignorant les tâches dont elle dépend. Les sous-tâches suivantes suivent la file.
- « Traiter dans une session… » (le « Traiter » actuel du backlog) ouvre la fenêtre « Nouvelle session » sur la tâche ([SPEC-UI-10]) : session ouverte à la main, dans le dossier du projet, rattachée à la tâche (`tasks.session_id`). La tâche sort de l'automatisation comme avec « Je m'en charge ». « Remettre en automatique » (inspecteur) la rend à la file tant qu'aucune session ne l'a démarrée. Choix de cette spec : les maquettes n'ont qu'un bouton « Lancer », que [SPEC-UI-10] et ce bloc définissaient de deux façons ; « Lancer » reste le geste de la file, et l'ancien « Traiter » garde un nom à lui.
- « Corriger le verdict » enregistre une analyse de type `correction` ; l'analyse d'origine reste dans l'historique. Autonome : les questions ouvertes de la tâche passent `dropped` et la tâche est validée. Humain : une action « Intervention humaine : <note> » bloque sa première sous-tâche. Prérequis : l'utilisateur choisit les tâches à attendre, ajoutées comme dépendances.

## [SPEC-PL-5] Places et plafonds

- Plafonds de la machine (Réglages › Machine › Planificateur, `<DATA_DIR>/scheduler.json`) : sessions simultanées (défaut 4), quota (défaut 90 %). Plafond du projet (Réglages › Projet › Planification › Parallèle) : défaut 2.
- Toutes les sessions au travail comptent, ouvertes à la main ou lancées par la file. Au plafond, seuls les lancements automatiques attendent : une session s'ouvre toujours à la main, et une réponse tapée dans une session la remet au travail, même au-delà du plafond.
- Quota : un lancement automatique attend quand la charge du compte retenu atteint le plafond (charge définie dans SPEC.md, « Comptes Claude › Choix automatique » ; pour les autres agents, la plus haute fenêtre de `GET /api/usage` ; charge inconnue : 0). La barre d'état marque ce compte « hors lancements ».
- Compte d'une sous-tâche : celui de sa tâche (Exécution › Compte), sinon « auto, le moins chargé » : le choix automatique, restreint aux comptes sous le plafond. Une tâche qui impose un compte au plafond attend (« claude 2 imposé · quota 100 % »).
- Précédence : la machine fixe les plafonds, le projet les valeurs par défaut, une tâche ses valeurs sans dépasser les plafonds.

## [SPEC-PL-6] File et planificateur

- `Scheduler` (`server/scheduler.ts`) est créé dans `buildServer`, à côté de `epicRunner.initialize()` (`server/index.ts:339`), et arrêté à la fermeture du serveur. Son minuteur, qui examine la file chaque seconde, ne démarre que sur une option de `buildServer` passée par `startServer`, comme `refreshCatalog` : les tests construisent le serveur sans qu'aucune session ne parte.
- Sous-tâche prête : tâche en automatisation (`automation = 'auto'`) et validée, ou toutes ses sous-tâches restantes au-dessus du seuil avec un lancement « automatique » ; aucune analyse de la tâche en file ou en cours ([SPEC-PL-2]) ; sous-tâche `todo` dont les prérequis sont levés ; tâches dont dépend la tâche terminées et réintégrées ; heure posée atteinte s'il y en a une ; aucune autre sous-tâche de la tâche en cours ; tâche hors d'une exécution d'epic active (`ACTIVE_RUN_STATUSES`), gérée par `EpicRunner` ; projet hors pause et dans sa fenêtre de planification.
- Projet en pause : ni analyse ni lancement automatique (choix de cette spec : la pause signale un projet mis de côté ; tranche aussi la question ouverte du topic des maquettes).
- Ordre : d'abord les réponses à taper dans une session qui attend ([SPEC-PL-9]), puis les sous-tâches dont l'heure posée est atteinte, puis celles qui ont un rang manuel, dans cet ordre, puis les autres par nombre de sous-tâches qu'elles débloquent (directement ou par une chaîne), puis de la tâche la plus ancienne à la plus récente, puis par rang dans la tâche. Une sous-tâche bloquée par le plafond de son projet laisse partir la suivante d'un autre projet.
- Une sous-tâche qui suit une sous-tâche terminée de la même tâche reprend sa place si elle est prête (choix de cette spec : copie et contexte sont encore chauds).
- Glisser une carte devant une autre fige l'ordre affiché jusqu'à cette place et y insère la carte (`tasks.queue_rank`). Un rang manuel disparaît quand la tâche se termine ou sort de l'automatisation.
- Les sous-tâches d'un epic confié à une session imposée ne sont pas dans cette file ([SPEC-PL-8]).
- « Suspendre » (écran Pipeline) : plus aucun lancement automatique sur la machine, exécutions planifiées comprises ; les sessions en cours continuent, les analyses aussi. L'état est gardé dans `scheduler.json` jusqu'à « Reprendre ».
- Tâches de commande : hors de la file ; l'agenda peut les planifier ([SPEC-AG-2]).

## [SPEC-PL-7] Exécution d'une tâche

- Première sous-tâche : une exécution (`task_runs`, statut `launching` puis `active`) et la copie isolée de la tâche ([SPEC-WS-2]).
- Statut de la tâche du backlog (`TaskStatus`, `shared/types.ts:12`) : `todo` jusqu'au lancement de sa première sous-tâche ; `started` ensuite, avec `tasks.session_id` égal à la session de la sous-tâche en cours et vide entre deux sous-tâches ; `done` quand elle est terminée. Les colonnes du Pipeline se calculent à partir des sous-tâches, de l'exécution et des questions : aucun statut de tâche n'est ajouté.
- Session : réglages « Sessions par défaut » du projet (agent, modèle, effort, mode), remplacés par ceux de la tâche (`tasks.run_settings`) ; `claudeOptions` non imposées ; aucun réglage ni prompt mémorisé du formulaire « Nouvelle session » n'est modifié. Mode de permission : celui des sessions par défaut du projet (choix de cette spec : l'utilisateur l'a déjà réglé pour ses sessions ; « auto » par défaut). Titre : « <titre de la tâche> ·<rang> ».
- Message de lancement : tâche et sous-tâche (titre, détail, critère de fin), contexte de l'epic, texte de la tâche avec ses décisions, résumé de la sous-tâche précédente et liste des sous-tâches terminées, dossier et branche de la copie, et synthèse des topics liés à la tâche à partir du lot 7 ([SPEC-TP-5]). Consignes : ne traiter que cette sous-tâche ; finir par `cerebro-backlog --step-done "résumé"` ; une question dont la réponse conditionne la suite passe par `cerebro-notify --ask` ; un échec par `cerebro-backlog --step-fail "raison"` ; ni merge, ni push, ni changement de branche. `cerebro-backlog --done <tâche>` depuis une session de sous-tâche est refusé avec un message qui renvoie à `--step-done` : Cerebro termine la tâche après la réintégration. L'aperçu « Message de lancement » des maquettes (Carte) écrit encore `cerebro-backlog --done a1c3` : la spec fait foi.
- `--step-done` : résumé enregistré, sous-tâche terminée. À la fin du tour, Cerebro ferme la session par `sessions.kill`, comme `EpicRunner` ferme celle d'une étape (`server/epic-runner.ts:745`) : statut `exited`, ligne et journal gardés. Une session fermée qui porte un `subtask_id` n'apparaît ni dans les listes de sessions (Inactives, En sommeil) ni dans la purge ; elle s'ouvre depuis l'historique de sa tâche. Exception : la dernière session d'une tâche à relire reste ouverte jusqu'à la validation, pour demander des retouches.
- Ces sessions fermées sont supprimées avec leur tâche, ou 30 jours après la fin de la tâche (choix de cette spec : une session par sous-tâche s'accumulerait sinon sans limite, hors de portée de « Purger »). Cette suppression d'office ne s'arrête pas au suivi `cerebro-tasks` resté ouvert dans la session, qui fait refuser une suppression à la main (`openSubtaskCount`, `server/sessions.ts:1391`), et ne touche pas à la copie de la tâche.
- Tour terminé sans `--step-done` : la sous-tâche reste en cours, la tâche passe « Attend ta réponse » avec « Tour terminé sans clôture de la sous-tâche » et les actions Ouvrir, Marquer terminée, Relancer.
- Échec (`--step-fail`, agent sorti en erreur, lancement impossible) : exécution `failed` avec sa raison, tâche dans « Attend ta réponse » avec Relancer (nouvelle session pour la même sous-tâche, même copie), Ouvrir (session ou copie), Annuler (sous-tâches restantes annulées, copie gardée pour examen). Jamais de relance automatique (choix de cette spec). Notification selon Planification › Échec : celle d'une session à traiter (navigateur, et Slack selon le réglage du projet).
- Fin de la dernière sous-tâche : commit automatique de la copie (`Project.commitSettings`, sans push). Un fichier écarté (secret, contenu à examiner) ou un échec laisse la tâche « À valider » avec la raison.
- Relecture demandée : la tâche passe « À valider ». « Valider » réintègre la copie ([SPEC-WS-2]) et termine la tâche ; « Relire » ouvre le diff de la copie dans l'écran Git.
- Sans relecture demandée : réintégration aussitôt ; réussie, la tâche est terminée et libère ses dépendantes ; bloquée, la tâche passe « À valider » avec le blocage. Choix de cette spec : la décision enregistrée dit seulement « Valider la tâche réintègre la copie » ; ici la validation est automatique quand la tâche ne demande pas de relecture, et avec le push automatique du projet (`auto_push`) le merge part sur le dépôt distant sans relecture humaine. Une tâche à relire le demande (« Lancer, relecture à la fin », ou Exécution › Relecture).
- Relecture facultative : chaque sous-tâche terminée d'une tâche sans relecture demandée est listée dans « À valider » avec « relecture facultative · ne bloque rien ». « Relire » ouvre le journal de sa session et le diff de la tâche : celui de sa copie tant qu'elle existe, celui de sa réintégration ensuite (il n'y a pas de commit par sous-tâche). « Classer » la retire ; elle se retire d'office 48 h après la fin de la tâche (choix de cette spec : la colonne ne grossit pas sans fin).
- Une sous-tâche terminée libère aussitôt la suite ; la relecture ne bloque que si la tâche la demande.

## [SPEC-PL-8] Epic confié à une session imposée

- Depuis un epic (Tâches, Agenda), « Confier à une session » choisit une session existante et, au besoin, une heure. L'epic est alors traité par `EpicRunner` en mode « une seule session » (`singleSession`, `epicSessionId` = la session imposée), lancé par le planificateur à l'heure posée (à partir du lot 6, [SPEC-AG-2]) ou tout de suite. Confier vaut validation des tâches de l'epic ([SPEC-PL-4], choix de cette spec : l'utilisateur vient de décider qui les traite) ; les questions ouvertes de l'analyse continuent de bloquer leurs sous-tâches.
- La session reçoit les sous-tâches de chaque tâche, une à une, dans l'ordre de l'epic, dans le dossier de l'epic ; une étape de l'exécution devient une sous-tâche.
- `EpicRunner` envoie aujourd'hui une étape par tâche, close par `cerebro-backlog --done <tâche>` (`server/epic-runner.ts:837`, `:899`, `:941`). Dans ce mode, l'étape envoyée est la sous-tâche : message de [SPEC-PL-7], clôture par `--step-done` ; la tâche est terminée à la fin de sa dernière sous-tâche, sans copie à réintégrer. Une sous-tâche arrêtée par une question bloque l'exécution comme une étape bloquée aujourd'hui, et la réponse la relance. Les autres règles d'une exécution d'epic restent : validation d'étape, reprise, arrêt.
- « Traiter l'epic » (exécution lancée à la main, une session par tâche ou une seule session, une étape par tâche) reste proposé sur un epic, avec « Déléguer » ; ses tâches sortent de la file tant que l'exécution est active ([SPEC-PL-6]).
- À l'heure posée, l'epic prend une place comme une autre exécution : sans place libre, il passe en tête de file.
- Cas de la session imposée (occupée, en attente d'une réponse, en sommeil, supprimée) : règles de [SPEC-AG-3].

## [SPEC-PL-9] Question posée en cours de travail

- Une session de sous-tâche qui pose une question (`cerebro-notify --ask`) ou attend un dialogue arrête sa tâche seulement : les autres tâches de l'epic continuent. La session garde son contexte et libère sa place ; la carte passe « Attend ta réponse » et la cloche la compte. La question est enregistrée dans `task_questions` (sorte `session`) avec la session qui l'a posée.
- Réponse donnée depuis le Pipeline, « À traiter » ou l'inspecteur : enregistrée (`answered`, `delivered_at` vide), et la tâche passe en tête de file ; à la première place libre, Cerebro tape la réponse dans la session (`typeIntoSession`) et note `delivered_at`.
- Réponse tapée directement dans la session (terminal, vue mobile) : geste manuel, jamais retenu ; la session reprend le travail et compte dans les plafonds ; la question passe `answered` sans texte de réponse.

## [SPEC-PL-10] Écran Pipeline

- Espace Tâches, vue « Pipeline » (bascule Pipeline · Liste · Carte), filtré par la portée (tous les projets ou un projet).
- En-tête : état du lancement automatique, places occupées (machine et projet), nombre de tâches qui attendent l'utilisateur, sous-tâches bloquées, prochaine place (« fin de 9a77·3 ou de 6c31·4 »), « Suspendre » / « Reprendre », « Nouvelle tâche ».
- Colonnes : Analyse (en cours, échouées, jamais analysées, dernières analyses) ; Attend ta réponse (questions, actions, confirmations, questions de session, échecs) ; Attend une tâche ; En file (rang, et ce que la carte attend : place, quota ou heure posée ; y figurent aussi, sans rang, les tâches dont l'heure posée n'est pas atteinte, les sous-tâches d'un epic confié à une session imposée, « 18:30 · 1re de la session de l'epic » puis « après ·2 », et les tâches de commande planifiées) ; En cours (sessions au travail, dont celles ouvertes à la main, marquées « à la main », et « Places occupées ») ; À valider (relecture demandée ou facultative, blocages de réintégration) ; Terminées 48 h. Chaque carte dit ce qu'elle attend et de qui.
- « Sur une autre machine » : pour chaque machine de `remotes.json`, ses sous-tâches en cours et en file, lues par son `GET /api/pipeline`, en lecture seule. Les maquettes y montrent 7a41, tâche d'un autre projet en cours sur le PC, dont dépend 77c9 : une dépendance vers une tâche d'une autre machine reste hors périmètre ([SPEC-DP-5]), comme une délégation entre machines (`origin_task_id` référence `tasks` de la même base). Ce cas des maquettes n'est donc pas couvert.
- Panneaux : « À trancher » ([SPEC-PL-3]) avec réponse en un clic, « Découpage » de la tâche choisie (résultat de l'analyse, sous-tâches et prérequis, chaîne, plan, fichiers prévus, « Modifier »).
- « Modifier » met en édition les sous-tâches à faire : titre, détail, critère de fin, ordre, ajout, annulation. Un découpage modifié à la main est gardé (`tasks.subtasks_edited_at`) : les analyses automatiques suivantes n'y touchent plus et n'apportent que leurs questions et leurs dépendances ; « Ré-analyser » demande confirmation avant de le remplacer (choix de cette spec).
- Vue « décision » de l'inspecteur (maquette « Tâches · décision »), actions selon l'état de la tâche : Répondre, Lancer, Lancer quand même, Planifier… (lot 6), Traiter dans une session…, Je m'en charge ou Remettre en automatique, Corriger le verdict, Ré-analyser ; Déléguer et Rattacher gardent leur comportement actuel ; Exécution (mode, modèle, compte, dossier, relecture) ; description ; sous-tâches ; fichiers prévus ; historique (analyses, réponses, exécutions, sessions des sous-tâches).
- Accueil : panneau « Pipeline » (comptes par colonne, « À trancher ») et « Prochains départs, sans toi ».
- La vue mobile répond aux questions depuis son onglet « À traiter » ; l'écran Pipeline complet sur mobile est hors périmètre.

## [SPEC-PL-11] Réglages

- Projet › Automatisation (`projects.automation_settings`, JSON ; null = défauts) : Analyse (à la création, quand une dépendance se termine, quand sa description change ; toutes cochées par défaut), Découpage (agent, modèle, effort), Seuil (0,90), Lancement (« automatique » par défaut, « après ma validation »). Textes fixes : « une session par sous-tâche, à la suite, dans une copie isolée propre à la tâche » ; « questions toutes posées dès l'analyse ».
- Projets existants à la mise à jour : `{"launch": "validated"}` (choix de cette spec : rien ne part sans un clic sur les 23 projets existants ; un nouveau projet part en « automatique »). La maquette Réglages montre Cerebro, projet existant, en « automatique » : un clic dans sa carte Automatisation après la mise à jour. Rempli par la migration qui ajoute la colonne, seulement quand `addColumnIfMissing` vient de l'ajouter.
- Projet › Planification (`projects.planning_settings`) : Fenêtre (début, fin ; défaut toute la journée), Parallèle (défaut 2), Échec (« notifier », coché par défaut), quota (« proposer une nouvelle session », [SPEC-AG-3]).
- Machine › Planificateur (`scheduler.json`) : Global (4), Rattrapage (2 h, [SPEC-AG-5]), Quota (90 %), Session imposée (une exécution à la fois), `suspended`.
- Tâche : Exécution (agent, modèle, effort, compte, relecture : `tasks.run_settings`, JSON ; null = défauts du projet).
- Groupes de boutons partout, aucune liste déroulante.

## [SPEC-PL-12] Routes, événements, CLI

| Méthode | Route | Rôle |
|---|---|---|
| GET | /api/pipeline?projectId= | `PipelineView` : colonnes et cartes calculées par le serveur, places, prochaine place, file, « À trancher » |
| GET | /api/tasks/:id/analyses | historique des analyses |
| POST | /api/tasks/:id/analyze | « Ré-analyser » → 202 |
| POST | /api/projects/:id/analyze-open | analyse les tâches ouvertes jamais analysées → `{queued}` |
| POST | /api/tasks/:id/verdict | `{verdict, note?, dependsOn?}` : correction |
| POST | /api/task-questions/:id/answer | `{answer, note?}` ; 409 si la question n'est plus ouverte |
| POST | /api/tasks/:id/launch | `{review?, force?}` : « Lancer », « Lancer quand même » |
| POST | /api/tasks/:id/take-over | « Je m'en charge » |
| POST | /api/tasks/:id/queue | `{before: taskId \| null}` : rang manuel |
| POST | /api/task-runs/:id/retry, /cancel, /validate | actions d'une exécution |
| POST | /api/subtasks/:id/done | « Marquer terminée » |
| POST | /api/subtasks/:id/dismiss-review | « Classer » une relecture facultative |
| PUT | /api/tasks/:id/subtasks | « Modifier » le découpage : sous-tâches à faire (titre, détail, critère de fin, ordre, ajout, annulation) ; 409 si une sous-tâche visée est partie entre-temps |
| GET | /api/tasks/:id/history | événements de la tâche (`task_events`) |
| POST | /api/epics/:id/entrust | `{sessionId}` : « Confier à une session », exécution lancée tout de suite ; avec une heure, l'élément planifié de [SPEC-AG-7] |
| GET, PATCH | /api/scheduler | plafonds et `suspended` de la machine |
| POST | /api/backlog/:sessionId/step | jeton de la session : `{action: 'done' \| 'fail', text}` |

- `PATCH /api/projects/:id` accepte `automationSettings` et `planningSettings` ; `PATCH` d'une tâche accepte `runSettings` et `automation`.
- `/ws/events` diffuse `{type:'pipeline'}` à chaque changement de file, d'analyse, de question ou d'exécution ; l'interface relit `/api/pipeline`, et aussi à chaque reconnexion.
- `cerebro-backlog --step-done "résumé"` et `--step-fail "raison"` visent la sous-tâche de la session (`CEREBRO_SESSION_ID`) ; ailleurs, refus avec un message.

## [SPEC-PL-13] Schéma

Tables nouvelles (`CREATE TABLE IF NOT EXISTS`, dans le constructeur de `CerebroDatabase` comme les autres) :
- `task_analyses` : `id`, `task_id` (→ `tasks`, cascade), `trigger` (`created`, `dependency-done`, `description-changed`, `manual`, `bulk`, `correction`), `status` (`queued`, `running`, `done`, `failed`, `interrupted`, `obsolete`), `task_version` (empreinte du texte analysé), `agent`, `model`, `effort`, `verdict`, `confidence`, `result` (JSON), `error`, `created_at`, `started_at`, `finished_at`.
- `task_subtasks` : `id`, `task_id` (cascade), `position` (unique par tâche), `title`, `detail`, `done_criterion`, `confidence`, `status` (CHECK sur les cinq statuts), `summary`, `session_id` (→ `sessions`, SET NULL), `analysis_id` (SET NULL), `review_dismissed_at` (« Classer »), `created_at`, `updated_at`.
- `task_questions` : `id`, `task_id` (cascade), `kind` (`question`, `action`, `confirm`, et `session` pour une question posée en cours de travail, [SPEC-PL-9]), `text`, `options` (JSON), `status` (`open`, `answered`, `dropped`), `answer`, `note`, `analysis_id`, `session_id` (→ `sessions`, SET NULL ; sorte `session`), `created_at`, `answered_at`, `delivered_at` (réponse tapée dans la session).
- `subtask_prerequisites` : `subtask_id` (cascade), `kind` (`question`, `subtask`), `ref` ; clé primaire sur les trois.
- `task_runs` : `id`, `task_id` (cascade), `status` (`launching`, `active`, `failed`, `to-validate`, `done`, `cancelled`), `worktree_id`, `workspace_path`, `review`, `reason`, `kept_session_id` (SET NULL), `started_at`, `updated_at`, `finished_at` ; index unique partiel sur `task_id` pour les statuts ouverts (`launching`, `active`, `failed`, `to-validate`), qui interdit deux exécutions ouvertes de la même tâche. « Relancer » remet la même exécution en `active` ; une question en cours de travail ou un tour terminé sans clôture la laisse `active`.
- `task_events` : `id`, `task_id` (cascade), `at`, `kind` (`created`, `due-date`, `dependency-added`, `dependency-refused`, `dependency-removed`, `launched`, `validated`, `note`), `text`. C'est l'« historique de la tâche » de l'inspecteur, avec les analyses, les réponses et les exécutions, qui gardent leurs tables.

Colonnes ajoutées (`addColumnIfMissing`) : `tasks.automation` (`'auto'` par défaut), `tasks.run_settings`, `tasks.validated_at`, `tasks.queue_rank`, `tasks.subtasks_edited_at`, `sessions.subtask_id` (→ `task_subtasks`, SET NULL), `projects.automation_settings` (rempli pour les lignes existantes, [SPEC-PL-11]), `projects.planning_settings`.

Tests de migration attendus (modèle : `tests/project-pin.test.mjs:36`) : une base au schéma de `master` rouverte reçoit les tables et colonnes ; ses projets ont `launch: validated`, un projet créé ensuite a `automation_settings` null ; ses tâches ont `automation = 'auto'` et aucune analyse ; rouvrir deux fois ne change rien. Base de référence : copie de la base réelle selon [SPEC-DEV-3].

## [SPEC-PL-14] Redémarrage

- Tout l'état du planificateur est en base ou dans `scheduler.json` ; la file se recalcule au démarrage.
- Exécution `launching` au démarrage : `failed`, « Lancement interrompu par un redémarrage » ; jamais relancée automatiquement.
- Exécution `active` : rattachée à la session de sa sous-tâche (`sessions.subtask_id`), qui a survécu au redémarrage comme toute session ; session disparue ou terminée sans `--step-done` → `failed` avec cette raison.
- Analyse `running` : `interrupted`, puis une nouvelle analyse en file avec le même déclencheur (choix de cette spec : une analyse ne modifie rien hors de la base, la rejouer est sans risque).
- Une réponse en attente de frappe ([SPEC-PL-9]) est gardée dans `task_questions` et tapée à la première place libre.

## [SPEC-PL-15] Machine plus ancienne

- `GET /api/pipeline` d'une machine sans planificateur répond 404 : son Pipeline affiche « Cette machine n'a pas encore le pipeline », et « Sur une autre machine » l'omet sans erreur.
- Tâches lues d'une machine plus ancienne : champs nouveaux absents lus comme leurs défauts (`automation: 'auto'`, `runSettings: null`, aucune analyse).

## [SPEC-PL-16] Hors périmètre

- Sous-tâches d'une même tâche en parallèle : le parallélisme se fait entre tâches et entre projets.
- File commune à plusieurs machines ; lancement d'une tâche d'une machine sur une autre.
- Fin automatique d'une résolution de conflit ; réintégration forcée.
- Écran Pipeline complet sur mobile.

## [SPEC-PL-17] Choix de la réalisation du lot 4

Choix de cette spec (21/12/2026), à relire à la clôture du lot ; chacun reste réversible d'un mot.

- Déclencheur ([SPEC-PL-2]) : un écouteur appelé par `createTask` et `updateTask`, enregistré par `buildServer` et non par le constructeur de la base ; un script qui écrit par `CerebroDatabase` (la base de test) n'enfile donc rien. La file est lancée par l'option `analyzer` de `buildServer`, que `startServer` renseigne ; les tests injectent un agent simulé.
- Plafond de quota de l'analyse ([SPEC-PL-2], [SPEC-PL-5]) : 90 % du compte Claude retenu, en constante jusqu'au lot 5 qui la remplace par le réglage ; les autres agents comptent pour une charge nulle jusqu'au lot 5. L'analyseur choisit le compte comme `runHeadless` le ferait (`chooseClaudeAccount`), lit sa charge dans `usageTracker.claudeLoads()` et le lui impose par l'option `claudeAccount`.
- Pas de colonne Analyse avant l'écran Pipeline (lot 5) : un échec d'analyse s'écrit dans la cellule Triage (« Analyse échouée ») et dans l'inspecteur, avec « Ré-analyser ».
- Données en lot : champ calculé `Task.triage` (verdict, confiance, état de l'analyse, questions ouvertes, sous-tâches n/m), lu avec une valeur nulle par une machine plus ancienne ; `GET /api/tasks/:id/decision`, `GET /api/task-questions?status=open` ; `task-questions` est relayé entre machines.
- « Lancer » valide seulement jusqu'au lot 5 (ni exécution ni copie avant lui) : `POST /api/tasks/:id/launch` pose `validated_at`, écrit l'événement `validated`, range la relecture demandée dans `run_settings.review` et répond `started: false` ; le bouton s'appelle « Valider » et « Valider, relecture à la fin » (« Valider quand même » quand une question est ouverte), et le lot 5 le renomme « Lancer ».
- Jusqu'au lot 5 l'analyse remplace toujours les sous-tâches à faire (le découpage modifié à la main arrive avec lui).
- « Traiter dans une session… » (libellé du bouton de la ligne et de l'inspecteur) et « Rattacher » posent `automation = 'manual'`.
- Projet en pause : l'analyse d'une tâche créée pendant la pause reste en file et l'analyseur la prend à la reprise ; « Ré-analyser » à la main reste permis.
- Ne sont pas analysées, en plus de [SPEC-PL-2] : la tâche source d'une délégation (sa copie, dans le projet cible, l'est) et la tâche de relecture d'epic créée par Cerebro.
- Une question ouverte qui ne nomme aucune sous-tâche bloque toute la tâche ; le schéma de sortie exige au moins une sous-tâche ; une sortie dont les dépendances forment un cycle est rejetée (analyse `failed`).
- Une décision plus longue que le texte d'une tâche admet est refusée avec la limite en message (comme `--note`), et la question reste ouverte.
- Message direct Slack ([SPEC-SL-3]) : un message par analyse qui pose des questions ; `task_questions.notified_at` s'écrit après l'envoi réussi et la question n'est plus annoncée ; un envoi impossible s'écrit dans l'historique de la tâche (« Le message Slack n'a pas pu être envoyé : … ») et dans le journal du serveur, sans nouvelle tentative. Le lien du message est la route `#/p/<projet>/tasks/<tâche>`. Aucune notification du navigateur pour une question de l'analyse ([SPEC-PL-3] : la cloche ne les compte pas).
- Un seul index partiel unique sur la file : une tâche déjà en file n'y entre pas deux fois ; une analyse en cours n'empêche pas la suivante (description modifiée pendant ce temps).
- Au redémarrage, une analyse `queued` repart comme une analyse `running` interrompue ([SPEC-PL-14]).
- Modèle par défaut du Découpage : l'alias `sonnet` (`DEFAULT_COMMIT_SETTINGS`), effort `high` ; la résolution de l'alias vers Sonnet 5.5 est déduite, non vérifiée.
- Interface ([SPEC-PL-10], [SPEC-DP-4]) : « Autre réponse… » ouvre une réponse libre pour une question de sorte `question` ; la carte d'une tâche que personne ne traite prend la couleur de son verdict dans la colonne Triage (« autonome » partage celle de « en cours », « humain » celle de « en attente ») ; une alerte « Analyse en cours » n'est levée que pour une tâche qui en retient d'autres ; une tâche bloquée par une dépendance garde « Bloquée » sur sa carte ; le panneau « À trancher » de l'accueil prend 2,4 parts de hauteur contre une au panneau « À traiter ».
