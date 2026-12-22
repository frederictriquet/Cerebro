# Refonte · topics

Tâche du backlog b247 : les informations reçues par les sessions (messages Slack, prompts, autres sources) ne vivent que dans le contexte de la session qui les a reçues et se perdent. Maquettes : « Topics », Accueil (« Topics actifs »), Réglages (« Topics du projet », « Topics de la machine ») (`docs/refonte/maquettes.html`).

Décisions de l'utilisateur : Cerebro collecte lui-même les informations extérieures, et c'est le code qui fait la lecture ; l'agent qui reçoit ces éléments ne fait aucune action métier, il les range seulement dans un topic ; un lot de classement toutes les 2 min avec Haiku 5.5 ; un topic proposé attend sa validation, la création seule au-dessus de 0,90 reste un réglage ; les prompts des sessions sont une source ; sources par défaut d'un nouveau topic : Slack, pipelines CI, prompts et fins de tour, et les notes de réunion une fois la fenêtre ICS élargie ; éléments « À classer » gardés 30 jours, contributions gardées tant que le topic existe ; les réponses des fils surveillés vont aussi au topic du fil.

Lot 7 du plan (`docs/refonte/PLAN.md`) ; la source « notes de réunion » attend [SPEC-AG-1] (lot 6). Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-TP-1] Vocabulaire

- Topic : sujet suivi dans le temps (« Agenda Outlook et tâches planifiées »), avec une description (ce qu'il inclut et exclut, lue à chaque classement), des mots-clés, un seuil (défaut 0,75), des sources, une synthèse et des contributions.
- Élément : une information collectée (message Slack, état final d'un pipeline, prompt, fin de tour, note de réunion, changement d'un fichier suivi, création d'une tâche liée). Rattaché à un topic, il devient une contribution ; sinon il est « À classer ».
- Topic suivi : topic dont les nouveautés sont signalées (badge du rail, indicateur « topics enrichis », « +N » de la liste). Un topic créé est suivi ; « Suivis », « Tous » (les topics actifs) et « Archivés » filtrent la liste. Nouveautés d'un topic : ses contributions arrivées depuis sa dernière consultation (`topics.seen_at`).
- Libellés des sources dans l'interface : Slack, CI, Prompts, Sessions (fins de tour), Réunions (notes), Fichiers (« Docs » dans deux lignes des maquettes), Tâches.
- Mode de rattachement, affiché dans la chronologie : par fil, par branche, session abonnée, fichier suivi, tâche liée (par règle) ; classé avec son score ; à la main.

## [SPEC-TP-2] Collecte

- Slack : les messages que `SlackWatcher` lit déjà (fils et canaux surveillés des sessions), et les fils et canaux sources d'un topic, lus par le même lecteur, le même jeton utilisateur et le même budget de 40 pages par minute. Une surveillance appartient à une session ou à un topic (`SlackWatch.topicId`, choix de cette spec : un seul lecteur, un seul budget). Le message d'un fil surveillé par une session est remis à la session et enregistré comme élément. Ce budget est `WATCH_CALLS_PER_MINUTE` (`server/slack-watches.ts:13`).
- Pipelines CI : l'état final de chaque surveillance de `server/pipeline-watches.ts` (« Run #312 réussi sur agenda-recurrence : 42 tests passent »).
- Prompts : ceux que l'utilisateur envoie par Cerebro (prompt du formulaire « Nouvelle session », champ « Envoyer un message », consigne de la vue mobile) pour tous les agents ; ceux tapés dans le terminal pour Claude, par le hook `UserPromptSubmit` (`server/hooks.ts:271`, qui ne lit aujourd'hui aucun texte de cet événement), dont l'entrée porte le texte dans son champ `prompt` (nom du champ lu dans un résumé de la documentation, à confirmer sur une entrée réelle au lot 7). Un prompt tapé dans le terminal d'un autre agent n'est pas collecté.
- Un prompt n'est collecté qu'une fois : pour Claude, le hook se déclenche aussi sur un texte envoyé par Cerebro ; ce texte est reconnu et ne donne qu'un élément.
- Seuls les prompts écrits par l'utilisateur sont collectés. Ceux que Cerebro compose ne le sont pas : message de lancement d'une sous-tâche ou d'une étape d'epic, consigne d'un modèle récurrent, message Slack injecté, réponse tapée pour une question, bloc de nouveautés d'un topic (choix de cette spec : ils répètent des textes déjà en base).
- Texte d'un élément gardé jusqu'à 4 000 caractères, comme une fin de tour ; au-delà il est coupé, avec le lien vers sa source.
- Fins de tour : dernier message de fin de tour d'une session abonnée à un topic (`TURN_MESSAGE_MAX`, 4 000 caractères).
- Notes de réunion : saisies dans Cerebro sur une réunion de l'agenda (`meeting_notes`) ; aucune source automatique.
- Fichiers suivis : un commit de la branche du dossier du projet qui touche un fichier suivi par un topic (« SPEC.md · section planification »), relevé à chaque lot.
- Tâche liée : création ou fin d'une tâche rattachée au topic.
- Les éléments sont enregistrés en base dès leur collecte (`topic_items`), avant tout classement. Aucune lecture n'est faite par un agent.
- La collecte ne dépend d'aucun topic existant : elle commence avec le lot 7, et les propositions naissent des éléments « À classer ».

Choix de cette spec (22/12/2026, lot 7 étape 2), pour ce que le code observe :

- Slack : la surveillance d'un topic est une `SlackWatch` avec `topicId` et sans session (`sessionId` vide), rangée sous `topic:<id>` dans `slack-state.json`. Elle n'expire pas, disparaît avec son topic, ne compte pas dans les 50 surveillances d'une session et n'est pas dans la liste de l'interface des sessions. Un message lu pour elle n'est remis à aucune session. Un message lu pour une session est aussi enregistré : un fil que personne ne suit attend un lot. Un message est enregistré une fois (clé `canal:ts`), quel que soit le nombre de surveillances qui le lisent, et rattaché au plus ancien topic actif qui suit son fil.
- Pipelines : l'élément a pour référence l'identifiant de la surveillance terminée, pour texte celui que la session reçoit, pour date la fin. Les branches viennent de `pipeline.ref` (GitLab), de `head_branch` (run GitHub), de `source_branch` (merge request) et de `head.ref` (pull request). Un topic d'un autre projet que celui de la session ne prend pas le pipeline ; un topic sans projet le peut. La règle « pipeline d'une branche liée » s'éteint avec le réglage `ruleBranch` : l'élément attend alors un lot.
- Fins de tour : un élément par topic actif auquel la session est abonnée, rattaché d'office (mode `session`), quelles que soient les sources que le topic accepte d'un lot. Un message vide n'en produit pas.
- Tâches : seule la fin d'une tâche liée est collectée à l'écoute des changements ; une tâche sans topic n'est pas gardée. La création est la contribution « Tâche liée », enregistrée au moment du lien (`taskLinked`, appelé par la route qui lie la tâche). Une tâche rouverte puis terminée de nouveau compte deux fois.
- Notes de réunion : un élément par note, de texte « titre, ligne, texte ». Enregistrer la note de nouveau remplace le texte de l'élément et compte comme une nouvelle contribution du topic qui le porte, pour que la synthèse suivante le relise.
- Fichiers suivis : le journal git du dossier du projet est lu à chaque lot depuis la dernière lecture moins un jour (les commits qui arrivent par un pull portent une date plus ancienne), et jamais avant le moment où le topic a suivi le fichier (`topic_sources.created_at`) : les commits d'avant le suivi n'entrent pas. Un commit lu deux fois est enregistré une fois (clé `sha:fichier`) ; un commit qui touche deux fichiers suivis donne deux éléments. Un topic sans projet n'a pas de dossier : ses fichiers ne sont pas lus. Un dossier qui n'est pas un dépôt git est une erreur gardée pour « Collecte et classement », les autres projets sont lus.
- Prompts : pour Claude, le hook `UserPromptSubmit` (champ `prompt`) est la seule voie. Un texte que Cerebro tape lui-même (`typeIntoSession`) ou passe en premier prompt d'un lancement automatisé (`rememberDefaults: false`) est retenu dix minutes (au plus cent par session) et n'est pas collecté quand le hook le rapporte, une seule fois. Pour les autres agents : le prompt du formulaire « Nouvelle session » à la création de la session ; le champ « Envoyer un message » et la consigne mobile par l'indicateur `prompt: true` de `POST /api/sessions/:id/input` et du message `input` du WebSocket du terminal (ce que le terminal envoie touche par touche n'est jamais collecté). Le prompt du formulaire pour Claude n'est pas collecté au lancement : son hook le rapporte si Claude le déclenche pour un prompt passé en argument, ce que l'essai réel de l'étape 9 établit.

## [SPEC-TP-3] Rattachement par règle et classement par lots

- Par règle, sans modèle : réponse dans un fil source du topic, pipeline d'une branche liée, fin de tour d'une session abonnée, commit sur un fichier suivi, tâche liée. Un élément rattaché par règle n'entre pas dans un lot.
- Les autres éléments attendent le lot suivant : un lot toutes les 2 min (Réglages › Machine › Topics de la machine › Lots), avec l'agent et le modèle du réglage (défaut claude, Haiku 5.5), par `runHeadless` en accès `none`, sans historique : la base de Cerebro garde topics, descriptions et rattachements.
- Entrée d'un lot : les éléments en attente (au plus 50, les plus anciens d'abord) et la liste des topics actifs (titre, description, mots-clés). Un élément d'un projet se compare aux topics de ce projet et aux topics sans projet ; un élément sans projet (note de réunion, canal Slack d'un topic sans projet) à tous les topics actifs (choix de cette spec). Sortie validée par schéma : pour chaque élément, le topic et son score, ou aucun ; les propositions de topic.
- Score sous le seuil du topic : l'élément reste « À classer », avec le topic le plus proche et son score.
- Proposition de topic : seulement à partir de 3 éléments venant de 2 fils ou sources (réglage « dès 3 éléments venant de 2 fils ou sources »). Elle attend la décision de l'utilisateur dans « À classer » : Créer, Rattacher à…, Ignorer. Réglage « créer seule ≥ 0,90 » : décoché par défaut.
- Notification d'une proposition, comme pour une question de l'analyse ([SPEC-PL-3]) : message direct Slack ([SPEC-SL-3]) et onglet « À traiter » de la vue mobile ([SPEC-UI-13]), sans notification du navigateur (choix de cette spec, 21/12/2026) ; « À trancher » du Pipeline ne la reçoit pas. Dans le rail, le badge Topics suit les maquettes et compte les topics suivis enrichis ; une proposition ouverte se lit sur la ligne « À classer » de l'écran et du panneau « Topics actifs » de l'accueil.
- Élément « À classer » : « Rattacher à… » (topic choisi par recherche), « Créer un topic » à partir de cet élément, « Ignorer » (l'élément est supprimé).
- Au plafond de quota de la machine, les lots attendent sans rien perdre. Un lot en échec laisse ses éléments en attente et note l'erreur dans « Collecte et classement ».

## [SPEC-TP-4] Synthèse

- À chaque passage du minuteur des lots (2 min), après le classement, un topic qui a reçu des contributions depuis sa dernière synthèse, par règle ou par classement, est mis à jour par un seul appel headless sans outil (même agent et même modèle que les lots) : ancienne synthèse plus nouvelles contributions → nouvelle synthèse. Un rattachement par règle ne déclenche donc pas d'appel à lui seul.
- Contenu : texte qui cite ses décisions (D1, D2…), décisions numérotées (date, énoncé, source), questions ouvertes, faits, actions suggérées (« Créer la tâche … », « Abonner la session … »). Chaque décision et chaque fait cite les éléments dont il vient : la chronologie affiche ce lien (« → D5 », « fait : flux ICS »). Chaque version est gardée avec ce qu'elle ajoute (« Versions de la synthèse » : date, ajouts, nombre de contributions).
- Une action suggérée ne s'exécute que par un clic de l'utilisateur : l'agent ne fait aucune action métier.

## [SPEC-TP-5] Sessions abonnées

- Une session s'abonne depuis le topic (« Injecter dans une session… », « Abonner ») ou d'office quand elle est lancée pour une tâche liée au topic (choix de cette spec : la tâche y puise son contexte).
- À l'abonnement, la session reçoit la synthèse entière (pour une session lancée par la file, dans son message de lancement, [SPEC-PL-7]) ; ensuite, au début de chaque tour, les nouveautés depuis son dernier tour, en bloc ajouté avant le message : `[Topic « … » · nouveautés depuis ton dernier tour]`, une ligne par décision ou fait nouveau, puis « Synthèse complète : cerebro-topic show <slug> ». Le bloc est composé par le code à partir des ajouts des versions de la synthèse que la session n'a pas reçues (`topic_syntheses.added`, `topic_subscriptions.last_version`), sans appel à un agent.
- Claude : le bloc passe par la réponse du hook `UserPromptSubmit` : sur une sortie de code 0, `{"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": "…"}}` ajoute ce texte au contexte du tour, sans l'afficher dans la conversation ; une sortie vide ne change rien (documentation de Claude Code, https://code.claude.com/docs/en/hooks, relue le 20/12/2026). Lu mot pour mot dans ses sections « Exit code output », « Add context for Claude », « JSON output » et « Timeouts » : pour `UserPromptSubmit`, la sortie standard en texte brut d'un hook sorti en code 0 est ajoutée au contexte ; `additionalContext` est placé dans un rappel système à côté du prompt et n'apparaît pas comme message dans l'interface ; `additionalContext` et la sortie brute sont plafonnés à 10 000 caractères, et au-delà Claude Code les remplace par un chemin de fichier et un aperçu des 2 000 premiers caractères, sans demander à Claude de lire le fichier ; le délai par défaut de cet événement est de 30 s, réglable par le champ `timeout`. Lu seulement dans un résumé de la page : l'exemple JSON propre à `UserPromptSubmit`. Un essai au lot 7 le confirme ; si cette forme n'est pas acceptée, le relais écrit le bloc en texte brut sur sa sortie. Le bloc reste sous 8 000 caractères et renvoie le surplus à `cerebro-topic show`. Aucun autre champ de la réponse du hook n'est utilisé. Le relais `bin/cerebro-hook.mjs` n'écrit rien aujourd'hui (envoi sans lecture de la réponse, délai de 2 s) : pour cet événement, il écrit sur sa sortie la réponse du serveur quand elle contient `hookSpecificOutput`, et rien en cas d'échec ou de délai dépassé. Autres agents : le bloc précède le prochain message que Cerebro tape dans la session. Pour Claude, le bloc ne passe que par le hook, jamais par les deux voies.
- `cerebro-topic list` et `cerebro-topic show <slug>` (via `cerebro-client.mjs`, jeton de la session) donnent la liste et la synthèse.
- Désabonnement depuis le topic ou la session ; une session supprimée perd ses abonnements.

## [SPEC-TP-6] Conservation et archivage

- Éléments « À classer » : supprimés après 30 jours (réglage du projet). Contributions : gardées tant que le topic existe ; supprimer un topic supprime ses contributions et ses versions.
- Topic sans contribution depuis 30 jours : archivé (réglage de la machine), toujours consultable, ses sources arrêtées.
- Fusion (« Topics voisins › proposer une fusion ») : contributions, sources et abonnements passent au topic choisi ; l'autre est archivé avec un lien vers lui.

## [SPEC-TP-7] Écran Topics

- Liste : recherche, Suivis, Tous, Archivés, « Nouveau » ; par topic : titre, nouveautés (« +2 »), contributions par source, projet, dernière contribution. Ouvrir un topic le marque consulté ; « Suivre » et « Ne plus suivre » dans son en-tête.
- « À classer » (« gardés 30 j ») : topic proposé (Créer, Rattacher à…, Ignorer), éléments avec le topic le plus proche et son score, et leurs actions ([SPEC-TP-3]).
- « Collecte et classement » : sources actives, derniers lots (« 5 éléments : 3 par règle, 2 classés »), prochain lot, file d'attente, modèle ; « Suivre un fil Slack » (permalien collé, lu par `parseSlackPermalink`, rattaché comme source du topic choisi).
- Détail : en-tête (titre, projet, sessions abonnées, Injecter dans une session…, Créer une tâche, Résumer sur Slack) ; synthèse et date de mise à jour ; contributions par source ; Décisions ; Questions ouvertes (Poser sur Slack, Créer une tâche) ; Faits ; Actions suggérées ; Versions de la synthèse ; Chronologie filtrée (Tout, Slack, CI, Prompts, Réunions, Sessions).
- Inspecteur, onglets Liens, Alimentation, Historique : ce que reçoit une session à chaque tour, sessions abonnées, tâches liées, fils Slack et réunions, sources, description, mots-clés, seuil, rétention, topics voisins, fichiers liés.
- « Résumer sur Slack » et « Poser sur Slack » envoient un message direct à l'utilisateur (choix de cette spec : rien n'est publié dans un canal sans qu'il le fasse lui-même).
- Accueil : panneau « Topics actifs » ; session : onglet Topics de l'inspecteur.

## [SPEC-TP-8] Réglages

- Projet › Topics du projet : sources par défaut d'un nouveau topic (Slack, pipelines CI, prompts, fins de tour cochés ; notes de réunion cochées une fois [SPEC-AG-1] livré), seuil (0,75), rétention « À classer » (30 j), injection des nouveautés au début du tour des sessions abonnées (cochée).
- Machine › Topics de la machine : collecte Slack au rythme de la carte Slack, pipelines suivis toutes les 30 s ; règles de rattachement (réponse dans un fil rattaché, pipeline d'une branche liée) ; lots (2 min) ; agent et modèle (claude, Haiku 5.5) ; création (proposer, ou créer seule ≥ 0,90, dès 3 éléments venant de 2 fils ou sources) ; archivage (30 j sans contribution).

## [SPEC-TP-9] Routes, événements

| Méthode | Route | Rôle |
|---|---|---|
| GET, POST | /api/topics | liste, création |
| GET, PATCH, DELETE | /api/topics/:id | détail, édition (description, mots-clés, seuil, sources, suivi), suppression |
| POST | /api/topics/:id/merge | `{into}` |
| GET | /api/topics/:id/items | chronologie paginée |
| GET | /api/topic-items?unclassified=1 | « À classer » |
| POST | /api/topic-items/:id/attach | `{topicId}` : rattacher à la main |
| DELETE | /api/topic-items/:id | « Ignorer » un élément à classer |
| POST | /api/topics/:id/seen | marque le topic consulté |
| POST | /api/topic-proposals/:id/{create,attach,ignore} | décision sur une proposition |
| POST, DELETE | /api/topics/:id/subscriptions | `{sessionId}` |
| GET | /api/topic-session/:sessionId | jeton de la session : topics abonnés et synthèses, pour `cerebro-topic` |
| GET, POST | /api/meetings/notes | lecture par `eventKey` ; écriture `{eventKey, title, start, text}` |

- `/ws/events` diffuse `{type:'topics'}` à chaque nouvel élément, lot, synthèse ou décision.
- Choix de cette spec (22/12/2026, lot 7 étape 3), routes livrées à l'étape 3 : `/api/topics*`, `/api/topic-items*` et `/api/meetings/notes`. Les routes `topic-proposals` viennent avec les lots (étape 4), `subscriptions` et `topic-session` avec la livraison aux sessions (étape 6). Les préfixes `topics`, `topic-items`, `topic-proposals` et `meetings/notes` sont relayés vers une autre machine ; `topic-session`, que seule une session lit, ne l'est pas.
- `GET /api/topics?status=active|archived|all` (défaut `active`) rend `{topics, unclassified}` : chaque topic porte ses champs, `items` (contributions), `unseen` (contributions arrivées après `seen_at`, au sens strict, la date d'arrivée dans le topic faisant foi) et `subscribers` (identifiants des sessions abonnées, la plus ancienne d'abord) ; `unclassified` compte les éléments « À classer ». L'ordre est celui de la dernière contribution.
- `POST /api/topics` : `title` seul est obligatoire ; `description`, `keywords`, `projectId`, `threshold`, `accepts`, `followed` et `sources` (`[{kind, ref}]`) sont facultatifs, un champ inconnu est refusé. Le seuil et les sources acceptées d'un topic créé dans un projet sont ceux des réglages du projet [SPEC-TP-8], sauf s'il les donne. Une source Slack est un canal (`C0123ABC`) ou un fil (`C0123ABC:1700000000.000100`) ; un fichier suivi est un chemin relatif au dossier du projet, donc un topic sans projet n'en suit pas ; une tâche doit exister. Réponse 201 avec le topic ; si une source ne peut pas être suivie (Slack absent ou illisible), rien n'est créé.
- `PATCH /api/topics/:id` prend les mêmes champs et `status` (`active` ou `archived`) ; `sources` est la liste complète que le topic doit suivre : les absentes sont arrêtées, les nouvelles suivies. Lier une tâche est une contribution du topic ([SPEC-TP-2]). Archiver arrête les surveillances Slack du topic, le réactiver les rétablit ; une surveillance part de l'instant où elle est demandée, jamais d'avant. Un topic qui suit un fichier garde son projet.
- `DELETE /api/topics/:id` arrête ses surveillances et supprime ses contributions (204).
- `POST /api/topics/:id/merge` `{into}` : refusé (409) vers soi-même ou vers un topic archivé. Les contributions, les sources et les abonnements passent au topic reçu ; une session déjà abonnée garde sa version, une session qui arrive repart de la synthèse telle qu'elle est. L'ancien topic est archivé avec `merged_into`.
- `GET /api/topics/:id/items?limit=&before=&source=` : chronologie, la plus récente d'abord, 50 éléments par page par défaut, 200 au plus. `next` est la valeur de `before` de la page suivante (la date de l'événement et la position du dernier élément), absent (`null`) à la dernière page : deux éléments de la même seconde ne sont ni répétés ni sautés.
- `POST /api/topic-items/:id/attach` `{topicId}` rattache à la main (mode `manual`) ; 409 si l'élément a déjà un topic ou si le topic est archivé. `DELETE /api/topic-items/:id` n'ignore qu'un élément « À classer » (409 sinon : une contribution se retire en supprimant le topic).
- `GET /api/meetings/notes?eventKey=` rend `{note}` (404 sans note) ; `POST` écrit ou remplace la note d'une réunion et rend `{note, topicId}`, `topicId` étant le topic qui l'a reçue par règle ([SPEC-TP-2]).
- Au démarrage, les surveillances Slack de tous les topics sont remises à ce que disent leurs sources (fichier d'état perdu, Slack configuré depuis, topic archivé pendant l'arrêt) ; un topic dont la surveillance échoue est signalé et les autres suivent.
- `POST /api/sessions/:id/input` et le message `input` du WebSocket `/ws/term/:id` acceptent `prompt: true` : le texte est alors un message de l'utilisateur à collecter pour les agents autres que Claude ([SPEC-TP-2]).

## [SPEC-TP-10] Schéma

- `topics` : `id`, `slug` (unique), `project_id` (SET NULL), `title`, `description`, `keywords` (JSON), `threshold`, `status` (`active`, `archived`), `followed` (1 par défaut), `seen_at`, `merged_into`, `synthesis` (JSON courant), `synthesis_version`, `accepts` (JSON : les sources dont un lot peut rattacher un élément à ce topic, par défaut celles du projet ; choix de cette spec, 22/12/2026 : les sources par défaut d'un nouveau topic de [SPEC-TP-8] n'avaient pas de colonne), `created_at`, `updated_at`, `last_contribution_at` (arrivée de la dernière contribution).
- `topic_sources` : `topic_id` (cascade), `kind` (`slack`, `branch`, `file`, `task`, `meeting`), `ref`, `created_at` (quand le topic a commencé à suivre cette source, 0 si inconnu ; ajouté le 22/12/2026) ; clé primaire sur les trois premiers.
- `topic_items` : `id`, `source` (`slack`, `ci`, `prompt`, `turn`, `meeting`, `file`, `task`), `source_ref`, `project_id`, `session_id`, `author`, `text`, `url`, `occurred_at`, `collected_at`, `topic_id` (cascade ; null : à classer), `attach_mode` (`thread`, `branch`, `session`, `file`, `task`, `meeting` par règle ; `classified`, `manual`), `attached_at` (arrivée dans le topic : c'est elle qui fait la nouveauté, un élément classé trois lots après sa collecte est une nouveauté du jour), `score`, `nearest_topic_id`, `nearest_score`, `lot_id` ; index sur `(topic_id, occurred_at)` et sur les éléments en attente (sans topic ni lot ; un élément avec `lot_id` a été essayé par un lot, sans topic, et reste « À classer »). Index unique partiel sur `(source, source_ref)` quand `source_ref` existe : un élément lu deux fois (fil surveillé à la fois par une session et par un topic, relecture après un redémarrage, remise de fin de pipeline rejouée) n'est enregistré qu'une fois, la première copie gardée (choix de cette spec, 22/12/2026).
- `topic_proposals` : `id`, `project_id` (SET NULL ; projet commun de ses éléments, vide sinon : il fixe les réglages Slack de sa notification, [SPEC-SL-3]), `title`, `description`, `item_ids` (JSON), `score`, `status` (`open`, `created`, `attached`, `ignored`), `created_at`, `notified_at` (message direct envoyé, une fois par proposition, comme `task_questions.notified_at`).
- `topic_syntheses` : `topic_id` (cascade), `version`, `content` (JSON), `added` (JSON : décisions et faits ajoutés par cette version), `contributions`, `created_at`.
- `topic_subscriptions` : `topic_id` (cascade), `session_id` (cascade), `last_version`, `created_at`.
- `topic_lots` : `id` (entier croissant, le « lot n° » de l'écran), `started_at`, `finished_at`, `items`, `by_rule` (rattachés par règle depuis le lot précédent), `classified`, `unclassified`, `proposals`, `error`.
- `meeting_notes` : `id`, `event_key` (unique : une note par réunion), `title`, `start` (millisecondes), `text`, `created_at`, `updated_at`.
- `projects.topic_settings` (JSON, absent : les défauts de [SPEC-TP-8]) ; `<DATA_DIR>/topics.json` pour les réglages de la machine, relu à chaque changement du fichier, illisible : défauts et cause affichée.
- `slack-state.json` : `SlackWatch.topicId` facultatif, lu comme absent dans un ancien fichier, et `SlackWatch.sessionId`, aujourd'hui obligatoire (`server/slack-state.ts:315`), vide pour une surveillance de topic ; une surveillance de topic n'expire pas et ne compte pas dans `MAX_WATCHES_PER_SESSION`.
- Tests de migration : base au schéma de `master` rouverte → tables présentes et vides ; rouvrir deux fois ne change rien.

## [SPEC-TP-11] Redémarrage, machine plus ancienne, hors périmètre

- Redémarrage : un lot en cours est noté interrompu et ses éléments repassent en attente (classer de nouveau est sans effet hors de la base) ; une synthèse en cours est refaite au lot suivant ; les curseurs de lecture Slack et l'état des pipelines sont déjà persistés.
- Machine plus ancienne : `GET /api/topics` en 404 → « Topics indisponibles sur cette machine » ; `cerebro-topic` répond de même dans une session de cette machine.
- Hors périmètre : courriels, Teams et autres sources ; transcription de réunions ; topics partagés entre machines ; publication dans un canal Slack.
