# Cerebro

Cerebro est une application web locale qui centralise des sessions interactives de
Claude Code, Codex, Grok et Gemini (par la CLI Antigravity `agy`). Les sessions sont regroupées par projet, restent
pilotables dans un terminal web et signalent les demandes de confirmation ou la fin
d'un tour. Chaque agent est hébergé dans un processus détaché : les sessions en
cours survivent à l'arrêt, au redémarrage ou au crash du serveur Cerebro.

## Prérequis

- Node.js 22 et npm ;
- au moins un des exécutables `claude`, `codex`, `grok` ou `agy` (Gemini) dans le `PATH` ;
- Git, uniquement pour afficher l'état Git des projets.

## Installation et lancement

```sh
npm install
npm run build
npm start
```

L'interface est alors disponible sur <http://127.0.0.1:4317>. La commande
`npm run start:prod` regroupe la construction du front et le lancement du serveur.

Pour le développement, lancez le serveur et Vite avec rechargement automatique :

```sh
npm run dev
```

### Sauvegardes de la base pendant le développement

`npm run dev` relance le serveur à chaque enregistrement dans `server/`, `shared/`
ou `bin/`, et chaque démarrage applique les migrations et les semis à la base,
même avec un code à moitié écrit. Le lanceur copie donc `cerebro.db` dans
`$CEREBRO_DATA_DIR/backups/` avant le premier démarrage, puis avant chaque
redémarrage dû à un fichier de `server/` ou `shared/`, où se trouve le code qui
écrit dans la base. Un redémarrage dû à `bin/` seul n'en fait pas. La copie est
prise une fois l'ancien serveur arrêté, par `VACUUM INTO` sur la base ouverte en
lecture seule, et prend moins d'une seconde.

Chaque copie porte sa date UTC dans son nom (`cerebro-2026-11-01T14-04-05-123Z.db`).
Après chaque copie, Cerebro garde les 5 plus récentes et, sur les dernières
24 heures, la plus ancienne de chaque heure ; il supprime les autres. Cela fait une
trentaine de copies au plus, d'environ 17 Mo chacune en novembre 2026. Une copie
interrompue garde le suffixe `.partial` et ne peut pas être prise pour une
sauvegarde. Si la copie échoue, le terminal l'affiche en rouge et le serveur
démarre quand même. `npm start` et le service systemd ne copient rien : lancez
`npm run db:backup` avant de les relancer sur un code mis à jour.

Pour revenir à une copie, arrêtez `npm run dev` (les sessions continuent de
tourner), écartez la base actuelle et ses fichiers de journal, puis remplacez-la :

```sh
cd ~/.cerebro   # ou $CEREBRO_DATA_DIR
for f in cerebro.db cerebro.db-journal cerebro.db-wal cerebro.db-shm; do
  [ -e "$f" ] && mv "$f" "$f.avant-restauration"
done
cp backups/cerebro-<date>.db cerebro.db
```

Tout ce qui a été écrit depuis la copie est alors perdu : sessions, tâches,
réglages. Pour une erreur limitée à quelques lignes, lisez plutôt la copie sans la
modifier (`sqlite3 -readonly backups/cerebro-<date>.db`), puis corrigez par
l'interface ou l'API. Les copies ne remplacent pas les tests : une migration se
développe sur un `CEREBRO_DATA_DIR` isolé, et la copie sert à réparer la base
réelle si une version intermédiaire l'a abîmée.

### Qualité du code

Le code est formaté par Prettier et vérifié par ESLint (typescript-eslint et
eslint-plugin-react-hooks, dont `exhaustive-deps`). Avant chaque commit :

```sh
npm run format      # reformate le code (format:check vérifie seulement)
npm run lint        # ESLint, sans avertissement toléré
npm run typecheck   # TypeScript 7
npm test
```

Tout le code passe par Prettier, sans ligne compactée à la main ; une exception
ESLint locale (`eslint-disable-next-line`) indique sa raison. typescript-eslint
ne prend pas encore en charge TypeScript 7, qui n'expose pas d'API JavaScript :
le paquet `typescript` pointe donc sur `@typescript/typescript6` pour le lint,
et `npm run typecheck` lance le `tsc` de TypeScript 7 installé sous l'alias
`typescript7`. Le reformatage global est listé dans `.git-blame-ignore-revs` :
`git config blame.ignoreRevsFile .git-blame-ignore-revs` l'écarte de `git blame`.

Langue : les identifiants (variables, types, routes, champs JSON) sont en
anglais ; les textes vus par l'utilisateur (interface, messages d'erreur,
notifications, prompts confiés aux agents), la documentation et les messages de
commit sont en français. Les commentaires suivent la langue déjà dominante du
fichier, une seule par fichier ; un nouveau fichier les écrit en anglais.

## Statistiques d’utilisation des LLM

L’espace Stats (entrée « Stats » du rail) liste à gauche les périodes « 7 jours », « 30 jours » et « Tout », chacune avec son nombre de sessions, et, dans la portée « Tous » seulement, l’« Analyse hebdomadaire ». Le détail à droite montre, pour la période choisie, une barre de répartition des sessions entre Claude, Codex, Grok et Gemini. La période sélectionne les sessions par leur date de création ; les tokens affichés sont les cumuls de ces sessions principales, hors sous-agents.

Les compteurs d’entrée et de sortie proviennent des journaux locaux des agents,
rafraîchis toutes les 30 secondes. Les tokens de cache sont inclus dans l’entrée
et détaillés sans être ajoutés une seconde fois au total. Un journal absent donne
« Tokens indisponibles ». Un relevé incomplet est signalé, notamment pour Grok
dont le journal global peut être purgé indépendamment des sessions.

Pour agréger les journaux bruts de Claude Code d’une autre machine (sessions
supprimées ou lancées hors Cerebro et sous-agents compris), `GET /api/transcripts`
liste les fichiers `.jsonl` sous `<racine claude>/projects` (`{ path, size, mtimeMs }`)
et `GET /api/transcripts/file?path=<chemin relatif>` en diffuse le contenu brut, avec
le même contrôle d’accès que `/api/sessions`.

## Configuration

| Variable | Valeur par défaut | Rôle |
|---|---:|---|
| `CEREBRO_HOST` | `127.0.0.1` | Adresse d'écoute du serveur. |
| `CEREBRO_PORT` | `4317` | Port HTTP et WebSocket (entier entre 1 et 65535 ; une valeur invalide arrête le démarrage). |
| `CEREBRO_DATA_DIR` | `~/.cerebro` | Base SQLite et ses copies (`backups/`), sockets des holders, journaux de terminal et `hooks.jsonl`. |
| `CEREBRO_BIND_TOKEN` | non défini | Protège les API et WebSockets lorsqu'un accès réseau est nécessaire. |
| `CEREBRO_KILL_ON_EXIT` | non défini | Avec la valeur `1`, tue les agents lorsque le serveur s'arrête (ancien comportement). |
| `CEREBRO_GIT_TIMEOUT_READ` | `60` | Secondes avant l'arrêt d'une lecture Git (status, diff, log…), hooks et processus enfants compris. |
| `CEREBRO_GIT_TIMEOUT_WRITE` | `600` | Idem pour les opérations qui écrivent (commit, merge, checkout, update-ref…) et peuvent lancer des hooks. |
| `CEREBRO_GIT_TIMEOUT_NETWORK` | `600` | Idem pour push et fetch. À l'expiration, l'opération échoue avec « Opération Git interrompue après N s ». Pour ces trois variables, une valeur non numérique, nulle ou négative est ignorée (avertissement au démarrage) au profit du défaut. |
| `CEREBRO_SLACK_TOKEN` | non défini | Jeton bot Slack `xoxb-…`. Sans ce jeton, l'intégration Slack est inactive. |
| `CEREBRO_SLACK_USER` | non défini | ID Slack (`U…`) du destinataire des messages privés. |
| `CEREBRO_SLACK_USER_TOKEN` | non défini | Jeton utilisateur Slack `xoxp-…`, en lecture seule. Active la [surveillance de fils et canaux](#fils-et-canaux-surveillés) ; indépendant du jeton bot. |
| `CEREBRO_SLACK_ALERTS` | `all` | Alertes automatiques par défaut : `all`, `waiting` (questions et confirmations seulement) ou `off`. Modifiable ensuite dans l'interface. |
| `CEREBRO_SLACK_DELAY` | `30` | Délai par défaut en secondes avant une alerte automatique. Modifiable ensuite dans l'interface. |
| `CEREBRO_CALENDAR_ICS_URL` | non défini | Lien ICS d'un calendrier publié depuis Outlook web (Paramètres, Calendriers partagés, Publier un calendrier). Affiche la puce « prochaine réunion » de la barre du haut : réunion suivante ou en cours, liste au clic, alerte avant le début (5 minutes, réglable dans Réglages › Machine › Agenda Outlook), aussi par message direct Slack depuis le serveur. L'espace **Agenda** du rail liste les mêmes réunions jour par jour. Le lien donne accès à tout l'agenda : placez-le dans `$CEREBRO_DATA_DIR/env`. Il n'est jamais transmis aux agents. Relu toutes les 5 minutes. |
| `CEREBRO_MACHINE_NAME` | nom d'hôte | Nom de la machine dans le sélecteur multi-machines. |
| `CEREBRO_PUBLIC_URL` | `http://${CEREBRO_HOST}:${CEREBRO_PORT}` | Base des liens « Ouvrir dans Cerebro » envoyés sur Slack ; origine acceptée pour les WebSockets et les requêtes de modification. |

Pour une écoute sur le réseau local, définissez un secret robuste en même temps que
`CEREBRO_HOST=0.0.0.0`. Saisissez le secret dans l'écran « Token requis » (ou ouvrez
`http://hote:4317/?token=SECRET`) : Cerebro l'enregistre pour un an dans un cookie
`httpOnly`, `SameSite=Strict` (et `Secure` derrière HTTPS). L'écran passe par
`POST /api/auth`, ce qui fonctionne aussi derrière le serveur de dev Vite. Les clients API
peuvent aussi utiliser `?token=SECRET` ou l'en-tête
`Authorization: Bearer SECRET`. Les hooks d'agents conservent leur jeton propre.

Les WebSockets et les requêtes de modification (`POST`, `PATCH`, `DELETE`…) venant d'un
navigateur sont refusés (403) si leur en-tête `Origin` n'est pas celle de l'interface :
`CEREBRO_PUBLIC_URL`, l'adresse d'écoute et ses alias de bouclage sur `CEREBRO_PORT`, ou le
serveur de dev Vite (`:5173`). Avec `CEREBRO_BIND_TOKEN`, l'hôte demandé (`Host` ou
`X-Forwarded-Host`) est aussi accepté. Une page tierce ouverte dans le navigateur ne peut donc
pas piloter les terminaux, même depuis un autre port de `localhost`. Les clients hors navigateur
(bins, hooks) n'envoient pas d'`Origin` ou s'authentifient par jeton explicite, et ne sont pas
concernés. La passerelle multi-machines valide l'`Origin` localement puis retire `Origin` et
`Referer` des requêtes relayées : une machine distante sans jeton accepte donc les modifications. Sans jeton, renseignez `CEREBRO_PUBLIC_URL` si l'interface
est ouverte sous une autre adresse.

Les PTY restent attachés à des processus `server/holder.ts` indépendants. Au
redémarrage, le serveur retrouve les sockets dans
`$CEREBRO_DATA_DIR/sessions/`, restaure l'écran du terminal et reprend la
détection d'attente. Le journal brut continue d'être écrit pendant toute
l'indisponibilité du serveur.

## Notifications Slack

Créez une app depuis [api.slack.com/apps](https://api.slack.com/apps), ajoutez
les scopes Bot Token `chat:write`, `im:write`, `im:history` et
`reactions:write`, puis installez l'app dans l'espace de travail. Copiez son
jeton bot dans `CEREBRO_SLACK_TOKEN`. Dans Slack, ouvrez votre profil, puis
utilisez ⋮ → « Copier l'ID de membre » pour renseigner
`CEREBRO_SLACK_USER`. Les deux variables sont nécessaires pour activer
l'intégration.

Cerebro ne lit pas les messages tapés dans le message privé du bot : ils ne déclenchent aucune commande ni aucune réponse. Les réponses se tapent dans le fil de la notification d'une session ; leur lecture nécessite le scope Bot Token `im:history`.

Rien de Slack n'est tapé par-dessus un texte en cours de saisie dans le terminal d'une session (tapé, ni envoyé par Entrée, ni vidé par Ctrl+C ou Retour arrière), quel que soit le temps écoulé depuis la dernière frappe. Une réponse dans le fil de la session attend son envoi, avec un avis dans le fil ; une touche destinée au dialogue ouvert de la session (`1`, `y`, `entrée`, `échap`) passe quand même.

Cerebro envoie un message privé après le délai configuré lorsqu'une
session demande une confirmation ou termine son tour. L'alerte est annulée si
la session est vue, repart ou se termine entre-temps. Un agent peut aussi
ajouter du contexte ou poser une question bloquante :

```sh
cerebro-notify "Le rapport nécessite une décision sur les données manquantes."
cerebro-notify --ask "Quel environnement dois-je déployer ?"
```

La commande est automatiquement disponible dans le `PATH` des sessions Cerebro ; sans texte en argument, elle lit l'entrée standard telle quelle. `cerebro-notify --help` (ou `-h`) affiche son aide. Les options se placent avant le texte ; tout autre mot en forme d'option (`-x`, `--mot`), même au milieu du texte, fait échouer la commande sans rien envoyer ; après `--`, tout est du texte. Répondez dans le fil du message Slack pour transmettre la réponse au terminal. Les réponses `1`, `y` ou `n` sélectionnent directement une option lorsqu'une confirmation est affichée ; `entrée`/`enter` et `échap`/`esc` envoient respectivement les touches Entrée et Échap. La fin du tour qui suit une réponse est publiée dans ce même fil. Les fils restent actifs pendant 24 heures ou jusqu'à la fin de la session.

`cerebro-notify` rend la main dès que Cerebro a mis le message en file, sans
attendre Slack. Avec `--ask`, la question est déjà enregistrée : la fin du tour
s'affiche comme une question dans Cerebro, même si Slack tarde ou refuse le
message. L'envoi se fait en arrière-plan, dans l'ordre des messages de la
session. Une panne passagère est retentée quatre fois, après 2 s, 5 s, 15 s
puis 30 s : pas de réponse de Slack en 10 s (résolution DNS comprise), erreur
réseau ou erreur serveur de Slack. Un message repris après un délai dépassé
peut, rarement, arriver deux fois, si Slack l'avait reçu sans répondre à temps.
Une limite de débit (429) retarde l'envoi jusqu'à la fin de sa fenêtre. Un
message abandonné est signalé par une ligne `[slack] Envoi abandonné` dans la
sortie du serveur. Si le serveur Cerebro lui-même ne répond pas en 10 s, la
commande l'indique : le message est probablement déjà en file, ne le renvoyez
pas sans vérifier le fil Slack de la session.
Dans une session de sous-tâche d'un pipeline, la question enregistrée suffit :
sans Slack, avec les messages des agents désactivés ou si Slack refuse la mise
en file, `--ask` répond « Question enregistrée dans Cerebro » suivi de la
consigne de terminer le tour, et sort en 0. Un envoi abandonné ensuite
s'écrit dans l'historique de la tâche.

Quand Claude pose des questions à choix (outil AskUserQuestion, avec un ou
plusieurs onglets), l'alerte Slack les reprend en entier : chaque question,
ses options numérotées avec leur description et leur aperçu. Répondez dans le
fil par une réponse par question, dans l'ordre (`2`, `1 3`, `1,3` pour un
choix multiple), ou en texte libre. Cerebro ferme alors le dialogue (Échap) et
envoie la réponse, avec le libellé des options choisies, comme message suivant.

L'élément « Slack » de la barre d'état ouvre les réglages (ce sont aussi ceux de la carte « Slack » de l'espace **Réglages**) : activer
séparément les alertes de confirmation, les alertes de fin de tour et les
messages des agents (`cerebro-notify`), et régler le délai avant alerte. Ils
sont enregistrés dans `$CEREBRO_DATA_DIR/slack.json` et priment sur
`CEREBRO_SLACK_ALERTS` et `CEREBRO_SLACK_DELAY`, qui ne servent plus que de
valeurs initiales. Si les messages des agents sont désactivés, `cerebro-notify`
échoue avec un message explicite.

**Réglages par projet.** La carte « Slack du projet » de l'espace **Réglages**
(colonne Projet) choisit, à chaque clic, ce que Cerebro poste dans Slack pour ce projet :

- **Réglages généraux** (par défaut) : le panneau Slack de la barre d'état
  s'applique.
- **Aucun envoi** : ni alerte, ni message d'agent (`cerebro-notify` échoue avec
  un message explicite), ni résultat d'opération. Les messages des fils surveillés
  sont seulement tapés dans la session, même si un fil a sa propre remise, et
  ignorés une fois la session terminée. Utile pour un projet dont rien ne doit
  apparaître dans Slack.
- **Personnalisé** : ses propres choix de confirmations, fins de tour, messages
  des agents et remise des fils surveillés (session active ou terminée), à la
  place de ceux du panneau.

Le délai avant alerte et la lecture des fils surveillés (intervalle, durée de vie, vos propres messages, surveillance après un post) restent communs. La fin de tour qui suit une réponse tapée dans le fil d'une session y revient toujours, quel que soit le réglage du projet. Le panneau Slack de la machine nomme les projets qui ne suivent pas les réglages généraux (« coupé » ou « personnalisé ») et renvoie vers leurs réglages.

Les variables peuvent aussi être placées dans `$CEREBRO_DATA_DIR/env` (par défaut
`~/.cerebro/env`, format `CLE=valeur`, à protéger avec `chmod 600`), chargé au démarrage par le serveur et par Vite en mode dev. Les consignes `cerebro-notify` sont données
aux agents au lancement ou à la reprise d'une session ; le jeton Slack n'est jamais
transmis à leur environnement. Dans le bac à sable `workspace-write` de Codex, le
réseau (y compris local) est coupé : Codex doit demander l'autorisation d'exécuter
`cerebro-notify` hors du bac à sable.

### Fils et canaux surveillés

Une session qui attend une réponse dans Slack n'a pas à lancer de boucle de
surveillance : une telle boucle consomme des tokens à chaque réveil, même quand
rien n'arrive, et s'arrête avec la session ou à la compaction. Cerebro lit
lui-même les fils et canaux enregistrés pour la session, sans modèle, et lui
remet chaque message d'un tiers. Aucun token de modèle n'est consommé tant que
rien n'arrive ; un message injecté est ensuite traité par la session comme
n'importe quel prompt.

**Jeton utilisateur.** Le jeton bot ne lit que les conversations où le bot est
présent. La surveillance utilise donc un jeton utilisateur `xoxp-…`, qui lit
tout ce que vous voyez : canaux publics et privés dont vous êtes membre,
messages privés et de groupe. Dans l'app Slack (la même que celle du bot ou une
autre), ouvrez « OAuth & Permissions » et ajoutez ces User Token Scopes :

| Scope | Lecture permise |
|---|---|
| `channels:history` | Canaux publics |
| `groups:history` | Canaux privés |
| `im:history` | Messages privés |
| `mpim:history` | Messages de groupe |
| `users:read` | Nom des auteurs |

Réinstallez l'app dans l'espace de travail, copiez le « User OAuth Token » dans
`CEREBRO_SLACK_USER_TOKEN` (de préférence dans `$CEREBRO_DATA_DIR/env`), puis
redémarrez Cerebro. Cerebro n'appelle avec ce jeton que des méthodes de lecture
(`conversations.history`, `conversations.replies`, `users.info`,
`chat.getPermalink`) et refuse toute autre méthode avant qu'elle n'atteigne
Slack. Il ne poste jamais en votre nom : les remises en DM ou en notification
passent par le bot, les posts des sessions par leur connecteur Slack. Comme le
jeton bot, il n'est jamais transmis aux agents. Sans ce jeton, la surveillance
est désactivée : `cerebro-slack-watch` et ses routes répondent 503, le reste de
l'intégration Slack fonctionne normalement. À l'inverse, la surveillance
fonctionne sans jeton bot, mais seule l'injection est alors possible.
Renseignez aussi `CEREBRO_SLACK_USER`, qui permet d'écarter vos propres
messages.

**Surveillance automatique après un post.** Quand une session Claude poste avec le connecteur Slack de claude.ai (`slack_send_message` ou `slack_schedule_message`), un hook `PostToolUse` installé par Cerebro enregistre deux surveillances : le fil concerné (celui où elle a répondu, ou celui qu'ouvre son nouveau message) et le niveau principal du canal ou du message privé, où une réponse peut aussi arriver hors du fil. Seuls les messages postés après ce message sont remis ; pour un message programmé, ceux postés après le hook. La surveillance du canal porte le libellé « Niveau principal du canal », le connecteur ne donnant pas le nom du canal. Poster à nouveau dans le même fil ou le même canal renouvelle la surveillance existante sans changer son libellé ni son dernier message lu. Ce comportement se désactive avec le réglage « Surveiller après un post ».

**Surveillance manuelle.** Pour un fil existant (une discussion en cours, un
DM), la session utilise `cerebro-slack-watch`, disponible dans son `PATH` comme
`cerebro-notify`. Les consignes de lancement le lui indiquent dès que le jeton
utilisateur est configuré.

```sh
cerebro-slack-watch add https://acme.slack.com/archives/C0123ABCD/p1761730000123456
cerebro-slack-watch add C0123ABCD 1761730000.123456 --label "Revue du lot 3"
cerebro-slack-watch add C0123ABCD --deliver inject,dm   # niveau principal du canal
cerebro-slack-watch add D0456EFGH --since 1761700000.000000
cerebro-slack-watch list
cerebro-slack-watch remove 1761730000.123456
```

`add` accepte un permalien (« Copier le lien » dans Slack) ou un identifiant
de canal (`C…`, `G…` ou `D…`, jamais un nom) suivi éventuellement du `ts` du
fil. Sans fil, Cerebro surveille le niveau principal du canal : les messages
hors fil, sans les réponses dans les fils. Par défaut, seuls les messages
postés après l'ajout sont remis ; `--since <ts>` remet aussi ceux postés depuis
cet horodatage. `--label` ajoute un libellé aux messages remis, `--deliver`
remplace les modes de remise de la session active pour cette surveillance.
Cette remise propre se règle aussi dans la carte « Fils Slack surveillés »
de l'espace **Topics**, ou dans l'onglet **Slack** de l'inspecteur d'une session
(cases Injecter, DM, Notification de chaque fil ;
« Par défaut » revient aux réglages du panneau Slack).
Ajouter à nouveau une surveillance existante la renouvelle et met à jour son
libellé et sa remise. `remove` accepte l'identifiant affiché par `list`, le
`ts` du fil, le canal (pour un niveau principal) ou le permalien.

**Messages remis.** Cerebro remet les messages des autres personnes et des
autres bots, par exemple un agent qui répond dans le fil. Il écarte vos propres
messages, notamment ceux que vos sessions postent, sauf avec le réglage
« Inclure mes messages ». Il écarte aussi les messages du bot Cerebro, ainsi que
les arrivées, modifications et suppressions. Chaque message est remis avec son
auteur, sa provenance et son permalien, tronqué à 3 000 caractères.

**Modes de remise.** Ils se règlent dans le panneau Slack de la barre d'état,
section « Fils surveillés » :

| Mode | Effet | Session active | Session terminée |
|---|---|:---:|:---:|
| Injecter | Tapé dans la session comme prochain message, sous la forme `[Slack #canal · thread ts · libellé] Auteur : texte` suivie du permalien. Plusieurs messages reçus ensemble forment une seule injection. | par défaut | — |
| DM | Posté dans le message privé du bot Cerebro, avec le projet, la session et le lien Cerebro. | possible | par défaut |
| Notification | Posté dans le fil de notification de la session, comme `cerebro-notify` : une réponse dans ce fil est tapée dans la session. Une fois la session terminée, il passe en DM. | possible | possible |

Au moins un mode reste coché pour une session active. Pour une session
terminée, aucun mode coché signifie que les messages sont ignorés. Si la session
attend une réponse à une question ou à une confirmation, l'injection attend la
fermeture du dialogue au lieu de l'interrompre. De même, si un prompt est en
cours de saisie dans le terminal, l'injection attend qu'il soit envoyé (Entrée),
vidé (Ctrl+C) ou effacé au Retour arrière, sans limite de durée. Si la session se termine
entre-temps, ou si la saisie échoue, le message suit la remise prévue pour les
sessions terminées. Une surveillance survit à la fin de sa session : aucune
réponse tardive n'est perdue jusqu'à son expiration. Les modes DM et
Notification exigent le jeton bot.

Le même panneau règle aussi :

- l'intervalle minimal entre deux lectures d'une même surveillance (30 s par
  défaut, de 5 à 3 600 s) ;
- la durée de vie d'une surveillance (7 jours par défaut, de 1 à 365), qui
  repart de zéro à chaque nouvel ajout ;
- « Surveiller après un post » (actif par défaut) et « Inclure mes messages »
  (inactif par défaut).

Ces réglages sont enregistrés dans `$CEREBRO_DATA_DIR/slack.json`. Les
surveillances, avec le dernier message lu de chacune, sont enregistrées dans
`slack-state.json` : un redémarrage reprend la lecture là où elle s'était
arrêtée. Les vues projet et session listent les surveillances actives, avec leur
expiration, le dernier message lu, une éventuelle remise propre et un bouton
« Retirer ».

**Limites.**

- Le jeton utilisateur a son propre budget de lecture, distinct de celui du
  bot : 40 pages d'historique ou de fil par minute au plus, sous la limite Tier 3
  de Slack. Les surveillances sont lues à tour de rôle, la moins récemment lue
  d'abord. Au-delà d'une vingtaine de surveillances actives, avec l'intervalle
  de 30 s, chacune est donc lue moins souvent. Une limite de débit (429) de Slack
  suspend les lectures jusqu'à la fin du délai demandé.
- Une lecture parcourt au plus 5 pages. Sur un canal très actif, les messages
  les plus anciens au-delà sont ignorés et une erreur est journalisée. Les pages
  restantes d'un fil sont lues à la lecture suivante.
- Une session compte au plus 50 surveillances.
- Une surveillance expirée est supprimée sans être lue, de même que celles
  d'une session supprimée. Pour suivre un fil plus longtemps, ajoutez-le de
  nouveau ou allongez la durée de vie.
- La surveillance automatique ne concerne que les sessions Claude qui
  utilisent le connecteur Slack de claude.ai. Un message de niveau principal
  programmé n'a pas encore de `ts` : son fil n'est pas surveillé, seul le
  niveau principal du canal l'est. Les autres agents utilisent
  `cerebro-slack-watch`.

## Pipelines GitLab et GitHub Actions surveillés

Une session qui attend la fin d'un pipeline n'a pas à relire son état avec `glab` ou `gh`, ni à boucler avec `sleep` : chaque relecture consomme des tokens, et la boucle s'arrête avec la session. Elle lance `cerebro-pipeline-watch add <url>` puis termine son tour. Le serveur Cerebro lit l'état toutes les 30 s, sans modèle, avec l'authentification locale de `glab` et `gh`, et remet à la session l'état final, la durée et, pour un échec, le nom et le lien de chaque job en échec.

| URL | Suivi |
|---|---|
| `https://<gitlab>/<projet>/-/pipelines/<id>` | ce pipeline |
| `https://<gitlab>/<projet>/-/merge_requests/<iid>` | le pipeline du dernier commit de la MR, y compris après un nouveau push |
| `https://github.com/<owner>/<repo>/actions/runs/<id>` | ce run |
| `https://github.com/<owner>/<repo>/pull/<n>` | tous les runs du dernier commit de la PR |

`glab` et `gh` doivent être installés et connectés (`glab auth login --hostname <hôte>`, `gh auth login`) pour l'utilisateur qui fait tourner Cerebro. Quand les liens web GitLab utilisent un autre hôte que celui où `glab` est connecté (`ci.forge.example` pour `forge.example`), Cerebro retrouve l'hôte connecté qui sert le projet.

L'ajout lit le pipeline tout de suite : URL non reconnue, outil absent ou non connecté, pipeline introuvable sont refusés avec un message. Un pipeline déjà terminé est résumé sans créer de surveillance. Trois lectures en échec de suite sont signalées une fois à la session, et la lecture continue. Une surveillance s'arrête à la fin du pipeline, ou au bout de 24 h avec un message.

La remise suit les réglages des fils Slack surveillés : tapé comme prochain message par défaut, jamais par-dessus une question ou un message en cours de saisie, en DM ou en notification Slack selon les réglages et une fois la session terminée. Sans jeton bot Slack, le message est seulement tapé, et il est perdu (journalisé) si la session est terminée. `cerebro-pipeline-watch list` affiche les surveillances de la session, `remove <id|url>` en retire une.

## Détection de l'attente

Cerebro combine plusieurs signaux, car les quatre agents ne publient pas les mêmes
événements :

- Claude reçoit des hooks temporaires via son option `--settings` (notifications,
  questions, reprise du travail et fin de tour).
- Grok utilise le hook global idempotent `~/.grok/hooks/cerebro.json`. Celui-ci ne
  fait rien pour les sessions lancées hors de Cerebro.
- Gemini (agy) utilise le plugin global `~/.gemini/config/plugins/cerebro/`, réécrit à chaque démarrage quand agy est installé. Ses commandes ne font rien hors des sessions agy lancées par Cerebro (`CEREBRO_AGENT=gemini`), y compris pour un `agy` lancé depuis une autre session. Son hook `SessionStart` injecte les instructions de Cerebro dans la conversation, agy n'ayant pas d'option pour cela ; `PreInvocation`, `PostToolUse` et `PreToolUse` (outil `ask_question`) suivent le tour, et `Stop` le termine avec la dernière réponse, lue dans le transcript juste après le hook. agy ne signale ses demandes d'autorisation que par sa notification terminal OSC 9, activée pour la session par `--settings`. Ces réglages de session, jamais enregistrés, approuvent aussi le dossier de la session : sans cela, agy demande confirmation pour chaque nouveau worktree. Les hooks propres au projet (`.agents/hooks.json`) s'exécutent donc dans les sessions Gemini.
- Codex utilise son callback `notify` et les notifications terminal OSC 9. Les fils
  auxiliaires, notamment ceux de génération de titre, sont filtrés.
- L'écran du terminal est inspecté pour repérer les dialogues de confiance, menus
  numérotés et confirmations `y/n` que les hooks ne remontent pas. Pour Claude et
  Codex, seules les dernières lignes sous la zone de saisie comptent : un texte du
  transcript (sortie de `cat`, diff, prompt réaffiché) ne passe pas pour un dialogue.
- Après 20 secondes sans sortie, une session encore marquée active devient inactive
  par heuristique. Ce signal de secours ne déclenche pas d'alerte.
- Une session inactive ou terminée depuis plus d'une heure passe « en sommeil ».
  Le bouton « Purger » de la partie « En sommeil » de l'espace Sessions ne supprime que celles-ci.

Les alertes fiables sont dédoublonnées. Une saisie validée par Entrée remet une
session en cours, sans effacer une alerte tant que la session n'a pas été ouverte.

## Réglages des nouvelles sessions

Chaque projet mémorise côté serveur les derniers agent, modèle, effort, mode et
prompt choisis dans le formulaire. Les choix sont enregistrés automatiquement,
même avant de lancer une session, et restent disponibles après un rechargement
ou un redémarrage. Il n'y a pas de choix « défaut » : le modèle et l'effort affichés
sont toujours explicites. Sans réglage enregistré, Cerebro lance le modèle par défaut
de l'agent (celui de sa CLI) et l'effort `high` s'il est proposé, sinon le premier
niveau proposé.

Les nouvelles sessions lancées depuis le web ou le backlog reprennent ces réglages. Un prompt fourni explicitement (tâche du backlog, sélection du terminal) remplace le prompt mémorisé. Changer d'agent remet le modèle et l'effort au défaut de cet agent. Reprendre une ancienne session conserve ses propres réglages.

Pour Claude, le formulaire propose deux cases, valables pour ce lancement seulement : « Mode code » (cochée par défaut) et « Chrome » (Claude in Chrome, décochée). Cocher l'une décoche l'autre, car Claude n'a pas d'outils Chrome en mode code. Une reprise garde les choix du lancement. Les sessions lancées sans ce formulaire (epics automatiques) suivent les réglages de `~/.claude`.

Le formulaire s'ouvre dans la fenêtre « Nouvelle session » : bouton « + Session » de la barre du haut (projet de la portée ; avec « Tous », la fenêtre commence par la recherche d'un projet), barre de sélection du terminal, bouton « Traiter » d'une tâche, reviews. Avec plusieurs comptes Claude, la rangée « Compte Claude » propose « Auto » et chaque compte avec sa charge, le pourcentage le plus haut de ses fenêtres (une fenêtre déjà réinitialisée compte pour 0, comme dans le choix automatique), en rouge à partir de 100 % sans que le compte devienne inchoisissable ; ce choix ne vaut que pour ce lancement. Un réglage qui ne s'enregistre pas affiche son erreur à côté de lui (sous la rangée Mode pour l'agent, le modèle, l'effort et le mode, sous le champ pour le prompt) et la commande revient à la valeur du serveur ; le lancement attend la fin des enregistrements en cours.

## Captures d'écran

Collez une image (Ctrl+V) dans le terminal ou dans le champ de message, ou
joignez-la avec le bouton image. Elle est enregistrée dans
`$CEREBRO_DATA_DIR/attachments/<session>/` et son chemin absolu est inséré dans
le prompt : Claude, Codex et Grok lisent l'image depuis ce chemin. Les images
sont supprimées avec la session (PNG, JPEG, GIF, WebP, 20 Mo maximum).

Lors de la création d’une tâche du backlog, Ctrl+V dans la description joint
également une image, avec une miniature et un bouton de retrait. L’ajout attend
la fin de l’envoi. Ces images sont conservées dans
`$CEREBRO_DATA_DIR/attachments/project-<id>/` ; leur chemin est enregistré dans
la tâche et transmis à l’agent lors de son traitement.

## Sous-tâches d'une session

Chaque conversation dispose d'un suivi persistant de ses sous-objectifs, accessible
par le bouton **Suivi** de l'en-tête, qui ouvre un panneau à droite du terminal. Il affiche la liste
complète, les statuts et les notes, et permet de créer, modifier ou supprimer un
élément. Il se rafraîchit toutes les trois secondes. Ce suivi est indépendant du
backlog du projet : il ne lance aucune session et ne clôture aucune tâche du backlog.
Le bouton ▷ d'une sous-tâche à faire ou bloquée tape dans le terminal la consigne
de la traiter maintenant ; il n'est actif qu'une fois le tour de l'agent terminé,
et le statut reste à l'agent.
Le bouton de statut de chaque ligne ouvre les cinq statuts sous le titre ; Échap les referme, et choisir le statut déjà actif ne change rien. Après un nouveau statut, le focus revient au bouton de la ligne dès que l'enregistrement est fini. Dans la vue session en fenêtre étroite, Échap referme d'abord ce groupe et laisse le tiroir de l'inspecteur ouvert ; un second Échap referme le tiroir. La palette ⌘K ouverte par-dessus un tiroir se referme de même la première.
La poignée à six points en tête de ligne déplace une sous-tâche par glisser-déposer.
L'ordre est conservé côté serveur et suivi par `cerebro-tasks list` ; une sous-tâche
créée s'ajoute à la fin. Si l'agent a ajouté ou supprimé une sous-tâche entre-temps,
le déplacement est refusé, la liste relue et le message affiché sous le panneau.

Les agents reçoivent la consigne de l'alimenter pour les travaux comportant
plusieurs étapes, de l'actualiser pendant le travail et de le relire après une
reprise ou une compaction et avant leur bilan :

```sh
cerebro-tasks list
cerebro-tasks add "Vérifier les cas limites" --note "Entrée vide et doublons"
cerebro-tasks update <id> --status in_progress
cerebro-tasks update <id> --status done --note "Tests des entrées vides et doublons passés"
cerebro-tasks get <id>
cerebro-tasks list --json
cerebro-tasks move <id> --before <autre id>   # ou --after <id>, --first, --last
cerebro-tasks delete <id>
```

Statuts : `todo`, `in_progress`, `blocked`, `done`, `cancelled`. Les éléments
terminés restent visibles ; un objectif abandonné peut être marqué `cancelled`
avec sa raison. La suppression sert notamment aux doublons ou erreurs de saisie.
Les données survivent à l'arrêt, la reprise et au redémarrage du serveur, et sont
supprimées avec la session. Une session qui a encore une sous-tâche `todo`,
`in_progress` ou `blocked` ne peut pas être supprimée, ni son projet : passez ces
sous-tâches à `done` ou `cancelled` d'abord. Son bouton de suppression est grisé
et son infobulle donne le nombre de sous-tâches restantes. Le nettoyage des sessions inactives
et la suppression des sessions d'un epic les conservent. Aucune fin de tour ni sortie de processus ne change
automatiquement leur statut. Le suivi reflète les mises à jour explicites de
l'agent ou de l'utilisateur.

API agent (en-tête `x-cerebro-token: $CEREBRO_TOKEN`) :
`GET /api/session-tasks/:sessionId`, `POST` sur ce même chemin,
`GET`, `PATCH` et `DELETE /api/session-tasks/:sessionId/:taskId`,
`PUT /api/session-tasks/:sessionId/order` avec `{ids}` : toutes les sous-tâches de
la session, dans l'ordre voulu (409 si la liste ne correspond plus).
Le jeton ne donne accès qu'au suivi de sa propre session. `POST` reçoit
`{title, status?, note?}` ; `PATCH` reçoit les champs à modifier parmi `title`,
`status`, `note`. Un titre contient 1 à 500 caractères et une note au plus
10 000 caractères. Une note vide l'efface. Les réponses JSON incluent `id`,
`sessionId`, `title`, `status`, `note`, `createdAt`, `updatedAt`.
Les routes de l'interface `/api/sessions/:sessionId/tasks[/:taskId]` utilisent
l'authentification habituelle de Cerebro.

Une session déjà active ne reçoit pas les nouvelles instructions automatiquement.
Après chargement de cette version du serveur, envoyez-lui par exemple :
« Utilise désormais `cerebro-tasks` : lis son aide et la liste existante,
reconstitue les sous-objectifs recensés dans notre échange avec leur statut réel,
puis tiens ce suivi à jour. Conserve aussi les éléments terminés et explicite les
incertitudes ou blocages. » Les variables d'environnement nécessaires sont déjà
présentes dans les sessions Cerebro.

## Quotas depuis une session

`cerebro-usage`, dans le `PATH` des sessions, affiche les quotas que montrent les jauges : chaque compte Claude, Codex, Gemini et Grok, avec pour chaque limite le pourcentage utilisé et la date de réinitialisation. Le compte de la session courante porte la mention « (cette session) ». `cerebro-usage --json` renvoie la réponse de `GET /api/session-usage/:sessionId` (en-tête `x-cerebro-token: $CEREBRO_TOKEN`). Les agents reçoivent la consigne de l'utiliser pour connaître leurs quotas.

## Backlog

Chaque projet a un backlog de tâches, affiché sur sa page, à confier une par une
à de nouvelles sessions. Typiquement : lancer une code review dans une session,
mettre ses findings dans le backlog, puis les traiter séparément.

- **Dans l'espace Tâches** : la liste est un tableau (dépendances, code, tâche, état, échéance,
  exécution) ; la première colonne trace une voie par dépendance entre deux lignes
  (pleine tant que la tâche attendue n'est pas terminée, estompée ensuite, un losange pour une
  tâche d'un autre projet). Trois groupes de boutons règlent la vue : « Statut » (à faire, en cours, terminées,
  combinables), « Epic » et « Grouper » (par epic, par statut ou sans groupe). En « Tous », sous le
  backlog global, une section repliable par projet montre ses tâches.
- **La carte** : le bouton « Carte », à côté de « Liste » dans l'en-tête de l'espace Tâches (ou G puis C), dessine les dépendances : un couloir par epic, une colonne par niveau (« Niveau 0 · sans prérequis », puis 1, 2…), une carte par tâche et les liens entre elles (pleins tant que la tâche attendue n'est pas terminée, estompés ensuite, tiretés pour une délégation, épais sur le chemin critique). « Afficher » règle le chemin critique, les terminées et les autres projets ; le zoom va de 50 à 150 %. Les tâches sans lien ni epic sont dans la bande repliable « Hors graphe ». Sous la carte, « Goulots » (les tâches qui en retiennent le plus) et « Alertes du graphe » (cycles, étapes d'epic à valider) : un clic, ou Entrée, sur une ligne choisit sa carte. L'inspecteur ajoute « Dans le graphe » : niveau, ce que la tâche débloque, place sur le chemin critique et epic. La carte n'existe pas sur mobile.
- **Depuis le terminal** : sélectionnez du texte dans une session ; une barre
  propose « Nouvelle session » (prompt pré-rempli, agent et mode au choix) et
  « Ajouter au backlog » (texte modifiable avant l'ajout ; avec plusieurs projets, le backlog cible se cherche dans un champ de recherche).
- **Depuis l'agent** : demandez-lui de « mettre les findings dans le backlog ».
  Il utilise `cerebro-backlog`, disponible dans le `PATH` des sessions comme
  `cerebro-notify` :

  ```sh
  cerebro-backlog --add "Une tâche"
  printf 'Tâche 1\ndétails\n---\nTâche 2\n' | cerebro-backlog
  ```

  Sur l'entrée standard, les tâches sont séparées par une ligne `---`. Une
  tâche peut commencer par `after: 1 <id>` pour dépendre d'une tâche
  précédente du même envoi (numéro) ou d'une tâche existante (identifiant),
  du même projet ou d'un autre projet de la machine ; un identifiant inconnu
  ou une dépendance qui ferait un cycle est refusé.
  La commande affiche les identifiants créés ; `--list`, `--depends` et
  `--delete` (tâches du projet, même démarrées) agissent avec le seul jeton de
  session. `cerebro-backlog --note <id> "texte"` ajoute à la fin du texte d'une
  tâche du projet un paragraphe `Note du AAAA-MM-JJ : texte` (route
  `POST /api/backlog/:sessionId/tasks/:taskId/note`, `{text}`) ; une session déjà
  lancée sur la tâche ne la reçoit pas. `cerebro-backlog --help` détaille l'usage.

  Pour retrouver dans le backlog du travail déjà commencé hors de lui, demandez
  à la session de lister les tâches et epics qui correspondent
  (`--list --full`, `--epics --full`). Après votre accord elle les rattache avec
  `cerebro-backlog --claim <id>...` (tâche, ou epic pour ses tâches ouvertes) :
  elles passent « démarrées » dans cette session, `--done <id>` les clôt et
  `--release <id>` rend au backlog celles rattachées par erreur.

  Depuis l'interface, « Rattacher à une session… » (inspecteur d'une tâche du backlog)
  et « Rattacher une tâche… » (menu « … » de la vue session) confient une tâche à une session
  active. Cerebro l'ajoute aux sous-tâches de la session et tape dans son
  terminal un message avec le texte de la tâche et la commande `--done` à
  lancer. Une session qui attend une réponse ou une autorisation refuse le
  rattachement. L'onglet **Backlog** du panneau de la session liste les tâches confiées ; la ligne
  **Backlog** du menu « … » en donne le nombre terminé sur le total.

  Pour signaler depuis une session un besoin qui relève d'un autre projet
  (typiquement une limite de Cerebro repérée en travaillant sur un autre
  dépôt), `--project <nom|id>` en tête vise le backlog de ce projet :

  ```sh
  printf 'Tâche 1\n---\nTâche 2\n' | cerebro-backlog --project Cerebro --new-epic "Titre"
  cerebro-backlog --project Cerebro --list
  cerebro-backlog --projects                     # noms et identifiants
  ```

  Ailleurs que dans son projet, une session ne fait qu'ajouter et consulter :
  elle n'y modifie ni ne clôture rien, et ne supprime que ce qu'elle y a créé.
- **À la main** : la saisie en haut de l'espace Tâches tient sur une ligne : le mode (« Avec agent » confie la tâche à un agent, « Commande » lance une commande enregistrée pour le projet), le texte, l'échéance, l'epic, « Nouvel epic » et « Ajouter » (⌘+Entrée ou Ctrl+Entrée dans le texte ; Entrée seule passe à la ligne). Les images collées et la note de brouillon passent sous la ligne.

L'espace **Tâches** d'un projet liste les epics comme des groupes, puis les tâches « Sans epic » ; chaque tâche est une ligne avec son statut, sa session, son échéance et ce qu'elle attend. Cliquer une ligne l'ouvre dans l'inspecteur, à droite de la liste (sous elle quand la fenêtre est étroite) : texte et « Éditer », dépendances, échéance, epic, « Traiter » ou « Relancer », « Traiter dans un autre projet… », « Rattacher à une session… », « Marquer terminée » ou « Rouvrir », « Supprimer ».

« Traiter » ouvre le formulaire de nouvelle session pré-rempli avec le texte de la tâche. La tâche passe alors « En cours » et affiche un lien vers sa session. Marquez-la « Terminée » une fois le travail validé ; les tâches terminées sont masquées par défaut, le filtre « Avec les terminées (N) » les montre et propose « Supprimer toutes les terminées ».

Avec la portée « Tous », l'espace **Tâches** montre le backlog global dans le même schéma : la saisie d'une idée sur une ligne, les epics en groupes, les idées sans epic, et l'inspecteur de la ligne choisie. « Dispatcher » (une idée) et « Dispatcher l'epic » (l'epic et ses tâches) les déplacent dans le projet choisi dans « Projet cible » ; tant qu'aucun projet n'est choisi, les deux boutons restent grisés.

### Epics

Un epic regroupe des tâches liées à un même sujet : elles s'affichent sous l'en-tête de l'epic (replié ou déplié, choix mémorisé par navigateur), numérotées dans l'ordre de leurs dépendances, avec l'avancement. L'en-tête porte « Traiter l'epic » et « Déléguer » ; le cliquer ouvre l'inspecteur de l'epic : description et « Éditer », échéance, suivi de l'exécution, « Supprimer l'epic » et les boutons de review ci-dessous.

« Traiter l'epic » démarre l'ordonnanceur serveur : il lance une seule étape à la
fois, via son exécuteur LLM ou sa commande configurée. Chaque tâche attend son
critère de clôture explicite avant la suivante. Par défaut, chaque étape LLM ouvre
sa propre session ; la case **Même session LLM pour tout l’epic** (dans la modale
de lancement ou le panneau d'ordonnancement) conserve au contraire la même
conversation d'une étape à l'autre, hors éventuelle étape finale de review qui
reste isolée. Le lancement est refusé si un
prérequis hors epic n'est pas terminé ou si une exécution traite déjà ses tâches.
Le panneau de suivi permet d'arrêter ou de reprendre l'enchaînement ; une fin de
tour LLM ne marque jamais une tâche terminée.

**Review du travail d'un epic.** Deux boutons de l'inspecteur d'un epic :

- **Review de l'epic**, disponible quand l'exécution est terminée, arrêtée ou en
  échec (jamais pendant qu'elle tourne) : lance une session de review qui
  **rejoint le worktree partagé des étapes** et relit tout ce qu'elles ont
  modifié depuis le commit de base (commits, modifications non commitées et
  fichiers non suivis). Le prompt contient la base, les commits et la liste des
  fichiers ; l'agent lit le diff lui-même avec `git diff <base>`, sans rien
  modifier. En mode « Dossier du projet », le périmètre part du HEAD relevé au
  lancement de l'epic et peut inclure des changements d'autres conversations.
  Seule la dernière exécution de l'epic est relue.
- **Ajouter une étape de review** : ajoute à l'epic une dernière tâche
  « Code review du travail de l'epic » qui dépend de toutes les autres. Elle
  s'exécute comme une étape normale, dans le même worktree, et le serveur lui
  ajoute le périmètre au lancement. Ajoutée pendant une exécution, elle est
  intégrée par le recalcul automatique du plan, comme toute modification de sa
  composition. Un epic n'en reçoit qu'une à la fois.

Dans les deux cas, l'agent publie ses findings via `cerebro-findings`. Le panneau
des findings propose par défaut **À la suite de l’epic** : les constats
sélectionnés deviennent de nouvelles tâches du même epic, qui attendent les
étapes déjà présentes. Le choix **Nouvel epic** reste disponible avant le
premier import du rapport.

Après une exécution terminée, **Poursuivre l’epic dans son worktree** traite les
nouvelles tâches dans la copie et sur la branche existantes, avec le travail
déjà réalisé. Si l'exécution est encore ouverte, les nouvelles tâches sont
intégrées automatiquement à son plan ; les corrections attendent notamment la
clôture de l'étape de review. Un worktree retiré ou introuvable empêche la poursuite. Un epic commencé
dans le dossier du projet continue dans ce dossier. Ce choix est conservé même
si le réglage du projet change ensuite, pour le traitement global, les reviews
et le bouton **Traiter** de chaque tâche. Le formulaire rappelle le dossier
d'origine utilisé.

Dans la liste des sessions, les sessions d'un même epic sont regroupées sous son
en-tête. **Supprimer les sessions** (avec délai d'annulation) y supprime toutes
les sessions non protégées du groupe, en arrêtant celles encore ouvertes ; il est
refusé tant que l'epic s'exécute. Leurs copies de travail sans rien à conserver
sont ensuite nettoyées automatiquement.

Un epic se crée avant ou après ses tâches, depuis l'interface (« Nouvel epic »,
puis le champ « Epic » d'une tâche ou de la saisie) ou par l'agent :

```sh
cerebro-backlog --epic-create "Titre" --description "Contexte"   # epic vide
printf 'Tâche 1\n---\nafter: 1\nTâche 2\n' | cerebro-backlog --new-epic "Titre"
cerebro-backlog --epic <epic-id> "Tâche"       # ajout dans un epic existant
cerebro-backlog --epic-add <epic-id> <id>...   # rattacher des tâches existantes
```

Sur l'entrée standard, une ligne d'en-tête `epic: <epic-id>` (ou `epic: none`)
fixe l'epic d'une tâche. `--epics`, `--epic-remove`, `--epic-edit` et
`--epic-delete` complètent la gestion ; supprimer un epic garde ses tâches.

## Modes de permission

| Mode | Claude | Codex | Grok | Gemini (agy) |
|---|---|---|---|---|
| `auto` | `--permission-mode auto` | `-a on-request -s workspace-write` | `--permission-mode auto` | `--dangerously-skip-permissions` |
| `acceptEdits` | `--permission-mode acceptEdits` | `-a never -s workspace-write` | `--permission-mode acceptEdits` | `--dangerously-skip-permissions` |
| `plan` | `--permission-mode plan` | `-s read-only` | `--permission-mode plan` | `--mode plan --dangerously-skip-permissions` |
| `bypass` | `--dangerously-skip-permissions` | `--dangerously-bypass-approvals-and-sandbox` | `--permission-mode bypassPermissions` | `--dangerously-skip-permissions` |

Une session Gemini ne demande jamais d'autorisation, quel que soit le mode choisi : le mode `auto` d'agy demande encore une confirmation pour des commandes qui sortent de son bac à sable de terminal.

Le mode `default` (configuration de l'agent) n'est plus proposé : une valeur enregistrée
avec ce mode se lit et se lance comme `auto`.

Le mode `bypass` désactive des protections importantes de l'agent. Il ne doit être
utilisé que dans un environnement maîtrisé.

## Plusieurs comptes Claude

Chaque machine qui doit utiliser un compte Claude supplémentaire le déclare une fois :

```bash
node scripts/claude-account.mjs compte-2            # crée le compte puis lance claude auth login
node scripts/claude-account.mjs compte-2 --login    # reconnecte un compte dont la connexion a expiré
CLAUDE_CONFIG_DIR=~/.claude-accounts/compte-2 claude auth status --text
```

- Le script crée `~/.claude-accounts/compte-2/`, qui partage par liens symboliques les historiques, la mémoire, le registre des sessions en cours (les sessions des deux comptes peuvent s'écrire), `settings.json`, `CLAUDE.md`, les skills, plugins et hooks de `~/.claude`. Le compte garde ses propres identifiants et son `.claude.json`. On peut le relancer sans risque, par exemple après une mise à jour de Claude Code qui ajoute un écran de premier lancement.
- La connexion ouvre le navigateur par défaut, souvent connecté au premier compte : il faut copier l'URL affichée dans une fenêtre de navigation privée connectée au second compte.
- Le serveur repère les comptes à chaque lancement, sans redémarrage. Une nouvelle session Claude part, parmi les comptes sous 90 % (fenêtre 5 h ou semaine), sur celui dont la semaine se réinitialise la première, pour ne pas perdre de quota ; sauf si le formulaire en impose un. Si tous dépassent 90 %, elle part sur le moins chargé.
- Une reprise reste sur le compte d'origine tant qu'il est sous 90 % et connecté ; sinon elle passe sur un autre compte et continue la même conversation.
- Quand une connexion expire, la jauge du compte affiche la commande de reconnexion.

## Plusieurs machines

Un Cerebro peut piloter les sessions d'autres instances, par exemple celle d'un MacBook
resté à la maison. Le serveur local sert de passerelle : il relaie `/m/<id>/api/*` et
`/m/<id>/ws/*` vers l'instance distante en ajoutant le jeton de celle-ci, qui ne quitte
jamais le serveur. Chaque machine garde ses agents, sa base et son intégration Slack.

**Réseau : Tailscale.** Installez [Tailscale](https://tailscale.com) sur chaque machine
avec le même compte, activez MagicDNS, puis sur chaque machine :

```sh
# ~/.cerebro/env (chmod 600) : CEREBRO_BIND_TOKEN=<secret robuste>
tailscale serve --bg 4317
```

Cerebro reste à l'écoute sur `127.0.0.1`, et Tailscale l'expose en HTTPS sur
`https://<machine>.<tailnet>.ts.net`, uniquement pour vos appareils. L'URL est la même
sur le réseau local et à l'extérieur, aucun port n'est ouvert sur la box, et un
téléphone avec Tailscale y accède aussi. Renseignez cette URL dans `CEREBRO_PUBLIC_URL`
pour que les liens Slack fonctionnent partout.

**Téléphone perdu.** Retirez l'appareil dans la console d'administration Tailscale (page Machines) : il ne joint plus le tailnet. Générez ensuite un nouveau secret (`openssl rand -hex 32`), remplacez `CEREBRO_BIND_TOKEN` dans `~/.cerebro/env` et redémarrez Cerebro. Le cookie `cerebro_token` contient le jeton lui-même : le changer invalide tous les cookies déjà émis, y compris celui de la WebView de l'app Android, et chaque navigateur affiche de nouveau l'écran « Token requis ». Reportez le nouveau jeton dans le `remotes.json` des autres machines qui déclarent celle-ci, sinon leur passerelle répond 502. Les sessions en cours continuent : leurs hooks ont leur propre jeton.

**Déclarer les machines distantes** dans `$CEREBRO_DATA_DIR/remotes.json` (`chmod 600`,
relu à chaque requête, sans redémarrage) :

```json
[
  { "id": "mac", "name": "MacBook", "url": "https://macbook.tailnet.ts.net", "token": "<CEREBRO_BIND_TOKEN du Mac>" }
]
```

L'`id` (`a-z`, `0-9`, `-`) apparaît dans l'URL (`#/m/mac/…`). Des pastilles dans
la barre du haut, et sous la barre du haut de la vue mobile, basculent l'interface d'une machine à l'autre. Elles indiquent si
chaque machine est en ligne et combien de sessions attendent une réponse. Les alertes
des machines non affichées déclenchent aussi la notification du navigateur et le bip.
Seules les routes de l'interface sont relayées, d'après une liste blanche (`server/remotes.ts`) : les routes
d'agents (`/api/hook`, `/api/notify`, `/api/backlog`, `/api/session-tasks`), `/api/auth` et `/api/peer/sync`
restent locales, et un chemin contenant un séparateur encodé ou un segment `..` est refusé. Un jeton refusé ou une
machine injoignable renvoie une erreur 502 explicite.

**Nom d'une machine distante.** Cerebro limite et garde en cache la résolution du nom des machines de
`remotes.json` : une seule à la fois, toutes machines confondues. Un nom qui ne se résout plus (MagicDNS en panne,
machine renommée) ne retarde donc pas les autres résolutions du serveur, celle de slack.com comprise. Un nom
résolu est gardé 1 min. Un échec est gardé 1 min, puis 2, 4 et 5 min au plus après chaque nouvel échec : d'ici là,
la pastille de la machine reste hors ligne et ses requêtes échouent aussitôt (502 dans l'interface, « indisponible
(Nom … non résolu (EAI_AGAIN)) » dans les réponses Slack). Une fois le DNS réparé, la machine redevient joignable au
plus tard à la fin de ce délai, sans redémarrage. Si MagicDNS ne répond plus
(`dig @100.100.100.100 <machine>.<tailnet>.ts.net` sans réponse), redémarrez `tailscaled`
(`sudo systemctl restart tailscaled`) ou ajoutez à `/etc/hosts` le nom de la machine avec son IP Tailscale
(`tailscale status`). Gardez le nom dans l'URL de `remotes.json` : le certificat HTTPS de `tailscale serve` est émis
pour ce nom, pas pour l'IP.

**Slack partagé entre machines.** Si plusieurs machines utilisent le même bot Slack, les instances échangent toutes les 15 s la liste de leurs projets via `POST /api/peer/sync`. Il suffit qu'une seule des deux déclare l'autre dans `remotes.json`. Un projet est commun quand il porte le même nom et le même `origin` git (`git@host:a/b.git` et `https://host/a/b` sont équivalents) :

- une seule machine a la main sur le projet. Elle envoie sur Slack les résultats des opérations qu'elle lance (pushes, commits, commandes, exécutions d'epic, councils) ; la machine qui n'a pas la main n'envoie pas les siens, et aucune autre ne les envoie à sa place : un résultat reste sur la machine qui l'a produit. Quand le projet apparaît sur une deuxième machine, la machine dont le projet est le plus récent (créé ou renommé en dernier) prend la main automatiquement. Un avertissement s'affiche des deux côtés, et un message Slack est envoyé ;
- le switch « Slack » de la vue projet permet de prendre la main à tout moment depuis l'autre machine. On ne peut pas rendre la main : il faut la prendre ailleurs. La machine qui perd la main n'envoie plus les résultats de ses opérations. Elle continue d'envoyer ses alertes de session et de suivre leurs fils ;
- si un projet du même nom pointe vers un autre dépôt, aucune machine n'a la main : chacune envoie les résultats de son propre projet, sans avertissement.

L'état est conservé dans `$CEREBRO_DATA_DIR/peers.json`, et l'identifiant de l'instance
dans `instance-id`. Le nom affiché pour chaque machine vient de `CEREBRO_MACHINE_NAME`
(par défaut le nom d'hôte).

**Versions.** Cerebro suit [SemVer](https://semver.org) : la version de `package.json`
(validée au démarrage) s'incrémente en MAJEURE pour tout changement incompatible du contrat
entre instances (échange `/api/peer/sync`, routes relayées par `/m/<id>/…`, formats lus par
l'UI d'une autre machine), en MINEURE pour une fonctionnalité et en CORRECTIVE pour un correctif.
`npm run release -- <major|minor|patch>` l'incrémente (dépôt propre exigé) et commite « Version : X.Y.Z » avec le tag `vX.Y.Z` ; le serveur lit la version au démarrage, il faut le relancer.
`GET /api/version` la renvoie avec le commit git court (`CEREBRO_COMMIT` le remplace hors dépôt
git), affiché en métadonnée de build (`1.0.0+54dea61`). Elle est transmise dans `/api/peer/sync`.
Même version majeure = compatible (en `0.y.z`, même `0.y`). La barre d'état affiche la
version locale, et chaque pastille de machine distante un indicateur : rien (même version),
`≈` (autre version, même majeure), `⚠` (incompatible) ou `v?` (version inconnue :
instance antérieure ou injoignable). Une machine incompatible refuse l'échange (409) : la
coordination Slack avec elle est suspendue, et un bandeau rouge s'affiche quand on la consulte.

**macOS.** [`scripts/cerebro.plist`](scripts/cerebro.plist) est un agent launchd. Adaptez
`WorkingDirectory`, copiez-le dans `~/Library/LaunchAgents/`, puis lancez
`launchctl load ~/Library/LaunchAgents/cerebro.plist`. Il démarre Cerebro sous
`caffeinate -s`, qui empêche la veille sur secteur. Un MacBook capot fermé sans écran
externe se met tout de même en veille et devient injoignable.

## Android

L'app de `android-app/` est une enveloppe Capacitor qui ouvre la vue mobile `/mobile` servie par Cerebro, à travers Tailscale (section précédente). Elle n'embarque pas la page : une évolution de la vue mobile arrive sans reconstruire l'APK. Seuls un changement d'URL ou du projet natif en demandent un nouveau.

Cerebro sert la vue mobile depuis `web/dist`, que `npm run dev` ne reconstruit pas. Le hook `scripts/pre-push` lance `npm run build` à chaque push de master vers origin, et refuse le push si le build échoue. Installez-le une fois par clone : `ln -s ../../scripts/pre-push .git/hooks/pre-push`.

Prérequis de build : un JDK 21 (`sdk install java 21.0.12-tem`) et le SDK Android dans `~/Android/Sdk`. Décompressez les [command line tools](https://developer.android.com/studio#command-line-tools-only) dans `~/Android/Sdk/cmdline-tools/latest`, puis installez la plateforme ; Gradle télécharge lui-même les build-tools au premier build.

```sh
~/Android/Sdk/cmdline-tools/latest/bin/android --no-metrics --sdk="$HOME/Android/Sdk" sdk install platform-tools "platforms;android-36"
```

Construction de l'APK :

```sh
cd android-app
npm install
export JAVA_HOME=~/.sdkman/candidates/java/21.0.12-tem ANDROID_HOME=~/Android/Sdk
export CEREBRO_MOBILE_URL=https://<machine>.<tailnet>.ts.net/mobile
npm run apk
```

`npm run apk` écrit `www/index.html`, la page « Cerebro injoignable » affichée quand la vue mobile ne charge pas, puis lance `cap sync android` et `./gradlew assembleDebug`. Sans `CEREBRO_MOBILE_URL`, la commande échoue. L'APK sort dans `android/app/build/outputs/apk/debug/app-debug.apk`.

Installation : Tailscale doit tourner sur le téléphone, avec le même compte. Envoyez l'APK par `tailscale file cp android/app/build/outputs/apk/debug/app-debug.apk <téléphone>:`, ouvrez le fichier reçu sur le téléphone et autorisez l'installation depuis cette source. Au premier lancement, saisissez `CEREBRO_BIND_TOKEN` ; le cookie le garde ensuite. L'app exclut ses données de la sauvegarde Android et du transfert vers un nouveau téléphone : après une restauration ou un changement d'appareil, saisissez de nouveau le jeton.

Conservez `~/.android/debug.keystore`, créé au premier build : il signe l'APK, et Android refuse une mise à jour signée par une autre clé. Sans lui, il faut désinstaller l'app puis ressaisir le jeton.

## Service systemd utilisateur

Le fichier [`scripts/cerebro.service`](scripts/cerebro.service) est un exemple
d'unité utilisateur. Adaptez impérativement `WorkingDirectory`, puis installez-le :

```sh
mkdir -p ~/.config/systemd/user
cp scripts/cerebro.service ~/.config/systemd/user/cerebro.service
systemctl --user daemon-reload
systemctl --user enable --now cerebro.service
systemctl --user status cerebro.service
```

Après une modification du code, reconstruisez le front avec `npm run build`, puis
utilisez `systemctl --user restart cerebro.service`. Pour conserver les services
utilisateur sans session ouverte, l'administrateur peut activer le linger avec
`loginctl enable-linger "$USER"`.

## Désinstallation

Hors de son dossier de données et de l'éventuelle unité systemd, Cerebro n'écrit
que le hook Grok `~/.grok/hooks/cerebro.json` et le plugin agy `~/.gemini/config/plugins/cerebro/`, réécrits à chaque démarrage du serveur et jamais
retirés automatiquement. Arrêtez d'abord Cerebro (et le service systemd s'il est
installé), puis supprimez ces hooks et, si vous ne conservez rien, les données :

```sh
systemctl --user disable --now cerebro.service   # si le service est installé
rm -f ~/.config/systemd/user/cerebro.service
rm -f ~/.grok/hooks/cerebro.json
rm -rf ~/.gemini/config/plugins/cerebro
rm -rf ~/.cerebro                                # $CEREBRO_DATA_DIR : données, sauvegardes, logs, worktrees (irréversible)
```

Après suppression des worktrees, `git worktree prune` nettoie leurs références
dans chaque dépôt concerné.

## Limites connues

- Les TUI évoluent : la détection visuelle peut manquer un nouveau dialogue ou
  prendre un texte ressemblant à une question pour une confirmation.
- Un holder tué brutalement ne peut pas préserver son PTY ; la session est marquée
  terminée après les tentatives de reconnexion. La reprise dépend alors de
  l'identifiant de session fourni par l'agent.
- Les notifications OSC de Codex dépendent aussi de sa gestion du focus terminal.
- Cerebro est conçu pour un utilisateur de confiance. Un jeton protège l'accès
  réseau, mais ne remplace pas TLS ni un reverse proxy correctement configuré.
- Les agents tournent sous le même utilisateur que le serveur. Cerebro retire les
  variables `CEREBRO_*` de leur environnement et de celui du holder, mais un agent
  peut lire `$CEREBRO_DATA_DIR/env` ou tout autre fichier de l'utilisateur : seule
  une isolation par utilisateur ou par bac à sable protège réellement ces secrets.

## Dépannage

Vérifiez d'abord que l'exécutable de l'agent est présent avec `which claude`,
`which codex`, `which grok` ou `which agy`. Les sorties brutes des terminaux se trouvent dans
`$CEREBRO_DATA_DIR/logs/` (par défaut `~/.cerebro/logs/`). Le journal
`$CEREBRO_DATA_DIR/hooks.jsonl` contient chaque événement reçu avec son agent, son
type et sa charge utile ; c'est la source principale pour diagnostiquer une attente
non détectée. Il tourne par taille : au-delà de 20 Mo, il est renommé en
`hooks.jsonl.1` (les archives précédentes glissent vers `.2` puis `.3`) et la plus
ancienne est supprimée, soit au plus 80 Mo au total. Avec systemd, consultez aussi les logs avec :

```sh
journalctl --user -u cerebro.service -f
```

Les erreurs propres aux holders se trouvent dans
`$CEREBRO_DATA_DIR/sessions/<id>.holder.log`. Pour repérer des holders devenus
orphelins d'une base supprimée ou déplacée :

```sh
pgrep -af server/holder.ts
```

Après avoir vérifié les identifiants affichés, envoyez `SIGTERM` uniquement aux
PID concernés avec `kill <pid>`. Pour revenir globalement au comportement où
l'arrêt de Cerebro termine toutes les sessions, définissez
`CEREBRO_KILL_ON_EXIT=1` dans l'environnement du serveur.

## Commits automatiques

Un clic sur **Commit / push** collecte les changements, prépare les messages,
crée les commits et les pousse. La fenêtre affiche l'avancement puis les titres,
hashes, exclusions et résultats par remote ; aucun formulaire ou JSON à remplir.
Le bouton **Créer le commit** d'une copie de travail crée les commits sans push.

Les conversations historiques utilisent le dossier partagé du projet. Leur bouton
porte donc le nom **Commit / push du projet**, accompagné de la mention « Dossier
partagé avec les autres conversations » : le clic vise explicitement tous les
changements du projet. Pour une conversation isolée, l'action reste limitée à sa
copie. Le périmètre est annoncé avant lancement et rappelé dans le suivi.

Dans l'espace **Git**, le bouton **Commit…** d'un dépôt lance la création des commits selon le **Découpage** du projet, sans push : un seul commit, ou un commit par intention. Le découpage se règle dans la carte **Commit et push** de l'espace **Réglages**, comme le champ **Message** qui mémorise l'agent, le modèle et l'effort. Le bouton **Push** envoie ensuite les commits. Ces réglages sont indépendants de ceux des sessions et du choix du dossier de travail. La migration initialise les réglages de commits avec l'agent, le modèle et l'effort déjà enregistrés pour le projet, puis les conserve séparément. Un changement d'agent remet le modèle et l'effort au défaut pour ne pas transmettre ceux de l'ancien agent. La carte **Résolution des conflits** règle de même l'agent, le modèle, l'effort et le mode de la session lancée par **Résoudre avec l'IA** (par défaut Claude en mode auto).

Le serveur collecte HEAD, les diffs, l'index préexistant et les derniers messages.
Les fichiers suspects, générés, contenant un secret reconnu ou dont
l'attribution à une session est incertaine sont écartés de l'automatisme et
signalés. Ils ne sont pas envoyés au modèle. Les binaires éligibles entrent en
entier dans le commit. Le modèle reçoit leur résumé Git et le scanner inspecte
les lignes ajoutées des diffs texte. L'API de commit propre à une session historique refuse de deviner
son périmètre ; la fenêtre permet alors de choisir explicitement l'action sur le
projet entier, sans quitter la conversation.

Un faux positif du scanner (jeton factice dans un test, clé d'exemple) peut être
inclus par une dérogation explicite. Dans les diffs d'une copie de travail, un
fichier « secret détecté » liste les motifs reconnus (ligne, type, extrait masqué)
et propose une case distincte, décochée par défaut et confirmée par une boîte de
dialogue : « Ce n'est pas un secret réel (donnée de test, exemple) : inclure malgré
la détection ». La dérogation vaut pour ce fichier, pour le diff exact affiché et
pour les commits lancés depuis cet affichage : si le fichier change ou si l'examen
expire (une heure), il est de nouveau exclu. Un fichier qui porte aussi un autre avertissement (`.env`,
`credentials`, `id_rsa`…) exige en plus la case « Examiné ». Une fois incluse, la
dérogation transmet ce diff au modèle qui rédige le message et le commit part avec le
push suivant ; elle est rappelée dans la fenêtre du commit et dans le journal des
opérations. Le scanner ne prétend toujours pas détecter tous les secrets : sans
dérogation, rien ne change.

Seule la rédaction et le regroupement des messages demandent une inférence.
L'agent reçoit les diffs éligibles et les conventions du log, sans accès en écriture
au projet. La réponse structurée est vérifiée : chaque fichier doit apparaître
exactement une fois, et aucun fichier inconnu n'est accepté. Cerebro construit et
exécute le plan en code. Sur un dépôt propre, le push est direct, sans inférence.
La préparation est annulable et limitée à deux minutes. Fermer la fenêtre ne
relance ni n'arrête l'opération ; les doubles clics rejoignent l'exécution existante.
Les résultats et identifiants de lancement sont persistés. Après redémarrage,
une opération inachevée est indiquée comme interrompue, sans rejeu automatique.

L'API de plans explicites reste disponible (`prepare-commit`, `commit`) pour
un plan fourni sans inférence : `snapshotId`, `commits:[{message,selection}]`,
`acknowledged`, `overrides` (facultatif, `[{path,snapshotId}]` : dérogation au
scanner de secrets, valable seulement si ce snapshot a montré exactement le diff
actuel du fichier) et `push`. Une sélection vaut `{path,all:true}` ou
`{path,hunks:[identifiants]}`. Un plan expire après une heure ou un redémarrage ;
tout changement de HEAD, de l'index ou du worktree impose une nouvelle collecte.
Une seconde exécution est refusée.

L'exécuteur prépare les arbres dans des index temporaires, vérifie avant mutation
que les changements préexistants dans l'index peuvent être préservés et prend un
verrou sur l'index réel. Un conflit avec un hunk déjà indexé arrête le plan avant le
premier commit. Les hooks et la configuration Git (dont la signature) s'appliquent.
Chaque commit est vérifié (arbre, parent, hash et titre) ; un hook en échec ou une
modification concurrente interrompt l'exécution. Les commits déjà réussis restent
présents et sont affichés ; il n'y a aucun rollback automatique des hooks ou commits.
Les hooks qui modifient eux-mêmes le contenu du commit nécessitent une vérification
manuelle lorsqu'ils changent la sélection prévue. `push:true` utilise le push
serveur et affiche ses résultats par remote, y compris avec des exclusions laissées
dans le worktree. Le push seul, sur un dépôt propre, ne lance aucune session.

## Choisir le dossier de travail par projet

Dans la carte **Sessions par défaut** de l'espace **Réglages**, le réglage **Travail des conversations** permet à chaque projet de choisir entre :

- **Copie isolée par conversation** : un worktree et une branche par nouvelle conversation, puis intégration du travail au projet.
- **Dossier du projet** (défaut d'un nouveau projet ; un projet déjà enregistré garde son mode) : les nouvelles conversations utilisent le chemin du projet et la branche qui y est déjà sélectionnée, sans créer de worktree, de branche ou de copie des fichiers. Ce mode convient aux tests liés à un chemin précis et au développement séquentiel sur une branche de longue durée.

En mode **Dossier du projet**, Cerebro ne change pas la branche et ne la supprime
pas quand une conversation est supprimée. Plusieurs conversations peuvent
reprendre le même travail dans ce dossier. Commit / push et code review portent
explicitement sur le projet entier ; les changements ne sont pas attribués
individuellement aux conversations.

Le choix est persistant et indépendant des réglages LLM. Il s'applique aux
nouveaux contextes de travail : conversations indépendantes et première étape
d'un nouvel epic. Dès qu'un epic a commencé, son dossier est conservé pour
toutes ses étapes et corrections, même lancées individuellement, ainsi que ses
reviews. Une commande qui commence un epic établit son contexte dans le dossier
du projet. Une conversation existante conserve aussi son dossier lors
d'une reprise, même si le réglage du projet a changé depuis. Les copies isolées
déjà présentes restent accessibles dans l'inventaire. Les anciens projets
conservent l'isolation à la migration tant que ce choix n'est pas modifié.

Si un ancien epic a utilisé plusieurs dossiers, sa reprise reste bloquée jusqu’au
choix explicite d’un dossier dans sa fiche. Cerebro présente les branches, les
fichiers modifiés et les sessions de chaque copie. Le choix conserve ce dossier
pour les prochaines étapes ; il ne fusionne aucun fichier, ne valide aucune tâche
et ne relance pas l’epic. Vérifiez les copies, choisissez le dossier, puis utilisez
« Reprendre et recalculer ». Une étape interrompue dans une autre copie est
relancée dans le dossier choisi.

## Provenance des sessions

En mode isolé, une nouvelle session sur un dépôt Git avec un commit démarre dans un worktree
et une branche `cerebro/session-<id>` dédiés, sous le dossier de données Cerebro.
Git crée et peuple ce worktree. Cerebro y restaure ensuite l'index capturé et ne
reporte que les fichiers modifiés ou non suivis du projet source ; il ne recopie
plus l'ensemble des fichiers déjà restaurés par Git. Les fichiers ignorés
ordinaires utiles à la configuration locale restent disponibles ; les autres
répertoires ignorés (sorties générées, caches) sont omis. Les gros répertoires de dépendances
`node_modules`, `.venv`, `venv` et `vendor` sont liés au répertoire source au lieu
d'être copiés et ne participent ni aux empreintes ni à l'inventaire des changements.
Ils sont donc partagés et non isolés en écriture : une installation ou une mise à
jour de dépendances depuis la session modifie aussi ceux du projet source.
Le graphe de connaissances du code `graphify-out/` (Graphify), s'il existe à la
racine du projet, est au contraire copié, sans son marqueur `.graphify_root` qui
désigne le projet source : la session interroge le graphe et le met à jour dans
sa copie (`graphify update .`) sans toucher à celui du projet.
Aucun changement du worktree ou de l'index source n'est appliqué. Une modification
du projet pendant la préparation annule le lancement. Les sous-modules, conflits
d'index et fichiers spéciaux ne sont pas isolés : le lancement est refusé
explicitement, sans démarrer l'agent. Le dossier de données doit être hors du dépôt.

La provenance est enregistrée en base avant le lancement du terminal : chemin,
branche, HEAD de base, empreintes initiales et fichiers initialement modifiés.
La reprise retrouve cet espace après redémarrage. Dans le menu « … » de l'en-tête de la session, la ligne
**Dossier** indique l'espace utilisé (`copie isolée`, `dossier du projet` ou
`provenance inconnue`) ; « Provenance des changements » en ouvre le détail : chemin, changements et commits
du premier parent de sa branche. Les fichiers déjà modifiés au départ nécessitent une sélection manuelle ;
ils ne sont jamais attribués automatiquement. Un changement de branche ou une base
réécrite rend le périmètre incertain ; les merges sont également signalés incertains.

L'isolation sépare les éditions de deux sessions, même sur le même fichier, et
les éditions humaines faites dans le projet source. Elle établit un **périmètre
d'espace de travail**, pas l'identité de l'auteur. Un humain ou un outil qui édite
directement cet espace fait partie de ce périmètre et ses changements doivent être
vérifiés explicitement. Les liens symboliques restent des liens ; leurs cibles
externes et les chemins absolus utilisés par un agent ne sont pas isolés. Ce
mécanisme n'est pas un sandbox. Les changements de la session n'apparaissent pas
automatiquement dans le projet source : leur intégration par merge/cherry-pick
reste une décision explicite. Les worktrees et branches sont conservés même après
suppression de la session pour ne jamais supprimer du travail non intégré.

Les sessions historiques continuent dans leur répertoire d'origine, ainsi que les
projets sans Git ou sans commit initial. Leur provenance reste **inconnue** :
Cerebro ne reconstruit pas un propriétaire à partir du diff global. Les opérations
sur ces sessions exigent une sélection explicite.

Les actions Git d'une session utilisent cette provenance. Le commit automatique
écarte les fichiers initiaux ou incertains ; l'API de plans explicites exige une
sélection manuelle avec confirmation dans `acknowledged` pour les inclure.
Les sessions historiques suivent la même règle pour tous leurs changements.
Les commits passent par l'exécuteur serveur, même
si la session est arrêtée. La review démarre une session de raisonnement avec les
diffs sélectionnés et les hashes des commits attribués retenus ; elle ne demande
plus à l'agent de reconstruire le périmètre. Une sélection obsolète est refusée.

Le périmètre des reviews de dépôt est également préparé par le serveur :
changements non commités (index, worktree et fichiers non suivis), sinon commits
en avance sur l'upstream capturé, sinon dernier commit sans upstream. Un dépôt
vide ou aligné sans changement affiche un périmètre vide et ne lance pas d'agent.
Les références, chemins, commits et diffs sont affichés avant lancement. HEAD,
branche, index, worktree et upstream sont revérifiés avant le démarrage du terminal.
Les trois agents reçoivent le même contexte ; une commande personnalisée comme
`/code-review` peut être saisie dans les instructions, avec ce périmètre ajouté
par le serveur. La collecte ne lance aucun modèle. Le raisonnement sur les bugs et
la lecture du code environnant restent confiés à l'agent.

## Findings structurés

Pendant une review, l'agent peut envoyer sur l'entrée standard de
`cerebro-findings` un JSON `{title, findings:[{id,title,severity,file,line,problem,
scenario,expectedFix,dependsOn:[],taskDependencies:[]}]}`. `severity` vaut
`critical`, `high`, `medium` ou `low` ; `dependsOn` référence des findings du même
rapport et `taskDependencies` des tâches existantes du projet. Le rapport peut
également être collé dans l'onglet **Findings** de l'inspecteur d'une session ;
le badge de l'onglet compte les findings restant à importer.
Chaque finding présente sa gravité, son emplacement, le problème, le scénario
et le correctif attendu dans une carte distincte.

Dans les listes de sessions, un lien orange **N findings de review à traiter**
ouvre directement ce panneau. Le total figure aussi dans l'en-tête de l'epic,
même replié, et la review reste dans **À traiter**, y compris après l'arrêt de
sa session. La simple consultation ne supprime pas ce signal : chaque import
réduit le compteur et tous les indicateurs de findings disparaissent quand
tous les rapports de la session sont exploités. Les reviews concernées sont
exclues de la purge des sessions en sommeil tant qu'il reste des findings.
La publication d'un nouveau rapport déclenche également une notification de
bureau selon vos préférences ; un rapport renvoyé à l'identique ne la répète pas.

Sélectionnez les findings, choisissez leur destination, puis cliquez **Ajouter
la sélection à cet epic** ou **Enregistrer la sélection dans un nouvel epic**.
Le choix de destination (deux boutons : à la suite de l'epic, ou nouvel epic) et le bouton d'import sont regroupés au pied du rapport, côte à côte sur grand écran et l'un sous l'autre sur petit écran.
Pour une session liée à un epic, la destination proposée est la suite de cet
epic ; sinon, un nouvel epic est créé. La destination est conservée après le
premier import, y compris pour les sélections partielles suivantes.
Les tâches créées incluent le contexte autonome et la session source ; les
prérequis doivent aussi être sélectionnés ou déjà importés. Le rapport est limité
à 100 findings et 1 Mio. Les contenus incomplets/invalides restent dans le flux
habituel de discussion, sans import automatique. Un même rapport et les mêmes
findings ne créent aucune tâche en double, y compris après redémarrage. Cet import
ne lance ni agent ni nouveau tour de raisonnement.

## Tâches de commande sans agent

Le mode **Commande** de la saisie crée une tâche sans agent. Configurez
explicitement un JSON `{name, executable, args:[], cwd:".", timeoutSeconds:300}`,
puis sélectionnez cette commande pour créer une tâche. Sans commande
enregistrée, le formulaire JSON est ouvert. `cwd` est relatif et doit
rester dans le projet, y compris après résolution des liens symboliques. Les
arguments sont transmis tels quels ; aucun texte de tâche n'est converti en shell.
L'API accepte `execution:{type:"command",commandId,completion:"manual"}` ; les
anciennes tâches et les machines anciennes gardent `execution:{type:"llm"}`.

Le lancement crée une opération avec logs (dernier Mio), répertoire effectif,
durée et code de sortie. Le bouton d'arrêt et la limite de durée arrêtent le
groupe de processus. Un double lancement ou une dépendance inachevée est refusé.
Une commande réussie laisse la tâche **à valider** ; la clôture reste explicite.
Les opérations en cours lors d'un redémarrage sont marquées interrompues (résultat
inconnu), jamais relancées automatiquement. Sur Linux, le groupe encore identifié
par son identifiant d'opération est arrêté. Aucune session d'agent n'est créée.

## Ordonnancement des epics

Le serveur persiste chaque exécution d'epic et calcule l'ordre des dépendances.
Seule l'étape courante passe **en cours** ; les suivantes restent **à faire**.
Un agent reçoit une seule tâche et conserve `cerebro-backlog --done <id>` pour sa
clôture déclarée. Il peut signaler explicitement `--fail`, `--block` ou
`--await-validation <id> "raison"`. Une fin de tour, une session idle ou une sortie
ne clôt jamais une tâche. Un `--done` reçu pendant un tour attend aussi la fin du
tour avant l'enchaînement, pour éviter de lancer une vérification sur des éditions
encore en cours.

Une commande utilise par défaut `completion:"manual"` : son succès attend la
validation de la tâche. Dans un epic, `completion:"exit-zero"` est un critère
explicite d'avancement dès un code nul ; le résultat indique ce critère plutôt
qu'une validation métier. L'interface permet ce choix à la création. Après une
étape LLM réussie, les étapes suivantes héritent de son espace isolé (copié pour
une autre session LLM, utilisé directement pour une commande), afin de retrouver
les changements précédents sans les intégrer silencieusement au dépôt source.
Lorsque l'option **Même session LLM** (`singleSession:true`) est activée au
lancement ou en cours d'exécution, la première étape LLM reçoit la vue d'ensemble
de l'epic et sa conversation reste ouverte (`idle`) une fois l'étape validée :
l'ordonnanceur y envoie chaque étape LLM suivante (y compris après une commande
intercalée), sans fermer le terminal avant la fin de l'epic. Une étape finale de
review conserve néanmoins une session dédiée pour garder un regard neuf.

Un échec arrête l'enchaînement, y compris vers les branches indépendantes. Les
questions et validations restent visibles. Le panneau d'ordonnancement propose
arrêt et reprise. Une mutation du contenu, des dépendances ou de la composition
de l'epic recalcule automatiquement l'ordre des étapes ; seul un plan impossible
(cycle, prérequis hors epic non terminé) bloque jusqu'à « Reprendre et recalculer ». Les
prérequis hors epic doivent être terminés. Les lancements concurrents et les
lancements individuels de tâches réservées sont refusés. Après redémarrage, le
serveur retrouve l'étape enregistrée ; un résultat de commande inconnu devient un
échec interrompu et un tour LLM inachevé attend son résultat explicite. Aucun
lancement dont l'issue est incertaine n'est rejoué automatiquement.

## Notifications factuelles

Les résultats structurés des pushes, commits, commandes, exécutions d'epic et councils produisent leurs notifications en code, avec durée et statut effectif. Un council lancé depuis le web hors projet est notifié par la machine qui l'exécute. Un résultat est marqué notifié uniquement après confirmation de l'envoi par Slack ; un envoi en erreur (429, réseau, délai dépassé) est retenté après 30 s, 2 min puis 10 min tant que le résultat n'est ni vu ni notifié et date de moins de 24 h, puis au prochain redémarrage dans cette même fenêtre. Le succès d'une commande ou la fin d'un tour n'attestent pas la validation du travail. Les préférences existantes s'appliquent : résultats réussis via **idle**, échecs ou blocages via **waiting**, délai configurable et machine qui a la main sur le projet. Les résultats vus dans leur panneau avant l'envoi annulent l'alerte ; leur identifiant et leur notification sont persistés pour éviter les doubles envois. Un résultat provenant d'une session rejoint son fil existant, sans remplacer une question restée sans réponse.

Les alertes de fin de tour incluent la durée enregistrée. Un résultat déjà relayé
sur Slack ou un message personnalisé de l'agent supprime l'alerte factuelle
redondante. Une nouvelle question reste notifiable. Les consignes des agents
réservent désormais `cerebro-notify` au contexte supplémentaire et aux questions
bloquantes, dont la formulation reste du ressort de l'agent. Aucun modèle n'est
appelé pour produire ces notifications.

Le protocole entre machines passe à **2**, car le lancement d'epic renvoie une
exécution serveur au lieu d'une session unique. Mettez à jour les instances
ensemble avant de reprendre les opérations entre machines ; les anciennes données
et sessions sont migrées/conservées, mais une instance au protocole 1 n'est pas
relayée comme si elle supportait l'ordonnanceur.

## Espace Réglages

L'espace **Réglages** du rail rassemble ce que les en-têtes, les fenêtres et la barre d'état réglaient chacun de leur côté. Un menu liste les cartes et saute à celle qu'on clique ; le champ « Chercher un réglage… » filtre le menu et les cartes sur leur titre et sur les mots de leurs réglages (Échap l'efface). Deux colonnes se lisent côte à côte : Projet, pour le projet de l'onglet courant, et Machine. Quand la zone de travail est large, le menu occupe la colonne de gauche ; moyenne, il passe au-dessus des deux colonnes ; de moins de 760 px, tout s'empile. Avec la portée « Tous », la colonne Projet invite à choisir un projet dans la barre du haut.

Un choix s'enregistre au clic et un texte libre à la sortie du champ. Le nom et le dossier du projet gardent leur bouton « Enregistrer » : « Parcourir » réécrit le champ à chaque dossier traversé, et un enregistrement automatique déplacerait le projet sans que personne l'ait décidé. Chaque réglage montre la valeur du serveur : si l'enregistrement est refusé, le message s'affiche sous le réglage et la valeur du serveur revient. Les enregistrements d'un même projet se suivent un par un.

Cartes du projet :

- Général : nom, dossier, couleur, épingle sur sa machine, pause, VS Code.
- Sessions par défaut : agent, modèle, effort, mode, prompt et dossier de travail.
- Commit et push : découpage, agent, modèle et effort du message, push automatique.
- Résolution des conflits : agent, modèle, effort et mode de la session « Résoudre avec l'IA ».
- Copies de travail : chemins régénérables.
- Council : le projet suit les réglages globaux ou a les siens.
- Slack du projet : ce que Cerebro poste pour ce projet, avec la prise de main Slack d'un projet présent sur plusieurs machines.
- Extensions : celles qui sont actives par défaut dans le projet.
- Supprimer le projet.

Cartes de la machine :

- Comptes LLM : jauges, réinitialisations, mises à jour des CLI.
- Slack : alertes et fils surveillés.
- Notifications et son : propres à ce navigateur, avec « Silence pendant les réunions Outlook » (ni bip ni notification pour les sessions pendant une réunion en cours ; les alertes restent comptées).
- Signalement de bug : affiche ou masque, dans ce navigateur, le bouton flottant qui envoie à une session du projet Cerebro un texte, une capture d'écran, des images et l'adresse de la page. La capture est dessinée à partir de la page, sans demander d'autorisation au navigateur.
- Agenda Outlook : minutes de rappel avant une réunion, bip et notification de ce navigateur, message direct Slack envoyé par le serveur une fois par réunion (décoché par défaut quand d'autres machines sont déclarées : à activer sur une seule machine).
- Trust.
- Machines : version et compatibilité des pairs.

La carte Topics arrive avec son lot. Les encadrés « Portée » (la machine fixe les plafonds, le projet les valeurs par défaut, une tâche ses valeurs, le lancement le compte et les options Claude, jamais mémorisés) et « Rassemble ici » (où est passé chaque ancien écran) complètent le menu : sous lui quand l'espace est large, sous les colonnes sinon.

La barre d'état garde ses raccourcis (Slack, Son, Notif, Trust, Extensions, jauges). Elle et les cartes de la machine lisent le même état : un réglage modifié dans une carte s'affiche aussitôt dans la barre d'état.

## Espace Git

L'espace **Git** du rail réunit trois tableaux pour l'onglet courant : un projet, ou **Tous**.

**Dépôts** : une ligne par projet, avec sa branche, son écart avec l'upstream (↑ commits à pousser, ↓ commits à tirer), ses fichiers modifiés, son dernier commit et sa date, ses sessions actives (⚠ quand l'une attend une réponse) et sa CI. **Push**, **Pull**, **Commit…**, **Review** et **VS Code** agissent sur le dépôt de la ligne ; un bouton grisé dit pourquoi dans son infobulle. **Actualiser** relit tous les dépôts. **Tout tirer** ouvre une fenêtre qui lance le pull de chaque dépôt ayant des commits à tirer et dont le pull n'est pas bloqué, et donne le compte rendu de chacun. « Dernier commit » et « Quand » restent en tiret quand la machine ne les sert pas. Une flèche en tête de ligne la déplie sur les fichiers modifiés, les commits à pousser et à tirer, et ce qui arrêterait un commit automatique (sessions qui travaillent dans le dossier du projet, fichiers déjà indexés) ; une seule ligne est dépliée à la fois et ses listes de commits se relisent toutes les 10 secondes. **Commit…** applique le découpage du projet (un seul commit, ou un commit par intention) et son infobulle le dit.

La colonne **CI** vient des surveillances de pipelines des sessions du projet : la cible la plus grave (échec, puis en cours, puis réussi) avec « +N » pour les autres cibles en échec, un tiret quand rien n'est surveillé. Une cible compte par sa surveillance la plus récente : un échec ne compte plus dès qu'une surveillance plus récente de la même cible existe.

**Copies de travail** : une ligne par copie, décrite plus bas. **Pipelines surveillés** : les surveillances en cours de la portée, avec leur durée écoulée, puis les surveillances terminées des 48 dernières heures (état final, durée, jobs en échec en liens, remise du résultat à la session : date, « en attente » ou « non remise »). Les surveillances se créent par `cerebro-pipeline-watch add`, jamais depuis l'interface.

Hors de cet espace, trois endroits comptent les mêmes copies : le badge de l'entrée Git du rail, l'indicateur **copies à intégrer** de l'accueil et les lignes « à intégrer » de son panneau « Git et pipelines ». Elles listent les copies de conversations de la portée dont la ligne propose l'action « Intégrer » et dont l'intégration est prête (État « Prêt à intégrer »), échouée ou interrompue ; la pastille du panneau nomme alors l'échec ou l'interruption à la place de « à intégrer ». Une copie au travail non enregistré, aux conflits prévus ou aux changements à examiner n'est pas comptée, son action étant une autre. Une intégration bloquée (une session au travail dans la copie, un dossier cible qui n'est pas propre) ou en cours ne l'est pas non plus : son bouton « Intégrer » est grisé. L'indicateur « pipelines en échec » compte les cibles dont la dernière surveillance s'est terminée en échec depuis moins de 48 heures, avec la règle de la colonne CI ; chacune a sa ligne rouge « en échec » dans le panneau, en lien vers la session qui la surveillait. Les nombres ne sont dessinés qu'à partir de 1, et le panneau écrit l'erreur quand l'inventaire des copies est illisible.

Le cadre lit l'inventaire de toutes les copies toutes les 30 secondes tant que la page est visible, une seule fois pour le rail, l'accueil et son panneau ; le serveur calcule alors l'état Git de chaque copie, comme pour l'espace Git. L'espace Git relit cet inventaire après chaque action sur une copie, si bien que les nombres suivent sans attendre le prochain relevé.

## Espaces Agenda et Topics

L'espace **Agenda** du rail montre le jour, la semaine (du lundi au dimanche), le mois ou la liste de l'agenda de la machine : les réunions de son calendrier (`CEREBRO_CALENDAR_ICS_URL`, voir Configuration), les exécutions de ses éléments planifiés, les éléments de la todo-list placés dans la grille et les sessions qu'aucun élément n'a lancées, une colonne par jour, de 9 h à 20 h.
La nuit et la soirée sont deux bandes resserrées qui listent en puces ce qui tombe hors de ces heures ; une exécution qui chevauche une réunion partage sa colonne, et les sessions ont une bande étroite à droite de la leur.
La barre porte « Aujourd'hui », les flèches, le titre (« 14 – 20 décembre 2026, semaine 51 »), le choix Jour | Semaine | Mois | Liste, « Planifier », les rappels (Bip et Notif pour ce navigateur, Slack pour la machine) et les filtres : réunions Outlook, exécutions récurrentes ou ponctuelles, sessions non planifiées, entrées passées.
La colonne de gauche porte un mini-calendrier, le flux Outlook, les prochaines entrées, les exécutions non lancées de la semaine écoulée (chacune avec « Lancer maintenant »), les tâches planifiables, la todo-list et les modèles récurrents (une ligne ouvre l'éditeur du modèle).
Un clic sur un bloc, une ligne de la liste ou une ligne de la colonne l'ouvre dans l'inspecteur à droite : pour une réunion le jour, l'horaire, la durée, le lieu et le rappel prévu (5 minutes avant par défaut, réglable, tant qu'elle n'a pas commencé) ; pour une exécution son élément, son projet, son heure prévue, son déroulement et le lien de sa session ; pour un élément de la todo-list son horaire ; pour une session son projet, son agent, son état et le lien de la session.
L'inspecteur d'une exécution propose « Modifier l'élément », « Lancer maintenant », « Confirmer le lancement » (exécution qui attend une confirmation) et « Sauter cette exécution » ; celui d'un élément de la todo-list propose sa durée (15 à 120 minutes) et « Retirer de la grille ».
« Planifier » (barre) et « Modifier l'élément » ouvrent l'éditeur d'un élément planifié à la place de l'inspecteur : nom, consigne, projet, récurrence (une fois, quotidienne, jours ouvrés, hebdomadaire, cron), heure, durée maximale, fin, exécution (nouvelle session ou session imposée, avec l'état de chaque session proposée), garde-fous, prochaines exécutions et historique (« 3 sur 4 réussies »).
Un refus de la machine s'écrit dans l'éditeur avec son message, sans rien perdre de ce qui était saisi.
Une tâche de « Planifiables » (celles que la file lance seule : commande, ou tâche jugée autonome) ou un élément de la todo-list se glisse sur la grille et reçoit l'heure de la colonne, au quart d'heure le plus proche ; une tâche qu'un agent lancera est alors validée, une commande n'a pas à l'être. Une exécution qui n'a pas commencé se glisse sur une autre heure : seule cette exécution bouge. Une heure passée est refusée pour une tâche ou une exécution, une bande Nuit ou Soirée aussi ; le résultat ou le refus s'écrit sous la grille, collé au bas de la fenêtre quand la grille défile. Cliquer une tâche de « Planifiables » ouvre l'éditeur à l'heure suivante, sans glisser.
Une case du mois ouvre ce jour.
Une réunion n'appartient à aucun projet : l'écran est le même pour « Tous » et pour chaque projet.
La barre d'état de l'application écrit « Planificateur : N exécutions restantes aujourd'hui » : les exécutions du jour qui n'ont pas démarré (en attente de leur heure, d'une confirmation ou d'une place), tous projets ; un clic mène à l'Agenda. L'accueil ajoute à son bandeau l'indicateur **exécutions restantes** (celles des éléments de la portée, à partir de 1), et son panneau « Aujourd'hui » liste par heure les réunions et les exécutions du jour puis de demain : une exécution est marquée « Exécution » et dit où elle en est (en cours, à valider, attend une place, en retard, ou le compte à rebours dans l'heure) ; une fois finie, elle n'y figure plus. Une machine sans planificateur n'affiche ni la barre ni l'indicateur et son panneau garde ses réunions seules ; un échec de lecture s'écrit à la place du nombre.
Une lecture qui échoue s'écrit sous la barre, la grille gardant la dernière lecture réussie ; sans agenda configuré, ou pour une période hors de la fenêtre que la machine lit, l'écran le dit.

L'espace **Topics** du rail réunit les surveillances qui existent déjà : les fils Slack surveillés par les sessions de la portée (la carte « Fils Slack surveillés », qui se trouvait sous la liste des sessions d'un projet), puis les pipelines surveillés (le tableau de l'espace Git).
Quand la carte Slack n'a rien à montrer, la section en donne la raison : lecture en cours, Slack non connecté (jeton utilisateur absent) ou aucun fil surveillé.
Les topics eux-mêmes viennent avec un lot suivant.

## Palette de commandes et raccourcis clavier

La palette s'ouvre par ⌘K (Ctrl+K hors du terminal) depuis tout écran du bureau, ou par le champ « Rechercher, lancer, aller à… » de la barre du haut.
Elle cherche dans tous les projets les sessions (titre et début du prompt), les tâches (les ouvertes d'abord) et les réunions de l'agenda.
Les tâches du backlog global sont parcourues avec les autres : leur ligne dit « Backlog global », leur epic et « à dispatcher ».
Tous les mots tapés doivent s'y trouver, sans tenir compte des accents ni des majuscules.
Un groupe de boutons filtre les résultats : Tout, Sessions, Tâches, Agenda, Actions. Tab passe au filtre suivant, Maj+Tab au précédent.
« Tout » montre cinq résultats par section, avec « N sur M » quand elle est coupée ; un filtre en montre jusqu'à cinquante, et « Tout » porte toujours le nombre de résultats.
L'état d'une session ou d'une tâche est une pastille de sa couleur ; la seconde ligne dit le projet, l'agent, les étapes faites, le code de la tâche ou la dernière décision d'un topic.
↑ et ↓ choisissent une ligne et s'arrêtent aux extrémités, Entrée l'ouvre, Échap ferme la fenêtre, ⌘K aussi.
Ouvrir une session va à son écran.
Ouvrir une tâche va aux Tâches de son projet et la choisit ; une tâche terminée fait passer l'affichage sur « Avec les terminées ».
Ouvrir une tâche du backlog global va aux Tâches de « Tous », quelle que soit la portée en cours, et la choisit.
Quand la tâche est rangée dans un epic replié, l'epic se déplie : la ligne choisie se voit dans la liste.
Ouvrir une réunion va à l'Agenda de la portée en cours et la choisit.
Quand du texte est tapé, deux actions s'ajoutent, et leur libellé dit ce qu'elles font.
« Nouvelle session avec ce texte… » (⌘+Entrée) ouvre la fenêtre « Nouvelle session » du projet de la portée avec le texte dans le champ du prompt : elle ne lance rien et ne touche pas au brouillon du projet.
« Ajouter au backlog : « … » » crée une tâche sans epic dans le backlog du projet de la portée, ou dans le backlog global avec « Tous ».
C'est la seule action qui écrit : la palette reste ouverte, dit où la tâche est allée et vide le champ.
Un refus s'écrit dans la fenêtre avec le message du serveur, le texte reste pour réessayer, et la fenêtre ne se ferme pas pendant l'écriture.
Une lecture d'agenda ou du backlog global qui échoue s'écrit sous les résultats, sur sa ligne.
Les topics et « Planifier une tâche récurrente… » viennent avec les lots qui les créent.

⌘K et ⌘1 à ⌘9 jouent aussi dans un champ de saisie et dans le terminal ; Ctrl+K et Ctrl+chiffre restent au terminal quand il a le focus.
Les séquences « G puis une lettre » ne jouent ni dans un champ de saisie ni dans le terminal.
Aucun de ces raccourcis ne joue quand une fenêtre est ouverte ; ⌘K ferme la palette.
⌘1 à ⌘9 ouvrent les neuf premiers onglets de projet, dans l'ordre affiché, en gardant l'espace affiché.
Ils suivent la position de la touche, donc ⌘& pour le premier sur un clavier AZERTY ; « Tous » n'a pas de chiffre et un projet en pause n'a d'onglet que lorsque sa portée est ouverte.
G puis A, T, C ou G ouvrent l'Agenda, la liste des Tâches, la Carte des dépendances ou Git de la portée en cours (celle du projet d'une session ouverte), dans la seconde et demie qui suit.
G puis T ouvre toujours la liste et G puis C toujours la carte, quelle que soit la vue que le navigateur a retenue.
Une pastille en bas de l'écran rappelle les quatre lettres pendant ce délai.
Les infobulles du rail et des onglets de projet donnent ces raccourcis.

## Inventaire et cycle de vie des worktrees

Le tableau **Copies de travail** de l'espace Git liste les copies du projet de l'onglet courant, ou de tous les projets avec **Tous**, sur la machine sélectionnée. Il recense les worktrees Git, y compris les worktrees externes
(affichés en lecture seule), les conversations supprimées et les projets retirés.
Le registre conserve le chemin, le dépôt, le nom du projet, la conversation et la
branche cible indépendamment des enregistrements de session et de projet. Les
anciennes données de provenance sont reprises dans cet inventaire.

Les copies des conversations sont présentées par leur titre ou, si ce titre a
disparu, leur date de création. Les fichiers sont comparés aux empreintes du
contenu copié au départ : une copie de départ inchangée n'est pas présentée comme
du nouveau travail à intégrer. Ce compteur décrit des changements depuis la
création, sans en déduire l'auteur. Un fichier déjà modifié au départ qui a encore
changé est signalé comme nécessitant un examen.

Une ligne par copie : tâche ou session, projet, branche, **Cycle** (quatre marques : commit, mise à jour, intégration, publication ; ✓ fait, ● à faire, ✕ bloqué, ○ en attente), état, **Diff** (les fichiers non commités changés depuis la création et les commits d'avance sur la cible, par exemple « 3 fichiers · 2 commits » ; un tiret quand il n'y a ni l'un ni l'autre), **Conflits** et l'action suivante du parcours (**Résoudre…**, **Retirer les changements recopiés**, **Créer le commit**, **Diff**, **Mettre à jour**, **Intégrer**, **Retirer la copie**). **Détails** ouvre l'inspecteur de la copie, à droite du tableau : **Intégrer dans** la cible, **Code review** (la conversation de la copie doit exister), **Mettre à jour avec** la cible (fusionne la cible dans la copie, pour régler les conflits dans la copie), **VS Code** sur le dossier de la copie, les **Vérifications** que le serveur fait déjà (fusion en cours, sessions au travail, intégration, blocages, publication) et les fichiers de la copie. Les onglets **Actives** et **Historique** séparent les copies présentes des copies nettoyées.

Chaque copie suit un parcours en quatre étapes, affiché dans son inspecteur. La
prochaine action est aussi proposée directement sur la ligne de la copie.

1. **Enregistrer le travail dans la copie.** Une copie reçoit, à sa création, les
   fichiers alors non commités du dossier du projet : ce sont les *changements recopiés du projet*,
   qui ne sont pas le travail de la conversation. Le panneau les montre par groupe
   (fichiers inchangés depuis la création, fichiers modifiés depuis) et indique où
   ce contenu se trouve encore : déjà commité dans la cible, toujours dans le dossier
   du projet, conservé par Cerebro à la création, ou seulement dans la copie.
   **Retirer les changements recopiés** dit d'abord ce qu'il y a à faire et montre les fichiers
   à examiner ; les autres, traités automatiquement, sont repliés avec le détail de ce qui sera fait : remise à l'état de la copie, ou conservation du seul travail fait depuis la
   création (avec son diff). Si la cible a avancé sans conflit, la copie reçoit
   d'abord ses commits, pour que ce travail s'applique à la version à jour. Les
   fichiers qui ne peuvent pas être séparés restent à examiner dans les diffs, ou
   peuvent être confiés à **Résoudre avec l'IA** : une session, lancée dans la copie
   avec les réglages de résolution du projet (carte **Résolution des conflits** des **Réglages**), reçoit pour chacun
   où lire ses changements recopiés et le constat de Cerebro, et réécrit le fichier pour
   ne garder que la version de la copie plus le travail de la conversation. Elle ne
   touche pas aux autres fichiers et ne commite rien : relisez ses changements, puis
   rouvrez **Retirer les changements recopiés**. Un fichier dont les changements recopiés ont
   disparu de ses changements non commités (retirés par la conversation ou par cette
   session) y est reconnu automatiquement ; les autres se valident en cochant leur
   diff une fois vérifié. Ces fichiers sont alors rattachés tels quels au travail
   de la conversation.
   **Créer le commit** enregistre ensuite le travail de la conversation.
2. **Régler les conflits avec la cible.** Cerebro prévoit les fichiers que
   l'intégration laisserait en conflit. **Mettre à jour avec master** merge la cible
   dans la copie : les conflits se résolvent dans la copie (soi-même, en le
   demandant à la conversation ou avec **Résoudre avec l'IA**), puis **Terminer la
   mise à jour** crée le commit de merge. Ces commits passent par les hooks et la
   configuration Git comme les autres ; un hook qui refuse laisse la mise à jour en
   cours dans la copie, à terminer une fois la cause corrigée. **Annuler la mise à
   jour** remet la copie dans son état précédent.
   **Résoudre avec l'IA** lance une session dans la copie, avec les réglages de
   résolution du projet (carte **Résolution des conflits** des **Réglages**), sans ouvrir son terminal. Elle reçoit les
   fichiers en conflit (ce que chaque côté en a fait et les commits qui les ont
   touchés), les commits de la copie et ceux de la cible depuis leur base commune,
   et l'intention du travail : la demande initiale de la conversation d'origine et,
   si cette conversation traitait une tâche d'epic, le texte de cette tâche. Elle
   réécrit les fichiers pour garder les deux intentions et retire les marqueurs ;
   face à un choix qui vous revient, elle pose la question plutôt que de deviner.
   Elle ne fait jamais de `git add`, de commit ni d'abandon du merge, et ne modifie
   pas le dossier du projet. Pendant la mise à jour, chaque fichier est marqué
   « résolu » ou « marqueurs restants » (un fichier déjà indexé avec des marqueurs
   compte aussi), et la session liée est affichée avec son état : au travail, en
   attente d'une réponse, ou ayant fini son tour avec ou sans marqueurs restants.
   Une seule session de résolution vit par mise à jour ; une fois sortie, une autre
   peut prendre le relais. **Terminer la mise à jour** reste votre geste : relisez
   ses changements, puis terminez dès que la session a fini son tour et qu'aucun
   marqueur ne subsiste. Terminer ou annuler la mise à jour détache la session, qui
   reste une conversation ordinaire.
3. **Intégrer** : le bouton reste visible, désactivé tant qu'un blocage subsiste, et
   la liste des blocages dit quoi faire. Tant que Cerebro prévoit des conflits avec
   la cible, l'intégration est bloquée : mettez d'abord la copie à jour (étape 2),
   pour que les conflits se règlent dans la copie et jamais dans le dossier du
   projet. Une prévision encore en cours de calcul ne bloque pas.
4. **Publier** : l'intégration reste locale ; **Push** du projet, dans **Git › Dépôts**,
   envoie le travail vers les remotes.

Le dossier principal et les copies sans métadonnées figurent dans une section
repliée distincte. Le dossier principal n'a pas à être intégré dans lui-même. Les
fichiers ignorés (dépendances, configuration, etc.) apparaissent dans les détails
du retrait, sans gonfler les compteurs du travail à intégrer. « Examiner » permet
de lire les diffs sans lancer d'agent.

Le nombre de commits à intégrer est calculé par rapport à la **branche cible
explicite**. Cette cible est mémorisée ; un changement de branche dans le projet
ne la remplace pas silencieusement. Les références sont relues à chaque
actualisation et avant une action. Un état indisponible est indiqué comme inconnu
et bloque les mutations.

**Intégrer dans master** (ou la branche cible choisie) prépare une confirmation avec les références source/cible et le chemin
exact du worktree cible. La cible doit être une branche ouverte dans un autre
worktree, son index et ses fichiers doivent être propres, les agents qui
l'utilisent doivent avoir fini leur tour et aucun conflit ne doit être prévu. Aucun commit implicite, push, squash,
reset ou contournement de hook n'est effectué. Les hooks et la configuration Git
s'appliquent. Les entrées d'une conversation inactive sont mises en attente
pendant le merge puis transmises après son résultat. En cas de conflit ou d'échec
de hook, les deux branches restent conservées et les fichiers éventuels du merge
restent à résoudre dans le chemin cible indiqué ; Cerebro ne les réinitialise pas.
Le résultat et les références demandées sont persistés, sans rejeu automatique
après une interruption du serveur.

Le merge conserve le worktree et la conversation. Celle-ci reprend au même
endroit sur sa branche. Après de nouvelles éditions, le compteur de fichiers
modifiés remonte ; après un nouveau commit, le compteur de commits à intégrer
remonte. Plusieurs merges successifs sont possibles. Il n'existe aucun indicateur
permanent « déjà mergé » qui autoriserait ensuite un nettoyage aveugle. Un squash
ou cherry-pick manuel ne vaut pas une preuve d'intégration par ascendance : le
compteur de commits peut rester non nul et la suppression reste bloquée.

**Supprimer une conversation** ou **retirer un projet** ne retire aucun worktree.
Le travail reste consultable dans l'espace Git avec l'onglet **Tous**, sous son dernier nom de projet et de
conversation. Les worktrees sans conversation permettent encore de préparer et
d'exécuter des plans de commits Git explicites, puis de merger dans la cible.

**Retirer la copie** est une action distincte, proposée directement sur la ligne
d'une copie dont le travail est intégré. Elle exige un espace propre,
une intégration vérifiée des commits, aucune session encore ouverte, aucune
commande/aucun epic actif qui utilise ce répertoire. Les entrées ignorées par Git
sans rien à perdre sont supprimées avec la copie :

- un lien vers le même chemin du projet source, ou un fichier identique à ce
  chemin dans le projet (par exemple `.claude/settings.local.json`) ;
- un dossier situé **à la racine** de la copie et nommé `node_modules`, `.venv`,
  `venv`, `vendor`, `dist`, `build`, `.vite`, `.next`, `coverage`, `__pycache__`,
  `.cache` ou `graphify-out` : une installation, une compilation ou Graphify le recrée ;
- un chemin déclaré régénérable par le projet (champ « Chemins régénérables des
  copies de travail » du formulaire **Éditer**, un chemin relatif par ligne, par
  exemple `web/dist`) ;
- un dossier dont tout le contenu relève des cas précédents.

Un dossier des noms ci-dessus placé plus bas, comme `data/build/` ou
`packages/app/dist/`, n'est pas présumé régénérable : il faut le déclarer.
Tout autre fichier ignoré bloque le nettoyage automatique. Le retrait manuel le
liste dans sa confirmation : il n'est supprimé qu'une fois la case « Supprimer
définitivement ces fichiers ignorés » cochée, et chaque entrée peut y être déclarée
régénérable pour les copies suivantes. Déclarer un chemin relance le nettoyage
automatique des copies du projet. Cerebro n'efface jamais un fichier ignoré
non déclaré sans cette confirmation ; un fichier ignoré apparu depuis la
préparation annule le retrait.
Les worktrees principal, externes, verrouillés ou dont l'identité a
changé restent protégés. Une confirmation devient invalide si Git a changé entre
sa préparation et son exécution. La suppression passe par Git sans `--force` et
conserve la branche, les commits et la conversation. La conversation reste lisible ;
**Reprendre** recrée la copie au même emplacement depuis sa branche (dépendances
partagées et fichiers ignorés du projet compris), puis relance la conversation.
Si la branche a été supprimée entre-temps, la reprise est refusée.

## Council

Le council soumet une question ou une décision à plusieurs conseillers LLM, puis
fait synthétiser leurs avis. Chaque conseiller associe une **persona** (un angle de
réflexion) à un **agent** (`claude`, `codex`, `grok` ou `gemini`), avec son modèle et son
effort : le même angle peut être joué par des modèles différents, et un même modèle
peut tenir plusieurs angles. Un council réunit de 2 à 8 conseillers et se déroule en
trois phases, sans session interactive :

1. **Réponses** : chaque conseiller répond indépendamment et en parallèle, en
   assumant son angle (150 à 300 mots demandés).
2. **Relecture croisée anonymisée** : chaque conseiller ayant répondu relit les
   réponses des autres, désignées par une lettre tirée au hasard pour chaque
   council (ni l'ordre de lancement ni la persona ne se devinent), jamais la
   sienne. Il les classe toutes de la meilleure à la moins bonne avec une raison
   courte, signale l'angle mort le plus important et ce que toutes ont manqué.
   Les rangs sont agrégés en rang moyen.
3. **Synthèse du chairman** : un agent désigné reçoit les réponses avec leurs
   auteurs révélés, les relectures et le classement agrégé, qu'il traite comme un
   signal et non comme un vote. Il rédige les points d'accord, les désaccords, les
   angles morts, sa recommandation et la première action à mener.

Un council de N conseillers coûte **2N + 1 appels LLM** (N réponses, au plus N
relectures, une synthèse) ; le formulaire affiche ce nombre avant le lancement.
Chaque appel est borné : 10 minutes pour une réponse, 5 pour une relecture, 10 pour
la synthèse. Les réponses, relectures et la synthèse sont conservées avec le run.

### Personas

Les personas forment un catalogue propre à la machine : nom, description brève
(300 caractères au plus), prompt (4 000 caractères au plus) et accès nécessaires
(voir plus bas). Douze personas sont
fournies. Cinq sont cochées par défaut : **Contrarien** (cherche la faille
fatale, en commençant par un pré-mortem), **Premiers principes** (repart du vrai
problème, compare toujours à ne rien faire et à retirer quelque chose),
**Expansionniste** (potentiel inexploité, effet de levier), **Outsider** (regard
naïf d'un nouveau venu) et **Exécutant** (plan concret, premier résultat
vérifiable). Trois autres sont proposées sans être cochées :

- **Empiriste** : sépare l'observé, appuyé sur une source vérifiable, du supposé et
  de l'inconnu, et écrit « non vérifié » plutôt que d'inventer. Il livre
  l'hypothèse décisive, le test le moins cher pour la réfuter et le seuil d'abandon.
- **Économiste** : chiffre le coût total (argent, temps, attention) et le coût
  d'opportunité, et compare toujours à l'option zéro et à une version deux fois
  moins chère. Il livre l'arbitrage et l'hypothèse qui le ferait basculer.
- **Mainteneur** : hérite de la décision dans deux ans et examine la charge
  récurrente, les incidents, les dépendances et ce qui devient irréversible. Il
  livre le coût de possession et la porte de sortie.

Elles resteront décochées tant qu'une évaluation à budget constant, sur des
décisions dont l'issue est connue, n'aura pas montré qu'elles améliorent le
conseil.

Les quatre dernières sont des personas spécialisées, décochées elles aussi : on
les convoque selon le type de question, pas dans chaque conseil (voir les
[compositions](#compositions-par-type-de-question)).

- **Utilisateur final** : parle pour celui qui paie ou subit la décision (« Est-ce
  que je le remarquerais ? Est-ce que ça change ma vie ou seulement la vôtre ? »). Il
  signale ce qu'il faudrait vérifier auprès de vrais utilisateurs, car il ne
  remplace pas des données d'usage.
- **Analyste des incitations** : établit qui gagne, qui paie, qui peut bloquer et
  comment chacun contournera les règles. Il livre un scénario de détournement ou de
  non-adoption.
- **Transposeur** : cherche quel autre domaine a déjà résolu un problème analogue,
  en transpose le mécanisme avec précision et dit où l'analogie cesse de tenir.
- **Historien des échecs** : cherche les précédents comparables, leur issue et ce
  qui diffère ici. Il n'invente aucune référence : sans accès au web, il le dit et
  s'en tient à ce qu'il peut citer. Cochez **Donner accès au web** au lancement
  pour qu'il puisse vérifier ses précédents.

Pour convoquer l'une de ces sept personas, cochez-la au lancement ou dans les
réglages, ou choisissez au lancement une composition qui la contient : chaque
conseiller ajouté coûte deux appels de plus, et un council compte au plus 8
conseillers.

Une persona peut déclarer les **accès nécessaires** pour fonder ses preuves : le
dépôt du projet (lecture seule) et le web. L'Empiriste a besoin des deux,
l'Historien des échecs a besoin du web ; les autres personas fournies n'en déclarent
aucun. Quand une persona cochée a besoin d'un accès que le council ne donne pas, le
formulaire de lancement la nomme dans un avertissement, sans bloquer le lancement :
cochez **Laisser les conseillers lire le projet** ou **Donner accès au web**, ou
lancez le council depuis un projet pour le dépôt. Ces accès se modifient avec le
reste de la persona, dans le catalogue, qui les rappelle sous sa description.

Les douze prompts demandent 150 à 300 mots et une fin commune : ce qui ferait
changer d'avis le conseiller, sous la forme d'un fait, d'une mesure ou d'un
signal vérifiable. Les personas fournies portent le badge « fournie » mais se
modifient et se suppriment comme les autres ; une persona fournie supprimée n'est
jamais réinsérée. Une persona fournie ajoutée par une mise à jour de Cerebro apparaît au
redémarrage suivant. Un texte ou des accès nécessaires révisés remplacent ceux d'une
persona fournie que vous n'avez pas modifiée ; une persona que vous avez modifiée
garde votre version.

**Gérer les personas** (dans les réglages du council) ou **Nouvelle persona** (dans le
formulaire de lancement) ouvre le catalogue : créer, modifier, supprimer. Le
catalogue garde au moins deux personas. Supprimer une persona la retire des
réglages globaux et des réglages des projets ; les rapports existants conservent
la copie de la persona figée au lancement.

### Réglages globaux et surcharge par projet

Les **Réglages** du council indiquent, pour chaque persona, l'agent, le modèle et l'effort qui la jouent par défaut, les personas cochées par défaut au lancement (de 2 à 8), le chairman et la valeur par défaut de « Lire le projet ». Ouverts depuis l'accueil, ils s'appliquent à toute la machine : councils hors projet et projets sans réglages propres. Ouverts depuis un projet, ils créent une surcharge propre à ce projet ; **Revenir aux réglages globaux** la supprime. Tant qu'aucun réglage n'est enregistré, toutes les personas sont réparties en tourniquet sur les agents disponibles et cochées, sauf l'Empiriste, l'Économiste, le Mainteneur et les quatre personas spécialisées (8 au plus), avec `claude` comme chairman et la lecture du projet activée.

### Compositions par type de question

Plutôt que d'agrandir le conseil par défaut, les réglages proposent des
**compositions** : des jeux de personas nommés selon le type de question, que le
formulaire de lancement coche d'un coup. Trois sont fournies, à cinq conseillers
comme le conseil par défaut, soit 11 appels chacune :

- **Technique** : Premiers principes, Contrarien, Empiriste, Mainteneur, Exécutant ;
- **Produit** : Outsider, Utilisateur final, Expansionniste, Empiriste, Économiste ;
- **Décision** : Premiers principes, Contrarien, Analyste des incitations,
  Mainteneur, Empiriste.

« Décision » donne à l'Analyste des incitations le siège de l'Économiste : le
relevé des angles morts du 2026-10-30 ([`docs/council-angles-morts.md`](docs/council-angles-morts.md))
place les parties prenantes en tête et ne relève presque jamais le coût, et l'option
zéro reste portée par Premiers principes.

Dans les **Réglages**, **Nouvelle composition** part des participants cochés par
défaut ; chaque composition se renomme, gagne ou perd une persona d'un clic sur sa
pastille, ou se supprime. Une composition compte de 2 à 8 personas, porte un nom
unique (60 caractères au plus), et les réglages en gardent 20 au plus. Les
compositions suivent la portée des réglages : une surcharge de projet a les
siennes. Supprimer une persona la retire des compositions, et une composition
réduite à une seule persona disparaît. Des réglages enregistrés avant les
compositions reçoivent les trois fournies au démarrage suivant, une seule fois :
des compositions supprimées ne reviennent pas. Enregistrer les réglages depuis un
client antérieur aux compositions (onglet resté sur l'ancienne version, machine
passerelle pas encore mise à jour) garde les compositions de la portée.

### Lancer un council

- **Depuis l'espace Council** (entrée « Council » du rail) : la ligne **Nouveau council** ouvre le formulaire. Dans un projet, la question porte sur ce projet ; dans la portée « Tous », elle est hors projet.
- **Depuis une session** : **Soumettre à un council**, dans le menu « … » de l'en-tête de la session (voir
  [Soumettre une session à un council](#soumettre-une-session-à-un-council)).

Le formulaire demande la question, un contexte facultatif (contraintes, options
envisagées…) et les participants : les personas cochées par défaut sont
proposées, et l'agent, le modèle et l'effort de chacune peuvent être changés pour
ce lancement seulement, sans modifier les réglages. Les boutons **Composition**
(un par composition des réglages) cochent les personas de la composition choisie ; la sélection reste modifiable
et devient alors « Sélection personnalisée », et **Participants par défaut** revient
aux personas cochées par défaut. Une persona supprimée du catalogue est ignorée. Le
pied du formulaire rappelle le nombre de conseillers et d'appels LLM (2N + 1).
**Convoquer** lance le council
et ouvre son rapport à droite de la liste. La liste, à gauche du formulaire, réunit les councils de la portée, le plus récent d'abord ; dans la portée « Tous », chaque ligne nomme son projet (ou « Hors projet »). Le rapport d'un council terminé a un bouton **Supprimer** dans son en-tête.

Une image collée (Ctrl+V) ou déposée dans la question ou le contexte est envoyée
aussitôt et désignée dans le texte par `[Image #n]` ; une miniature retirable
apparaît sous les champs, et effacer le jeton retire l'image. Au plus dix images
(PNG, JPEG, GIF, WebP, 20 Mo chacune), conservées dans
`$CEREBRO_DATA_DIR/attachments/project-<id>/` (projet) ou `attachments/council/`
(hors projet) et supprimées avec le council. Elles sont jointes au message de
chaque appel, réponses, relectures et synthèse comprises, sans outil : Claude les
reçoit dans son message (entrée `stream-json`), Codex par `--image`. Grok et Gemini ne
prennent pas en charge les images : le lancement est refusé tant qu'un participant
coché ou le chairman les utilise. Le rapport affiche les images jointes et l'export
Markdown les liste ; la suite **Poursuivre dans une session** transmet leurs chemins.

Depuis un projet, la case **Laisser les conseillers lire le projet** (valeur par
défaut issue des réglages) donne aux conseillers, pendant la phase de réponse
seulement, un accès en lecture seule au dossier du projet ; ils sont invités à
citer les fichiers sur lesquels ils s'appuient. Les relectures et la synthèse
portent uniquement sur les réponses. Hors projet, et pour les relectures et la
synthèse, aucun outil ni fichier n'est accessible : l'agent travaille dans un
dossier temporaire vide. Les options passées aux CLI :

| Agent | Sans outils | Lecture seule du dépôt |
|---|---|---|
| `claude` | `--print --tools ""` | `--print --tools Read,Glob,Grep --max-turns 30` |
| `codex` | `exec --sandbox read-only --disable shell_tool` | `exec --sandbox read-only` (shell conservé pour `cat`/`rg`, écriture interdite par le bac à sable) |
| `grok` | `--tools "" --deny '*' --max-turns 2` | `--tools Read,Glob,Grep --allow Read --allow Glob --allow Grep --max-turns 30` |
| `gemini` (`agy`) | règles `deny` : `read_file(*)`, `write_file(*)`, `command(*)`, `mcp(*)`, `execute_url(*)` | règle `allow` : `read_file(<dossier>/)` ; mêmes `deny` sauf `read_file` |

agy n'a pas de liste d'outils : ses règles de permission sont passées par `--settings` sans être enregistrées, et un appel non interactif refuse tout ce qui demanderait une approbation. Le mode d'agent par défaut est imposé, car celui du compte peut être `auto`. Vérifié avec agy 1.5.8 en lecture seule : lecture des fichiers du projet acceptée ; création, modification de fichier et commande refusées ; `sed_file`, `notebook_edit`, le navigateur et la lecture de pages absents des outils proposés. La recherche web (`search_web`) reste disponible même sans web, faute de règle de permission. La question part sur l'entrée standard (`--input-format stream-json`). Le dossier n'est pas approuvé, ses hooks de projet ne s'exécutent donc pas. Chaque appel laisse une conversation dans `~/.gemini/antigravity-cli/brain/`.

Dans tous les cas : sortie JSON validée par un schéma, aucun serveur MCP
(`--strict-mcp-config` pour Claude ; pour Codex, `--ignore-user-config --ignore-rules` :
ni serveurs MCP, ni plugins, ni règles, ni approbation des projets, donc jamais le
`.codex/config.toml` d'un projet ; seuls le modèle, l'effort par défaut et les réglages
d'authentification de `~/.codex/config.toml` sont repris), pas de recherche web ni de sous-agents pour Codex et Grok,
`--permission-mode dontAsk` pour Claude et Grok, `approval_policy="never"` pour
Codex. Les variables `CEREBRO_*` ne sont pas transmises. Le contenu des fichiers,
du contexte et des réponses citées est présenté aux agents comme une donnée, jamais
comme une instruction.

### Rapport et suites

Le rapport s'ouvre dans l'espace Council ; l'adresse `#/c/<id>`, utilisée par les notifications, Slack et la vue mobile, l'ouvre dans la portée « Tous ». Pendant l'exécution, il montre la phase en cours
et l'état de chaque conseiller ; **Annuler** arrête le council et **Continuer en
arrière-plan** rouvre le formulaire sans l'interrompre (le council reste dans la liste). Le résultat est ensuite notifié
comme les autres opérations (voir [Notifications factuelles](#notifications-factuelles)),
avec un lien vers le rapport. Le rapport présente la synthèse, l'avis de chaque
conseiller (lettre, persona, agent), les relectures croisées et le classement
agrégé.

Le panneau **Suites** d'un council terminé propose :

- **Ajouter au backlog** (quand une synthèse existe) : une tâche préremplie avec la
  recommandation, la première action et le lien du rapport, modifiable avant ajout ;
- **Poursuivre dans une session** : agent, modèle, effort et mode se choisissent
  avec le sélecteur habituel, et le prompt saisi sert de consigne. La session
  reçoit d'abord, préparé par le serveur, un message qui explique qu'elle prend la
  suite d'un council, liste les protagonistes (lettre, persona, angle et LLM de
  chaque conseiller, LLM du chairman) puis contient le compte-rendu complet : celui
  de l'export Markdown. Si ce message dépasse 100 Kio (le prompt est passé en
  argument à la CLI), le compte-rendu est écrit dans
  `$CEREBRO_DATA_DIR/attachments/project-<id>/council-<id>/compte-rendu.md` et le
  message ne garde que la question, la synthèse et ce chemin, que l'agent est invité
  à lire. La session se lance en arrière-plan, titrée `Council · <question>` ; un lien
  permet de l'ouvrir ;
- **Exporter en Markdown** : question, contexte, synthèse, issue observée, avis,
  relectures et classement agrégé dans un fichier `council-<id>.md`.

Pour un council hors projet, les deux premières suites demandent le projet cible.

Sous les suites, le bloc **Issue observée** garde la trace de ce qui s'est
réellement passé une fois la décision prise : un texte libre (Markdown) et un
verdict, **Bonne issue**, **Issue mitigée**, **Mauvaise issue** ou **Non tranché**.
Il se renseigne après coup sur tout council terminé, se modifie ou s'efface
(**Effacer**, avec 5 s pour se rétracter), et apparaît dans l'export Markdown
entre la synthèse et les avis, avec sa date de saisie. C'est cette issue qui
permet de juger si une composition de conseillers décide mieux qu'une autre :
une décision différente n'est pas forcément meilleure.

### Soumettre une session à un council

Le bouton **Council** de l'en-tête d'une session (y compris d'une session issue
d'un council) ouvre le formulaire de council du projet, avec la conversation de la
session comme contexte ; il reste à poser la question et à choisir les
participants. La conversation est relue à chaque ouverture dans le transcript de
la CLI (`~/.claude/projects/*/<id>.jsonl`, rollout Codex
`~/.codex/sessions/AAAA/MM/JJ/*-<id>.jsonl`, `~/.grok/sessions/*/<id>/chat_history.jsonl`,
`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`) :
seuls les messages de l'utilisateur et les réponses textuelles de l'agent sont
repris, sans appels d'outils, réflexions ni messages injectés par la CLI. Au-delà
de 90 000 caractères, la demande initiale est gardée (tronquée au besoin) avec les
derniers échanges, et les messages intermédiaires sont omis. Sans transcript
lisible, seule la demande initiale de la session est reprise. Question et
participants de ce brouillon sont conservés par session dans le navigateur.

### Échecs et limites

- Un conseiller en échec (délai, sortie invalide) n'arrête pas le council ; il en
  faut au moins deux réponses pour la relecture croisée, sinon le council échoue.
  Une relecture invalide (lettre manquante, en double ou inconnue) est écartée du
  classement. Un échec de la synthèse fait échouer le council, en conservant les
  réponses et relectures obtenues.
- Les tokens consommés par les appels headless du council n'apparaissent pas dans
  les [statistiques d'usage](#statistiques-dutilisation-des-llm).
- Un council en cours lors d'un arrêt ou d'un redémarrage du serveur est marqué
  interrompu, avec les avis déjà obtenus ; il n'est jamais rejoué automatiquement.
- Supprimer un projet supprime ses councils.

## Fonctionnalités supplémentaires par projet (serveurs MCP et skills)

Un serveur MCP (par exemple `https://mcp.data.gouv.fr/mcp`) ou un dossier de skills utile sur
certains projets seulement peut être déclaré **une seule fois** dans le catalogue de la machine — via
l'élément **Extensions** de la barre d'état ou depuis l'onglet **Réglages** d'un projet — sans
encombrer le contexte des autres projets :

- **Catalogue global** : accepte les **serveurs MCP** distants en Streamable HTTP (URL et en-têtes
  optionnels) ou locaux `stdio` (commande, arguments et variables d'environnement — les valeurs
  secrètes restent stockées uniquement côté serveur), ainsi que les **dossiers locaux de skills**
  contenant directement un fichier `SKILL.md` (skill unique) ou plusieurs sous-dossiers
  `<nom>/SKILL.md` (pack de skills, avec leurs éventuels `scripts/` et `references/`), situés hors
  des répertoires globaux auto-chargés par les CLIs. Si un dossier de skills est déplacé ou supprimé,
  Cerebro l'indique (`Dossier introuvable`) sans perdre son rattachement aux projets.
- **Activation par projet ou à la demande** : l'onglet **Réglages** d'un projet définit les
  extensions activées par défaut pour ses sessions. Dès qu'au moins une entrée figure au catalogue,
  le formulaire de lancement propose aussi une rangée **Extensions** permettant de cocher ou décocher
  une extension ponctuellement pour la session lancée sans modifier le défaut du projet ; la sélection
  est conservée sur la session pour ses reprises (`resume`).
- **Serveur MCP de Cerebro** : chaque session reçoit aussi, sans réglage, le serveur MCP `cerebro` qui
  donne à l'agent les outils de Cerebro. Claude les utilise sans demander d'autorisation, sauf en
  mode plan pour ceux qui écrivent ; Codex, Grok et Gemini les utilisent sans en demander, quel que soit le mode (Codex doit être en version 0.160 ou plus récente) ; une session Gemini commence, au lancement comme à la reprise, par un tour coupé aussitôt et une relance tapée par Cerebro (« Les outils MCP de la session sont prêts… »), car `agy` ne donne pas encore ces outils au premier tour ; les autres serveurs MCP gardent leurs règles. Le nom `cerebro` est réservé : une extension MCP qui le portait déjà est
  signalée « Nom réservé » et ignorée tant qu'elle n'est pas renommée.
- **Injection sans polluer Git** : au lancement et à la reprise, Cerebro monte uniquement les
  extensions sélectionnées dans `~/.cerebro/sessions/<id>.ext/` pour Claude (`--mcp-config` et
  `--plugin-dir`), Codex (`-c mcp_servers.*` et `CODEX_HOME` isolé partageant les sessions et bases
  SQLite de `~/.codex`), Gemini/`agy` (`--add-dir` avec `.agents/plugins/` et `.agents/skills/`) et
  Grok (`GROK_HOME` isolé partageant les sessions et la connexion de `~/.grok`), sans jamais écrire de fichier dans le dépôt du
  projet. Un réglage changé dans une session Grok (thème, modèle) est reporté dans `~/.grok/config.toml` à la fermeture de la session. Les artefacts temporaires de session (`0700`/`0600`) sont supprimés dès la fin du processus,
  tandis que les dossiers sources de skills restent intacts.
