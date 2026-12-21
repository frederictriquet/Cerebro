# Refonte · outillage : instance de test, migrations, fusion

Cadre fixé par l'utilisateur le 20/12/2026 : aucune modification du code principal de Cerebro (`master`, `~/Code/Cerebro`) pendant le développement ; un seul worktree où tout est codé progressivement ; deux instances de Cerebro en même temps, sur des ports différents ; tester chaque fonction sans risquer une migration de base incorrecte.

Lot 0 du plan (`docs/refonte/PLAN.md`) : il précède tout autre lot. Un point marqué « choix de cette spec » a été tranché en écrivant la spec et reste réversible.

## [SPEC-DEV-1] Worktree et branche

- Worktree `~/Code/Cerebro-refonte`, branche `refonte`, créé depuis `master` (56855f7) le 20/12/2026. Tout le code de la refonte y est écrit et commité (Conventional Commits, messages en anglais) ; rien n'est poussé sans demande de l'utilisateur.
- `~/Code/Cerebro` reste sur `master` et fait tourner l'instance principale (`npm run dev`, port 4317, Vite 5173, données `~/.cerebro`). `scripts/dev.mjs` y relance le serveur à chaque sauvegarde dans `server/`, `shared/` ou `bin/` et ouvre la base réelle : aucun fichier de ce dossier n'est modifié pendant la refonte.
- Si `master` avance malgré tout (correctif urgent), il est fusionné dans `refonte` (`git merge master`), jamais rebasé.
- Le worktree a ses propres `node_modules` (`npm ci` au lot 0) : un changement de dépendance de la refonte ne touche pas l'instance principale. Son `web/dist` n'est servi que par l'instance de test ; le téléphone continue de servir celui de `~/Code/Cerebro`.
- `graphify` n'est pas dans le PATH (relevé le 20/12/2026) : la règle « graphify update . » du CLAUDE.md s'applique quand il est installé.
- L'instance principale voit ce worktree comme une copie externe du projet Cerebro (découverte Git, `managed: false`) : elle l'affiche dans « Copies de travail » sans action possible, et son nettoyage automatique ne vise que les copies qu'elle a créées (`server/worktrees.ts:2258`, refus « Worktree externe » de `server/worktree-routes.ts:84`).

## [SPEC-DEV-2] Sessions de développement depuis l'instance principale

- L'instance principale reçoit un projet « Cerebro refonte » dont le dossier est `~/Code/Cerebro-refonte`, en « Dossier du projet » (`shared`) et sans push automatique. Les sessions de développement s'ouvrent dans ce projet : elles travaillent dans le worktree, sur la branche `refonte`.
- Ces sessions reçoivent `CEREBRO_URL` de l'instance principale et les outils de `~/Code/Cerebro/bin` en tête du `PATH` (`server/sessions.ts:236-246`) : `cerebro-backlog`, `cerebro-notify` et `cerebro-tasks` y visent le backlog du projet « Cerebro refonte » de la base réelle. Le backlog de la refonte vit donc dans l'instance principale.
- Créer ce projet est une action de l'utilisateur dans l'instance principale (formulaire « + Projet ») : elle écrit dans la base réelle, sans toucher au code.

## [SPEC-DEV-3] Répétition hors ligne sur une copie de la base réelle

- Copie cohérente pendant que l'instance principale tourne : `sqlite3 -readonly ~/.cerebro/cerebro.db ".backup <dossier temporaire>/cerebro.db"` (commande déjà documentée dans `scripts/council-blindspots.mjs:16`).
- `scripts/refonte-rehearse.mjs <copie>` (lot 0) : compte les lignes de chaque table, ouvre la copie avec le `CerebroDatabase` du worktree (ouvrir la base exécute toutes les migrations et semis du constructeur, `server/db.ts:490-725`), puis vérifie `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, les comptes de lignes (aucune ligne perdue), les invariants propres à chaque lot (exemple : projets existants en « après ma validation », aucune tâche lancée), une seconde ouverture sans changement, et compare le schéma obtenu à celui d'une base neuve créée par le même code : tables, colonnes, clés étrangères, contraintes CHECK, index, déclencheurs. Ordre des colonnes et texte SQL différents sont signalés pour information.
- Constat du 20/12/2026 : base neuve de `master` et base réelle ont les mêmes 27 tables, 16 index, 3 déclencheurs, colonnes, clés étrangères et CHECK ; l'ordre des colonnes diffère dans `projects`, `sessions` et `tasks`, et le texte SQL dans ces trois tables et `session_tasks`. `rebuildSessions` (`server/db.ts:901-925`) réécrit le texte SQL de `sessions` par remplacement de chaîne : toute migration de ce genre se répète sur la copie de la base réelle, pas seulement sur une base neuve.
- Le serveur ne démarre jamais sur cette copie : ses projets pointent vers les vrais dossiers, et ses tâches de fond (push automatique, nettoyage des copies, planificateur) agiraient sur eux.
- Répétition exigée à chaque lot qui change le schéma, et juste avant la fusion, sur une copie de la base de chaque machine qui sera mise à jour ([SPEC-DEV-7]).

## [SPEC-DEV-4] Tests de migration

- Chaque changement de schéma ajoute un test dans `tests/` sur le modèle de `tests/project-pin.test.mjs:36` : construire l'ancien schéma, rouvrir avec `new CerebroDatabase(path)`, vérifier tables, colonnes, valeurs remplies et idempotence.
- Ancien schéma : deux gabarits sans données, produits au lot 0 et versionnés dans `tests/fixtures/` : celui d'une base neuve de `master` (`git archive master` dans un dossier temporaire, base créée par ce code) et celui de la base réelle (`sqlite3 -readonly ~/.cerebro/cerebro.db .schema`, structure seule). Le second couvre l'ordre des colonnes et le texte SQL réels.
- Les tests ouvrent leurs bases dans un dossier temporaire avec `CEREBRO_DATA_DIR` (47 fichiers de test le font déjà) et écoutent sur le port 0 : ils ne gênent aucune des deux instances (relevé par recherche dans `tests/`, non exécuté).

## [SPEC-DEV-5] Instance de test

- `npm run dev:refonte` (`scripts/refonte-dev.mjs`, lot 0) lance `scripts/dev.mjs` du worktree avec `CEREBRO_DATA_DIR=~/.cerebro-refonte`, `CEREBRO_PORT=4318` et `CEREBRO_VITE_PORT=5174`. Il pose aussi `CEREBRO_SKIP_AGENT_HOOKS=1` (ci-dessous). Il refuse de démarrer si le dossier de données est `~/.cerebro`, si le port vaut 4317 ou si le dossier contient un `remotes.json`.
- L'instance de test est celle de l'utilisateur : elle reste lancée pendant tout le développement, pour qu'il essaie le code en cours à `http://127.0.0.1:5174` (demande du 20/12/2026 : tester au fil de l'eau). Une session de développement n'y lance, n'y arrête et n'y écrit rien (base, `env`, sessions inventées) ; ses captures et ses contrôles passent par une instance jetable, lancée avec `--data-dir`, `--port` et `--vite-port` sur un dossier de son scratchpad et d'autres ports.
- Port de Vite réglable (lot 0) : `CEREBRO_VITE_PORT` (défaut 5173) lu par `server/ports.ts` ; `web/vite.config.ts` et la liste des origines admises (`server/origin.ts:43`) le reprennent par `VITE_DEV_PORT`.
- Rechargement de la page (lot 5, 21/12/2026) : quand `CEREBRO_VITE_PORT` est défini, donc pour `dev:refonte` et pour une instance jetable, `web/vite-full-reload.ts` annule la mise à jour à chaud et recharge la page entière, une seule fois pour les changements qui arrivent à moins de 150 ms les uns des autres. Un dépôt de plusieurs dizaines de fichiers laisse des composants sur l'ancien module d'un contexte (« Store manquant », « useTodos doit être appelé sous TodosProvider ») que `import.meta.hot.accept` du seul `store.tsx` ne rattrape pas. Reproduit avant sur une instance jetable (douze modules qui gagnent un export, trois essais : aucun rechargement, 6 erreurs de console chaque fois, écran d'erreur vu deux fois), constaté disparu après (un rechargement, aucune erreur, aucun écran d'erreur). Le développement de `master` ne définit pas la variable et garde la mise à jour à chaud.
- Hooks de Grok et de Gemini : chaque serveur réécrit à son démarrage `~/.grok/hooks/cerebro.json` et `~/.gemini/config/plugins/cerebro/` avec le chemin de son propre relais (`installGrokHook`, `installGeminiHook`, `server/index.ts:141-142` ; `HOOK_SCRIPT`, `server/config.ts:43`). Ces fichiers sont communs à toute la machine : l'instance de test y écrirait le relais du worktree, que les sessions Grok et Gemini de l'instance principale exécuteraient alors, et qui disparaîtrait avec le worktree. `dev:refonte` pose donc `CEREBRO_SKIP_AGENT_HOOKS=1`, et `buildServer` saute ces deux installations quand la variable est définie (lot 0). Les sessions Grok et Gemini de l'instance de test passent alors par le relais de l'instance principale, qui joint le serveur de la session par `CEREBRO_URL`. Claude et Codex reçoivent leur relais à chaque lancement (`--settings`, `server/agents.ts:217` ; `notify=`, `server/agents.ts:160`) : rien de commun. Les tests ne sont pas concernés : les 47 fichiers qui construisent le serveur déplacent le dossier personnel dans un dossier temporaire (`process.env.HOME`, ou `os.homedir` simulé), relevé le 20/12/2026 ; un nouveau test qui construit le serveur fait de même.
- Les autres fichiers du dossier personnel que l'instance de test peut écrire ne font qu'ajouter des entrées : dossiers de confiance des dépôts jetables (`server/folder-trust.ts` : `.claude.json` du compte de la session, `~/.grok/trusted_folders.toml`). « Màj auto » des CLI reste décoché dans l'instance de test (`<DATA_DIR>/updates.json`, vide dans une base neuve) : deux instances ne lancent pas la même mise à jour. À son démarrage puis chaque heure, l'instance de test interroge les CLI installés pour connaître leurs modèles, comme l'instance principale (`server/catalog.ts`) ; ces CLI tiennent alors à jour leurs propres fichiers de cache, ce qui est accepté (choix de cette spec : sans catalogue, les choix de modèle de l'instance de test ne ressembleraient pas à ceux de l'instance principale).
- `CEREBRO_DATA_DIR` se donne dans l'environnement du processus, jamais dans `~/.cerebro/env` : ce fichier est lu avant le calcul du dossier de données (`server/config.ts:10-11`).
- `~/.cerebro-refonte/env` est écrit par la création de la base de test : sans jeton Slack (deux instances avec le même bot posteraient chacune les alertes et liraient les mêmes fils), avec seulement `CEREBRO_CALENDAR_ICS_URL` repris de `~/.cerebro/env`, en lecture seule.
- Base de test reconstruite, jamais mise à jour en place : `scripts/refonte-test-base.mjs` (lot 0) supprime `~/.cerebro-refonte` après confirmation, crée une base neuve avec le code du worktree, puis des projets de test pointant vers des dépôts jetables (`~/.cerebro-refonte/repos/`), des tâches, epics et dépendances qui reprennent la structure des maquettes sous des noms inventés. Elle se relance à chaque changement de `server/db.ts`.
- `scripts/refonte-test-base.mjs --add-sessions` ajoute à une base existante les données d'exemple que le serveur ne crée pas seul : sessions inventées, sous-tâches, rapport de review, exécutions d'epic, surveillances de pipelines. Le serveur de développement redémarre à chaque changement sous `server/`, `shared/` et `bin/` (`scripts/dev.mjs`) et termine alors toute session sans processus : l'option se relance après chaque redémarrage, ce que fait la session qui tient l'instance de l'utilisateur. Les surveillances de pipelines terminées s'écrivent dans `pipeline-watches.json`, que le serveur ne lit qu'à son démarrage : elles apparaissent au redémarrage qui suit leur écriture. Aucune de ces données ne lance une vraie session par un bouton de relecture : l'exécution d'epic en attente de validation porte sur la dernière tâche ouverte de son epic, et « Valider l'étape et poursuivre » la termine sans rien lancer.
- `scripts/refonte-test-base.mjs --add-analyses [--data-dir <dossier>]` (lot 4) ajoute à une base existante, sans la reconstruire, des analyses inventées sur les tâches du scénario `ANALYSIS_SCENARIO` : sous-tâches, questions ouvertes, décisions déjà prises et historique. Il règle « Découpage » des projets d'exemple sur le modèle le moins cher et l'effort le plus bas, remplace ce qu'un appel précédent a écrit et n'écrit que des analyses terminées : aucune n'est en file ni en cours, l'instance n'appelle donc aucun agent (contrôlé avant l'écriture).
- La base de test grandit avec les lots : chaque lot y ajoute, dans ce script, les données et les états que ses vérifications demandent (carte des dépendances au lot 3, analyses et questions au lot 4, plafonds bas d'une session simultanée au lot 5, qui crée ce réglage, éléments planifiés au lot 6, topics au lot 7). Aucun nom réel de projet, de personne ou de canal n'y entre.
- L'instance de test ne contient aucun projet pointant vers un dossier réel (choix de cette spec : ses tâches de fond et son planificateur agiraient sur ces dossiers). Les comptes Claude (`~/.claude-accounts`) sont partagés : ses sessions consomment le quota réel.
- Les deux interfaces ont des origines distinctes (ports 5173 et 5174) : leurs préférences de navigateur ne se mélangent pas.

## [SPEC-DEV-6] Vérifications par lot

- Dans le worktree : `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm test` ; tests de migration du lot ; répétition sur une copie fraîche de la base réelle si le schéma change.
- Sur l'instance de test : les vérifications du lot listées dans PLAN.md ; pour un lot d'interface, rendu à 1440 × 900 et 1920 × 1080 comparé aux maquettes.
- SPEC.md du worktree mis à jour dans le même commit que le code ([SPEC-DEV-8]).
- `npm test` n'est pas vert sur `master` sur le MacBook (56855f7, relevé le 20/12/2026 avec un dossier personnel et un dossier temporaire jetables) : 894 tests, 13 en échec, les mêmes titres sur `refonte` à la fin du lot 0. Sept dépendent de Linux d'après le code (`/proc`, chemin sous `/tmp`, message du trousseau) ; la cause des six autres n'est pas établie. `tests/advisor.test.mjs` échoue en plus une fois sur six au nettoyage de son dossier temporaire (`ENOTEMPTY` sur `.grok`), sur `master` comme sur `refonte`. Un second test échoue au hasard sur `master` : « permissions Git does not track do not block the copy, an executable bit still counts as a change » (`tests/provenance.test.mjs`), 16 échecs sur 300 lancements du test seul (56855f7, relevé le 21/12/2026). `projectState` lisait l'index avant un `git diff` qui le réécrit quand un fichier suivi a seulement changé de date de modification, puis `assertProjectUnchanged` comparait les deux lectures et refusait la copie (« Le projet a changé pendant son isolation »). Le commit 857dcdb de `refonte` corrige ce défaut : sur `refonte`, un échec de ce titre depuis ce commit est une régression. Un troisième titre a échoué une fois sur `refonte`, pendant le lot 2 (21/12/2026, un `npm test` complet avec un dossier personnel et un dossier temporaire jetables) : « npm run dev copie la base avant le premier démarrage et avant chaque redémarrage dû à server/ ou shared/ » (`tests/db-backup.test.mjs`, attendu `stop 3`, obtenu `start 3`). Il passe six fois sur six lancé seul, et le fichier existe sur `master` (4047476) : l'échec est hérité. Cause non établie, non étudiée tant qu'il ne revient pas.
- Un lot est accepté quand ses propres tests passent et qu'aucun titre en échec ne s'ajoute à cette liste ; corriger ces tests est hors de la refonte.
  - UsageTracker.claudeLoads : non connecté ou connexion expirée → null, jeton d’accès expiré sans chiffres → 0
  - a restart while the holder is not listening yet keeps retrying instead of stranding it
  - a holder unreachable for longer than the reconnect attempts is waited for while it lives
  - stopping a session whose live holder never answers kills it by its processes
  - stopping a session whose holder is suspended escalates to SIGKILL
  - le PTY d’une session ne reçoit que les variables Cerebro de la liste blanche
  - resuming a shared conversation keeps its directory even after the project switches back to isolation (fake CLI)
  - new epic sessions keep their original cwd after a preference change and restart (fake CLI)
  - a resize from one viewer is broadcast so every viewer renders at the PTY size
  - POST /api/sessions/:id/resize impose sa taille au PTY sans terminal ouvert
  - resolveTrustedPaths, trustClaudeFolders et trustGrokFolders : préservation, idempotence et cas limites
  - resume after merge keeps the same conversation and cwd (fake CLI, no model)
  - resuming a conversation whose copy was cleaned recreates it in place from its branch (fake CLI)

## [SPEC-DEV-7] Fusion dans master

1. Vérifications complètes dans le worktree ([SPEC-DEV-6]) et répétition sur une copie de la base réelle faite le jour même.
2. `npm run db:backup` dans `~/Code/Cerebro` : copie de la base réelle dans `~/.cerebro/backups`.
3. Arrêt de l'instance principale par l'utilisateur : `scripts/dev.mjs` relancerait le serveur au milieu de la fusion, sur des fichiers à moitié écrits, et ouvrirait la base avec eux.
4. Dans `~/Code/Cerebro`, sur `master` : `git merge --no-ff refonte`.
5. `npm ci`, puis `npm run build` (le téléphone sert `web/dist`).
6. Démarrage ; les migrations s'exécutent à l'ouverture de la base. Contrôles : journal de démarrage sans erreur, Pipeline affiché, projets existants en « après ma validation », aucune session lancée par la file.
7. Retour arrière si un contrôle échoue : arrêt, `git revert -m 1 <commit de fusion>`, base remise depuis la copie de l'étape 2 (les écritures faites depuis la fusion sont perdues), `npm ci`, `npm run build`, démarrage.
8. Autres machines (le PC) : chacune a sa propre base, dont l'ordre des colonnes et le texte SQL peuvent différer de ceux du MacBook. Même procédure sur chacune : répétition sur une copie de sa base ([SPEC-DEV-3]), `npm run db:backup`, arrêt, `git pull`, `npm ci`, `npm run build` (le téléphone lit le `web/dist` de la machine qu'il vise), démarrage, mêmes contrôles. Entre-temps, les blocs « machine plus ancienne » de chaque spec décrivent ce que voit une machine à jour face à une machine qui ne l'est pas.
9. Après fusion validée par l'utilisateur sur toutes les machines : `git worktree remove ~/Code/Cerebro-refonte` ; `~/.cerebro-refonte` reste jusqu'à sa décision.

Les étapes 2 à 9 touchent les machines réelles : chacune attend l'accord explicite de l'utilisateur au moment de la fusion.

Version : aucun lot ne modifie `package.json` ; `npm run release` est un geste de l'utilisateur, avant l'étape 4. Le lot 1 retire deux routes relayées ([SPEC-SL-4]), ce que la règle de `server/version.ts` classe en version majeure. Une majeure différente suspend l'échange entre machines jusqu'à leur mise à jour, alors que les blocs « machine plus ancienne » des specs décrivent un fonctionnement dégradé entre une machine à jour et une machine qui ne l'est pas : rester en 1.x garde ce fonctionnement, passer en 2.0.0 le remplace par la suspension. À décider par l'utilisateur.

## [SPEC-DEV-8] Spécifications pendant la refonte

- Les specs de la refonte vivent dans `docs/refonte/` du worktree ; SPEC.md du worktree renvoie vers elles aux passages qu'elles contredisent.
- Chaque lot réécrit dans SPEC.md les sections qu'il change, pour décrire le comportement livré, et y cite ses blocs (`[SPEC-PL-6]`) ; le renvoi correspondant disparaît. À la fusion, SPEC.md ne renvoie plus à `docs/refonte/` que pour ce qui n'est pas livré.
- `docs/refonte/maquettes.html` est hors de la vérification Prettier (`.prettierignore`), comme les fichiers `*.md`. Il reste hors des commits tant que l'utilisateur n'a pas décidé de son sort : il contient des données reprises du réel, et un push les publierait. Les fichiers d'un commit s'ajoutent un par un.

## [SPEC-DEV-9] Schéma, redémarrage, machine plus ancienne, hors périmètre

- Schéma : aucun changement de table pour l'outillage.
- Redémarrage : `scripts/dev.mjs` de chaque instance sauvegarde sa propre base (`<CEREBRO_DATA_DIR>/backups`) avant chaque redémarrage qui touche `server/` ou `shared/`.
- Machine plus ancienne : l'instance de test ne se déclare à aucune machine et n'en déclare aucune.
- Hors périmètre : intégration continue (le dépôt n'en a pas) ; instance de test sur une autre machine ; copie des données réelles dans l'instance de test.
