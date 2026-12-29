# Refonte · essais que seul l'utilisateur peut faire

Ce que les tests automatiques et les captures de la branche `refonte` ne peuvent pas vérifier, lot par lot. Chaque lot ajoute ses points à sa clôture.

Ces essais se font sur l'instance de test permanente (interface sur le port 5174, API sur le port 4318), jamais sur l'instance principale. Aucun ne lance de session réelle, sauf les essais des lots 5, 6 et 7 qui le disent : là où un bouton de lancement existe, la procédure dit de ne pas cliquer dessus.

Un résultat attendu qui n'a pas été observé dans Chrome porte la mention « déduit, non vérifié ».

## Lot 2 · cadre de l'interface

### Clavier physique : ⌘K, ⌘+Entrée, ⌘1 à ⌘9, G puis une lettre

Les essais automatiques envoient les touches par le protocole de pilotage de Chrome ou de Firefox, qui contourne les raccourcis du navigateur : seule la frappe sur un vrai clavier prouve que ⌘K, ⌘+Entrée, ⌘1 à ⌘9 et G puis une lettre arrivent à la page.

Préparation : instance de test permanente ouverte dans Chrome, fenêtre d'au moins 1280 px de large, au moins deux projets actifs à droite de « Tous ». Cliquer une fois sur une zone vide de la page pour que le focus ne soit dans aucun champ. Sur un clavier AZERTY, les chiffres se lisent sur la position de la touche : ⌘& est le premier.

1. ⌘K depuis l'accueil. Attendu : une fenêtre s'ouvre au centre, le curseur est dans « Rechercher, lancer, aller à… », cinq filtres Tout · Sessions · Tâches · Agenda · Actions dont « Tout » actif.
2. ⌘K encore. Attendu : la fenêtre se ferme.
3. Cliquer dans « Nouvelle tâche… » du panneau « Todo perso », taper « essai », puis ⌘K. Attendu : la palette s'ouvre malgré le champ actif. Échap la ferme et le champ contient encore « essai » (le vider ensuite).
4. Ouvrir une session en cours (agent vivant) et cliquer dans son terminal, ⌘K. Attendu : la palette s'ouvre. Ctrl+K dans le terminal n'ouvre rien : la touche va au terminal. Échap ferme la palette.
5. ⌘K, taper un mot du titre d'une session. Attendu : résultats groupés par section, première ligne choisie. ↓ jusqu'à la dernière ligne, puis encore ↓ : le choix reste sur la dernière. ↑ jusqu'à la première, puis encore ↑ : il reste sur la première. Tab : le filtre suivant s'active (Sessions) et la liste se réduit ; Maj+Tab : retour à « Tout ».
6. Entrée sur une ligne de session. Attendu : l'écran de la session s'ouvre et la palette se ferme.
7. Cliquer l'onglet d'un projet, ⌘K, taper « essai », puis ⌘+Entrée. Attendu : la fenêtre « Nouvelle session · <projet> » s'ouvre avec « essai » dans le champ du prompt, rien n'est lancé (ne pas cliquer sur le bouton de lancement), Échap la ferme. Avec « Tous », la fenêtre commence par le choix du projet, puis affiche le formulaire avec le texte.
8. À faire dans Chrome, puis dans Firefox, avec au moins deux onglets de navigateur ouverts. Focus hors champ, ouvrir l'espace Git. ⌘1 (ou ⌘& en AZERTY). Attendu : l'onglet du premier projet s'ouvre, l'écran reste sur Git et le navigateur ne change pas d'onglet. ⌘2 : le deuxième projet. « Tous » n'a pas de chiffre. Un chiffre sans onglet de projet (⌘9 avec deux projets) : Cerebro ne fait rien et la touche revient au navigateur, qui peut changer d'onglet. Refaire ⌘1 et ⌘2 avec le curseur dans un champ de saisie (« Chercher un réglage… » des Réglages), puis après un clic dans le terminal d'une session en cours. Attendu : le projet change aussi, et rien ne s'écrit dans le champ ni dans le terminal. Ctrl+1 dans le terminal ne change pas de projet : la touche va au terminal ; hors du terminal, champ de saisie compris, Ctrl+1 ouvre le premier projet. Palette ouverte, ⌘1 ne change pas de projet et revient au navigateur. L'éditeur de code intégré n'est pas couvert : quand il a le focus, la page ne reçoit pas la touche (déduit, non vérifié).
9. Focus hors champ, appuyer sur G seul. Attendu : une pastille en bas de l'écran dit « G puis A Agenda · T Tâches · G Git ». Dans la seconde et demie, T : l'espace Tâches de la portée en cours s'ouvre et la pastille disparaît ; de même A pour l'Agenda et G pour Git. G puis une attente de plus de 1,5 s : la pastille disparaît et la lettre suivante ne fait rien. Maj+G n'arme rien, ni G dans un champ de saisie ou le terminal.
10. Ouvrir la palette et taper « ga » dans son champ. Attendu : les lettres s'écrivent, aucun espace ne s'ouvre : aucun raccourci ne joue avec une fenêtre ouverte, ⌘K excepté.

### Route `#/m/<machine>/…` et seconde machine

Préparation : une autre instance de Cerebro, joignable depuis ce Mac (autre Mac sur le réseau privé, ou instance lancée à la main sur un autre port), avec son `CEREBRO_BIND_TOKEN`. Déclarer cette machine dans `~/.cerebro-refonte/remotes.json` (mode 600, relu à chaque requête, sans redémarrage), au format du README, section « Déclarer les machines distantes » : un objet `{ "id", "name", "url", "token" }` par machine. L'`id` ne contient que `a-z`, `0-9` et `-`. Ne rien déclarer d'autre : la machine distante est atteinte par ce seul fichier.

1. Recharger l'instance de test. Attendu : dans la barre du haut, des pastilles « Machines », une par machine dont celle-ci, un point vert pour « en ligne ». Le survol d'une pastille donne le nom, « en ligne » ou « hors ligne », la version de Cerebro et le nombre de questions en attente.
2. Cliquer la pastille de la machine distante. Attendu : l'adresse devient `#/m/<id>/…` (le projet épinglé de la machine s'ouvre s'il y en a un, sinon son accueil) et l'écran affiche les projets, sessions et tâches de cette machine.
3. Sur cette machine, ouvrir l'espace Tâches puis l'espace Git du rail. Attendu : chaque adresse garde le préfixe `#/m/<id>/` (déduit de `go()` dans `web/src/route.ts`, non vérifié dans Chrome).
4. Sur cette machine, refaire les étapes 1, 7 et 8 de la procédure au clavier : ⌘K cherche dans les sessions, tâches et actions de la machine affichée, ⌘1 ouvre le premier projet de cette machine, G puis T ouvre l'espace Tâches de cette machine (déduit, non vérifié).
5. Taper à la main `#/m/inconnue/` dans l'adresse. Attendu, constaté dans Chrome sur une instance jetable : le cadre reste affiché, l'accueil et l'espace Tâches écrivent « Machine inconnue » en rouge, la barre d'état indique « reconnexion… ». Le navigateur redemande alors les données à des intervalles qui s'allongent jusqu'à 8 secondes.
6. Cliquer la pastille de la machine locale. Attendu : retour à `#/` et aux données de l'instance de test.
7. Arrêter l'instance distante en laissant `#/m/<id>/` affiché. Attendu, constaté sur une machine déclarée dont le port est fermé :
   - la pastille de la machine passe à « hors ligne » après quelques secondes (point gris, « v? » après le nom, infobulle « version inconnue (machine injoignable) ») ;
   - la barre d'état du bas affiche « reconnexion… » en orange ;
   - l'accueil de cette machine écrit en rouge « Machine <nom> injoignable » (erreur 502 du README) dans « Git et pipelines » et dans « Todo perso », ce dernier avec un bouton « Réessayer » ;
   - le navigateur redemande les données à des intervalles qui s'allongent jusqu'à 8 secondes, sans rafale (18 requêtes par point d'accès en 20 secondes, mesuré).
8. Relancer l'instance distante. Attendu : la pastille repasse à « en ligne » et l'accueil se remplit sans recharger la page (déduit, non vérifié ; à noter si l'erreur reste affichée).

Relais des routes : sur une machine distante allumée, l'espace Tâches en portée « Tous », l'agenda, « Git et pipelines », Topics et « Analyse hebdomadaire » des Stats lisent la machine affichée, sans « Route non relayée » (mesuré sur une instance qui se relaie à elle-même : 0 refus sur 5 écrans, contre 403 sur `calendar`, `global-backlog` et `pipelines/watches` avant le correctif). Sur la machine éteinte, ces mêmes zones écrivent « Machine <nom> injoignable » (erreur 502) au lieu de « Route non relayée » (mesuré). Une route que l'interface appelle et que le relais ne liste pas fait échouer `tests/relay-routes.test.mjs`.

### Fil Slack réel

Préparation : l'instance de test n'a aucun jeton Slack (la base de test n'en écrit pas, pour qu'elle ne poste pas en double avec l'instance principale). La surveillance de fils se fait avec un jeton utilisateur `xoxp-…` en lecture seule, décrit dans le README, section « Fils et canaux surveillés » : scopes `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read`. Sans jeton de bot, seule l'injection est possible. Mettre ce seul jeton dans `~/.cerebro-refonte/env` (`CEREBRO_SLACK_USER_TOKEN`), puis redémarrer l'instance de test. Il faut aussi une session en cours (agent vivant) pour recevoir les messages : lancer la plus courte possible, d'un seul mot, avec le modèle le moins cher ; elle compte dans le quota.

1. Avant d'écrire le jeton : ouvrir l'espace Topics de « Tous ». Attendu : la section « Fils Slack surveillés » dit « Slack n'est pas connecté sur cette machine (jeton utilisateur absent) : aucun fil ne peut être surveillé. » (texte de `web/src/slack-watches-model.ts`).
2. Après le jeton et le redémarrage, avec la session en cours : la même section devient une carte avec son compteur à 0 et un bouton « + Ajouter ». Sans session en cours ni fil, elle dit « Aucun fil Slack surveillé : une session en ajoute avec « cerebro-slack-watch ». ».
3. « + Ajouter ». Attendu : un formulaire avec « Chercher une session… », « Lien Slack d'un message, d'un fil ou d'un canal », « Libellé (facultatif) » et « Surveiller ».
4. Choisir la session, coller le lien d'un fil de test (« Copier le lien » sur un message d'un canal de test), nommer le fil, cliquer « Surveiller ». Attendu : une ligne apparaît avec le libellé, la session et trois cases de remise « Injecter », « DM* » et « Notification* » ; l'astérisque signale que le jeton du bot est requis pour ces deux modes (infobulle « jeton du bot requis »). Une case ne se décoche pas quand elle est la dernière cochée.
5. Répondre dans le fil depuis un autre compte, ou demander à une autre personne de le faire. Attendu : le message arrive dans le terminal de la session sous la forme `[Slack #canal · thread ts · libellé] Auteur : texte` suivie du permalien. Un message écrit avec le compte du jeton est écarté (README, « Messages remis »).
6. Cliquer le libellé d'un fil. Attendu : un champ « Libellé du fil » pour le renommer ; Entrée enregistre, Échap abandonne.
7. Ouvrir la session et son onglet « Slack » (infobulle « Fils et canaux Slack surveillés pour cette session »). Attendu : la même ligne, seule ; sans fil, « Aucun fil Slack surveillé pour cette session. ».
8. Cliquer « Supprimer » sur la ligne. Attendu : le bouton se retient 5 secondes (un second clic ou Échap annule), puis la ligne disparaît et la session ne reçoit plus rien du fil.

### Rappel d'agenda : bip et notification système

Préparation : `~/.cerebro-refonte/env` contient l'adresse du calendrier (`CEREBRO_CALENDAR_ICS_URL`, copiée de l'instance principale par le script de la base de test quand elle existait). Sans elle, la pastille du prochain rendez-vous n'apparaît pas. Prévoir un rendez-vous de test dans le calendrier source, qui commence dans une dizaine de minutes ; le temps que le flux ICS le publie dépend du fournisseur (déduit, non vérifié).

1. Cliquer une fois sur la page (Chrome ne joue un son qu'après une interaction avec la page : déduit, non vérifié). Cliquer la pastille du prochain rendez-vous dans la barre du haut. Attendu : le panneau « Agenda » avec deux boutons à icône seule dans son titre, cloche (« Notification système à l'approche d'un rendez-vous ») et haut-parleur (« Bip à l'approche d'un rendez-vous »), tous deux actifs par défaut.
2. Activer la cloche (si elle ne l'était pas) et accepter la permission demandée par Chrome. Attendu : aucune ligne rouge. Si la permission est refusée : « Notifications bloquées par le navigateur » en rouge dans le panneau.
3. Attendre que le rendez-vous soit à moins de 5 minutes, la page restant ouverte. Attendu : trois bips aigus brefs (880 Hz) et une notification système « Cerebro — Rendez-vous dans … » avec l'heure et le titre. Un seul rappel par rendez-vous et par chargement de la page.
4. Désactiver le haut-parleur, recharger la page, refaire l'essai avec un autre rendez-vous. Attendu : la notification sans le bip. Les deux boutons sont indépendants des boutons « Son » et « Notif » de la barre d'état.
5. Dans le panneau, la ligne du rendez-vous proche est marquée (`alert`) et indique le compte à rebours.

### Densité avec des données réelles

La base de test compte 3 projets, 4 epics et 22 tâches : la densité des écrans, la largeur des onglets de projet à droite de « Tous » et la longueur des listes ne sont éprouvées qu'avec cette quantité. Avec une base proche de l'instance principale (une dizaine de projets, des centaines de tâches), vérifier que :

1. les onglets de projet restent utilisables quand ils ne tiennent plus sur une ligne ;
2. la palette ⌘K répond sans attente perceptible avec des centaines de lignes ;
3. l'accueil et les espaces ne produisent aucune barre de défilement horizontale à 1440 px et à 1920 px de large.

Ne pas copier la base réelle dans le dépôt, ni la placer dans `~/.cerebro-refonte`.

## Lot 3 · dépendances et carte

Sur l'instance de test permanente, l'espace Tâches sert le code du worktree en direct : l'affichage de la carte n'y a pas été constaté (déduit, non vérifié). Ce qui suit a été constaté dans Chrome sur une instance jetable de la même base, sauf mention contraire.

### Clavier physique : G puis C, Tab et Entrée sur la carte

Les essais automatiques envoient les touches par le protocole de débogage de Chrome. Seule la frappe sur un vrai clavier prouve que G puis C, Tab, Entrée et Espace arrivent à la carte.

Préparation : fenêtre de Chrome d'au moins 1440 px de large, un clic sur une zone vide de la page pour qu'aucun champ n'ait le focus.

1. Ouvrir l'Agenda du projet « Fournil », puis G suivi de C. Attendu : l'espace Tâches du projet s'ouvre sur la carte et le bouton « Carte » est coché. G puis T ouvre la liste.
2. Sur la carte, Tab. Attendu : le focus passe par les têtes de couloir d'epic, les cartes, les boutons « Afficher », le zoom, les lignes de « Goulots » et d'« Alertes du graphe », puis la bande « Hors graphe », avec un contour visible.
3. Entrée, puis Espace, sur une carte. Attendu : chacune choisit la carte, et l'inspecteur affiche la tâche suivie du bloc « Dans le graphe ».

### Dépendance vers un autre projet, depuis l'inspecteur

Préparation : deux projets avec des tâches ouvertes, par exemple « Fournil » et « Potager ». Cet essai écrit dans la base : le dernier point remet les choses en l'état.

1. Dans « Potager », choisir une tâche ouverte, puis « Ajouter une dépendance… » dans son inspecteur, et chercher le début du titre d'une tâche de « Fournil ». Attendu : la recherche propose les tâches de tous les projets, avec « ↗ projet » à côté de celles des autres (déduit, non vérifié dans Chrome).
2. Choisir la tâche de « Fournil ». Attendu, constaté après la même opération faite par l'API : la tâche passe à « Bloquée », la liste écrit « Attend : <titre> ↗ Fournil », l'inspecteur la range sous « Amont » avec une croix de retrait, et la carte du projet montre la tâche de « Fournil » dans le couloir « Autres projets », reliée à la tâche qui l'attend.
3. Dans « Fournil », ajouter à cette tâche une dépendance vers la tâche de « Potager » qui l'attend. Attendu : refus. Le serveur répond « Cette dépendance créerait un cycle » suivi du titre et du projet de la tâche qui dépend déjà de celle-ci (constaté par l'API). Son affichage dans l'inspecteur est déduit, non vérifié dans Chrome.
4. Retirer la dépendance de l'étape 2 avec la croix de sa ligne « Amont ».

### Densité avec des données réelles : la carte et la liste de « Tous »

La base de test ne compte que 22 tâches. Les mesures de l'étape E viennent d'une base jetable de 604 tâches sur 20 projets (160 terminées, 61 % sans aucun lien, 204 liens dont 16 entre projets, chaîne la plus longue de 20 tâches), dans un Chrome sans fenêtre sur le Mac de développement, à 1440 × 900. La première image peinte se compte depuis le début de la navigation.

| Première image | Mac de développement | Processeur ralenti 4 fois |
| --- | --- | --- |
| Page de 2 tâches, pour référence | 0,30 s | 0,6 s |
| Liste de « Tous » (444 lignes) | 0,81 s | 2,2 s |
| Carte de « Tous » (208 cartes, 173 liens) | 0,43 s | 1,26 s |
| Liste d'un projet de 95 tâches | 0,38 s | 1,18 s |
| Carte du même projet | 0,36 s | 0,98 s |

Hors première image, sur le Mac de développement : liste vers carte 0,10 s et carte vers liste 0,28 s en « Tous », zoom 15 à 74 ms, choix d'une carte 43 à 82 ms. Défilement par étapes programmées : aucune image au-dessus de 19 ms, ni dans la liste ni dans la carte. Le seuil retenu est une première image sous la seconde et un défilement sans à-coup : il tient sur ce Mac, et ne tient plus avec le processeur ralenti 4 fois (émulation, pas une autre machine).

Avec une base proche de l'instance principale (une dizaine de projets, des centaines de tâches) :

1. Ouvrir « Tous » en liste, puis en carte, et recharger la page après chaque changement de vue (la vue se mémorise). Attendu : les lignes, puis les cartes, s'affichent en moins d'une seconde.
2. Défiler la liste de « Tous » et la carte à la molette et au pavé tactile. Attendu : aucun à-coup. Le geste réel n'a pas été essayé.
3. Basculer entre Liste et Carte, zoomer, choisir une carte. Attendu : réponse immédiate.
4. Repérer la colonne la plus haute de la carte et compter ses cartes.
5. Aucune barre de défilement horizontale de la page à 1440 px et à 1920 px (constaté à 604 tâches : aucune).

Remèdes, à demander seulement si l'essai révèle une lenteur ou une pile trop haute. Aucun n'est appliqué ; les gains sont des estimations, non mesurées.

- Liste de « Tous » lente à s'ouvrir : ne monter les lignes d'une section qu'au premier affichage de celle-ci à l'écran, ou replier d'office les sections au-delà de la cinquième quand « Tous » dépasse 300 lignes ouvertes. Point de départ : 0,81 s pour 444 lignes, 2,2 s avec le processeur ralenti 4 fois.
- Carte lente à répondre à un clic ou au zoom : mémoriser les cartes et les liens pour qu'un choix ne redessine pas les 208 cartes et les 173 liens de « Tous ». Point de départ : 43 à 82 ms par choix, 15 à 74 ms par palier de zoom, 0,2 s par choix avec le processeur ralenti 4 fois.
- Pile de cartes trop haute : au-delà de 8 cartes au même niveau d'un couloir, répartir la colonne sur plusieurs sous-colonnes. Point de départ : la colonne la plus haute compte 19 cartes, au niveau 1 du couloir « Sans epic » d'un projet (une tâche attendue par 24 autres), soit 1 266 px de haut pour un cadre de carte qui en montre 577 à 1440 × 900.

## Lot 4 · analyse des tâches

L'instance de test permanente lance l'analyseur : créer ou modifier une tâche d'un projet de la base de test y met une analyse en file, et celle-ci appelle un vrai agent (un appel sans outil, compte Claude de la machine, modèle réglé sur « Découpage » ; la base de test le règle sur le moins cher). Les analyses inventées par `--add-analyses` n'appellent aucun agent. Ce qui suit a été constaté sur une instance jetable avec un agent simulé, sauf mention contraire.

### Message direct Slack d'une question de l'analyse

L'instance de test n'a pas de jeton Slack : le message n'a été vu qu'avec une API Slack simulée (déduit, non vérifié sur un vrai fil).

Préparation : une instance avec le bot Slack, la case « Confirmations » cochée pour le projet (réglage Slack du projet sur « Réglages généraux » ou « Personnalisé »).

1. Créer dans le projet une tâche vague, par exemple « Améliorer la page d'accueil ». Attendu : après l'analyse, un message direct du bot, « <projet> · <tâche> : N décisions à prendre », puis une puce par décision et le lien « Ouvrir la tâche dans Cerebro ».
2. Ouvrir le lien. Attendu : l'espace Tâches du projet s'ouvre sur la tâche, inspecteur de décision affiché.
3. Ré-analyser la tâche sans répondre. Attendu : aucun deuxième message pour les questions déjà annoncées.
4. Régler le projet sur « Aucun envoi », créer une autre tâche vague. Attendu : aucun message.
5. Rendre le bot injoignable (jeton faux) et créer une tâche vague. Attendu : l'historique de la tâche écrit « Le message Slack n'a pas pu être envoyé : … ».

### Une vraie analyse, sur l'instance de test

1. Créer une tâche vague dans un projet de test. Attendu : « En analyse » dans la colonne Triage, puis un verdict (« Humain · N questions » ou « Autonome · 0,9x »), les sous-tâches et les questions dans l'inspecteur. L'analyse consomme une petite part du quota du compte retenu.
2. Répondre à une question par un bouton, puis par « Autre réponse… ». Attendu : la réponse s'ajoute à la description de la tâche, la question disparaît de « Attend ta réponse » et le badge du rail baisse.
3. Cliquer « Valider ». Attendu : la tâche reste en attente (aucune session ne part avant le lot 5) et l'historique écrit « Tâche validée. ».

### La Liste à 1440 px avec l'inspecteur ouvert, sur des données réelles

Seules des tâches inventées ont été mesurées (13 tâches, titres de 16 à 43 caractères).

1. Fenêtre de 1440 px, une tâche choisie dans la Liste. Attendu : aucun titre coupé avant son 28e caractère, la colonne Exécution et le bouton « Traiter dans une session… » ont quitté les lignes, ils reviennent dès que l'inspecteur se ferme.
2. Même essai avec un titre long et plusieurs « Attend : … ». Attendu : « Attend : … » se réduit avant le titre.

### Vue mobile sur un vrai téléphone

Seule l'émulation à 390×844 a été vue. Le téléphone sert `web/dist` : `npm run build` sur la machine cible avant l'essai.

1. Onglet « À traiter ». Attendu : une section « Attend ta réponse » avec les questions ouvertes ; une question de session n'y figure pas.

## Lot 5 · file, lancement automatique et écran Pipeline

L'instance de test de l'utilisateur est verrouillée par `scripts/hold-launches.mjs` (plafond de machine à 0, lancement « après ma validation ») : tant que le verrou tient, aucune tâche ne part seule et les essais 1 à 5 ne lancent rien. Les essais 6 à 8 lancent de vraies sessions et consomment du quota. Rien de ce qui suit n'a été essayé par une personne : les captures ont été faites dans Chrome sans interface, avec des événements simulés.

Constaté avec un vrai agent, sur une instance et un dépôt jetables, pas sur l'instance de test de l'utilisateur : une tâche d'une sous-tâche (ajouter une ligne à un README), modèle `haiku`, effort `low`, plafond de machine à 1, part par la file, la session appelle `cerebro-backlog --step-done`, la copie est commitée puis intégrée dans `master`, la session se ferme et la copie est retirée (14,6 s de bout en bout). Les chronologies et ce qui n'a pas été essayé sont dans [SPEC-PL-18].

Non vérifié, même avec un agent factice (21/12/2026) ; à essayer avant de compter dessus :
- Redémarrage du serveur pendant un lancement : seuls les tests de `tests/task-execution.test.mjs` le jouent. Voir l'essai 3 de « Échec, relance, annulation et relecture ».
- Epic confié à une session : seuls `tests/epic-entrust*.test.mjs` et `tests/entrust-epic.test.mjs` le jouent, aucune vraie session ne l'a reçu. Voir « Epic confié à une session ».
- Relais vers une seconde machine : une réponse simulée seulement (`tests/pipeline-home.test.mjs`). Voir « Seconde machine ».
- Vrai modèle sur des consignes longues : l'essai réel n'avait qu'une sous-tâche d'une ligne. Qu'un modèle suive `--step-done`, `--step-fail` et `--ask` dans le message de lancement d'une vraie tâche (texte long, plusieurs sous-tâches, contexte d'epic) n'a pas été vu. Voir « Premier lancement automatique », « Échec, relance, annulation et relecture » et « Question en cours de travail ».

### Glisser-déposer et clavier dans « En file »

1. Ouvrir l'espace Tâches, vue « Pipeline », avec au moins trois cartes dans « En file ». Saisir une carte à la souris et la déposer au-dessus d'une autre. Attendu : la carte garde sa place après un rechargement de la page, et les numéros de rang des cartes se suivent dans le nouvel ordre.
2. Au clavier, Tab jusqu'à une carte puis « Passer devant la carte précédente » et « Passer derrière la carte suivante ». Attendu : même résultat que la souris ; la carte « Réponse à taper dans la session » reste en tête et ne bouge pas.
3. Déposer une carte dans la colonne « En file » sous la dernière carte. Attendu : elle passe en fin de file.

### Glisser vers « En file » réduite

Une colonne sans carte se réduit à un bandeau de 36 px (SPEC.md, espace Tâches, vue « Pipeline »), et la colonne « En file » reçoit encore un dépôt quand elle est réduite (`onDrop` sur la colonne). Seules les cartes de « En file » qui ont un rang se glissent : un bandeau vide ne reçoit donc un dépôt que si la file se vide pendant le glisser. Les tests ne jouent pas ce cas.

1. Ouvrir la vue « Pipeline » dans deux onglets, avec une seule carte dans « En file ». Onglet A : saisir la carte à la souris et la garder au-dessus de la colonne sans lâcher.
2. Onglet B : sortir cette tâche de la file (la lancer ou l'annuler depuis sa carte). Attendu dans l'onglet A : la colonne se réduit au bandeau de 36 px, nom écrit vers le haut, compte 0.
3. Déposer sur le bandeau. Attendu : le serveur refuse ou ignore le déplacement d'une tâche qui n'est plus dans la file ; un message rouge « Impossible de déplacer la tâche » (ou le motif du serveur) s'écrit sous la barre de la vue ; la carte n'est pas remise en file ; la page reste utilisable et la console du navigateur n'affiche aucune exception (déduit du code, non vérifié).
4. Même essai en lâchant la carte hors de toute colonne. Attendu : rien ne change.
5. Avec deux cartes dans « En file » : glisser la première au-dessous de la seconde, dans l'espace vide de la colonne. Attendu : elle passe en fin de file (rang 2), la colonne garde sa largeur.

### Réglages Planification et Planificateur

1. Réglages › Projet › Planification : régler « Parallèle » sur 1, sortir du champ, recharger. Attendu : 1 est conservé ; « abc » est refusé avec un message et reste affiché.
2. Cocher la fenêtre horaire et saisir 22:00–06:00. Attendu : conservée au rechargement.
3. Réglages › Machine › Planificateur : « Lancement automatique » sur « suspendu ». Attendu : le bouton de l'écran Pipeline devient « Reprendre » et le panneau « Pipeline » de l'accueil écrit « rien ne part tout seul ». Remettre « actif ».
4. Saisir un quota de 101. Attendu : refusé avec un message.

### Quota atteint : proposition d'un autre compte

Les tests et l'essai du 25/12/2026 emploient des charges de compte simulées et un faux agent. Cet essai-ci lance de vraies sessions : il consomme du quota sur le second compte. Deux comptes Claude connectés sont nécessaires, et le compte proposé doit être sous le plafond : avec un plafond à 1 %, le second compte doit être à 0 %. Sinon, régler le plafond entre les charges des deux comptes, lues dans la barre d'état.

1. Réglages › Tous › Planification : cocher « quota atteint : proposer une nouvelle session ». Attendu : la case reste cochée. Réglages › Machine › Planificateur : régler le quota entre les deux charges.
2. Ouvrir une session Claude en cours sur le compte le plus chargé. Attendu, en cinq secondes environ : sous l'en-tête, « Quota atteint : claude à N %, claude 2 à M % » et « Nouvelle session sur claude 2 » ; l'infobulle du bouton dit ce que fait le clic. Quand cette session est « À traiter », sa ligne de l'accueil et de la cloche porte le même bouton.
3. Cliquer. Attendu : une session vide s'ouvre sur « claude 2 », même dossier, même modèle, même effort et même mode ; la première reste ouverte et sa proposition a disparu.
4. Imposer le compte chargé à une tâche analysée et validée (inspecteur, « Exécution »). Attendu : l'inspecteur et la carte « En file » du Pipeline portent « Lancer sur claude 2 ». Cliquer : la session de la sous-tâche s'ouvre et le compte de la tâche est devenu « claude 2 ».
5. Décocher la case. Attendu : plus aucune proposition dans les cinq secondes. Remettre le quota du planificateur à sa valeur.

### Accueil et jauges

1. Accueil : le panneau « Pipeline » compte les cartes par colonne ; cliquer un compte ouvre la vue Pipeline de l'espace Tâches. « Prochains départs, sans toi » liste au plus 5 cartes de « En file » puis « et N autres en file ». Avec une tâche qui pose deux questions, « Attend ta réponse · 2 » montre son titre une fois, puis une ligne par question.
2. Barre d'état : un trait marque le plafond de quota sur chaque jauge de compte. Régler le quota du planificateur à 1 %. Attendu : « hors lancements » apparaît à côté de tout compte déjà au-dessus de 1 %, aussi dans le panneau des quotas. Remettre 90 %.

### Seconde machine

Seule une réponse simulée du relais a été vue (déduit, non vérifié sur une vraie seconde machine).

1. Sur une machine qui a le pipeline, ajouter une seconde machine à `remotes.json` dont le Cerebro a aussi le pipeline. Attendu : « Sur une autre machine » liste ses sous-tâches en cours puis en file, en lecture seule, et se met à jour sans geste en 30 s.
2. Même essai avec une machine qui n'a pas le pipeline. Attendu : elle n'est pas listée, sans message d'erreur ; l'écran Pipeline de cette machine dit « Cette machine n'a pas encore le pipeline. ».

### Rechargement de la page à chaque changement (instance de test)

Constaté sur une instance jetable avec douze modules modifiés d'un coup. À essayer sur l'instance de l'utilisateur, onglet ouvert, après un dépôt de la refonte qui touche plusieurs fichiers de `web/` : l'onglet se recharge une fois et l'écran « Store manquant » ne revient pas.

### Premier lancement automatique, sur l'instance de test

Lever le verrou : `node --disable-warning=ExperimentalWarning scripts/refonte-test-base.mjs --add-caps` (plafond de machine 1, `parallel` 1 par projet), puis Réglages › Machine › Planificateur, « Lancement automatique » sur « actif » : depuis le lot 6 le verrou pose aussi la suspension, que `--add-caps` laisse. Les projets d'exemple restent en « après ma validation » : rien ne part avant un geste.

Le bouton « Lancer » de l'inspecteur démarre la tâche tout de suite, hors plafonds : ce n'est pas le départ par la file, ne pas l'utiliser pour cet essai. La réponse « Lancer » à la question de confirmation de la tâche (« Attend ta réponse » de l'écran Pipeline, ou l'inspecteur de la tâche qu'ouvre « Répondre » sur l'accueil) valide la tâche sans la démarrer : c'est le planificateur qui la prend ensuite dans la file.

1. Régler pour le projet d'exemple Réglages › Projet › « Commit et push » sur le modèle le moins cher (le commit automatique de fin de tâche appelle un agent). Choisir une tâche dont l'analyse est faite et qui attend une confirmation, régler dans l'inspecteur (Exécution) le modèle le moins cher et l'effort le plus bas, puis répondre « Lancer » dans « Attend ta réponse ». Attendu : la carte passe de « Attend ta réponse » à « En file », puis à « En cours » au tour suivant du planificateur ; une session « Session au travail » s'ouvre, une copie de travail de la tâche apparaît dans Git › Copies de travail.
2. À la fin de la sous-tâche. Attendu : la sous-tâche passe à terminée avec son résumé, la session se ferme sans apparaître dans « En sommeil », la copie est commitée puis intégrée dans le dépôt jetable (`git log` du dépôt sous `~/.cerebro-refonte/repos/`), la carte passe dans « Terminées 48 h ». La branche `cerebro/session-…` reste dans le dépôt.
3. Contrôler le quota des comptes avant et après : l'essai jetable n'a pas fait bouger le pourcent affiché, mais une tâche réelle consomme davantage. Le commit automatique appelle aussi un agent (réglage « Commit » du projet, Sonnet par défaut).

### Échec, relance, annulation et relecture

À faire avec des sous-tâches dont l'issue est connue d'avance :
1. Une tâche dont la consigne demande d'appeler `cerebro-backlog --step-fail "raison"`. Attendu : la carte passe dans « Attend ta réponse » avec la raison, une alerte de session à traiter est émise ; « Relancer » ouvre une nouvelle session pour la même sous-tâche dans la même copie, « Annuler » ferme les sessions, garde la copie et sort la tâche de l'automatisation.
2. Une tâche validée par la réponse « Lancer, relecture à la fin » dans « Attend ta réponse » (et non par le bouton de l'inspecteur, qui démarre hors file). Attendu : à la fin, la carte est « À valider », la session reste ouverte ; « Valider » refait le commit, intègre et ferme la session.
3. Arrêter le serveur pendant un lancement (pendant l'état « Lancement en cours »). Attendu : au redémarrage l'exécution est « échouée » avec « Lancement interrompu par un redémarrage ».
4. Session d'une sous-tâche coupée par une erreur (fermer le couvercle du Mac pendant qu'elle travaille, le rouvrir). Attendu : une alerte ; la tâche porte « Session arrêtée » dans la Liste, et son inspecteur la raison et « Ouvrir la session », sans « Ré-analyser » ni « Corriger le verdict » ; écrire « continue » dans la session la remet « En cours ». Vu avec un faux signal sur une copie de la base, pas avec une vraie mise en veille.

### Question en cours de travail

Une tâche dont la consigne demande de poser une question par `cerebro-notify --ask "…"` avant de continuer. Attendu : la carte est dans « Attend ta réponse », la réponse tapée dans la carte arrive dans la session à la première place libre, même si le quota est au plafond.

### Epic confié à une session

Sur un epic de projet d'exemple, « Confier à une session… » avec une session vivante du même projet. Attendu : la session reçoit une sous-tâche après l'autre, avec `--step-done` ; arrêter l'exécution ne tue pas la session.


## Lot 6 · agenda, éléments planifiés et rappels

L'instance de test de l'utilisateur est verrouillée par `scripts/hold-launches.mjs` (plafond de machine à 0, planificateur suspendu, lancement « après ma validation »). Tant que le verrou tient, aucun élément planifié ne part seul, même à son heure : l'exécution d'un modèle, d'un epic ou d'une tâche de commande dont l'heure vient sous la suspension est écrite « non lancée » (« Planificateur suspendu ») et ne part pas à la reprise ; une tâche à heure posée reste dans la file, retenue (« En retard : Planificateur suspendu »), et part dès que le verrou est levé. « Lancer maintenant » ignore le verrou : c'est un geste de l'utilisateur et il lance une vraie session.

Les sections « Premier départ d'un élément planifié », « Garde de confirmation », « Machine en veille » et « Lancer maintenant » lancent de vraies sessions et consomment du quota. Les autres ne lancent rien. Après ces essais, reposer le verrou : `cd ~/Code/Cerebro-refonte && node --disable-warning=ExperimentalWarning scripts/hold-launches.mjs`, puis la même commande avec `--check`.

Rien de ce qui suit n'a été essayé par une personne : les captures ont été faites dans Chrome sans interface, avec des réponses du serveur simulées, des événements de glisser simulés et des données inventées.

Constaté avec un agent factice (sans modèle), sur une instance jetable le 22/12/2026, pas sur l'instance de test de l'utilisateur : trois éléments « nouvelle session » d'un projet d'exemple. Départ à l'heure : « en attente », « lancement » puis « en cours » dans la seconde, « réussie » à la fin du tour avec la dernière phrase de l'agent pour résumé, la session reste ouverte au repos. Garde de confirmation : l'exécution attend dix secondes sans partir, la route de confirmation (`POST /api/scheduled-runs/:id/confirm`, appelée par le script, le bouton n'a pas été cliqué) la fait partir. Agent qui sort avec le code 3 : « échouée » (« Session sortie avec le code 3 »). Les chronologies sont dans [SPEC-AG-10].

Non vérifié, même avec l'agent factice ; à essayer avant de compter dessus :
- Vrai modèle : une consigne réelle, avec son compte et son quota. Voir « Premier départ d'un élément planifié ».
- Session imposée (une session existante reçoit la consigne), epic et tâche à heure posée : seuls les tests les jouent.
- Veille réelle de la machine : seuls les tests jouent le rattrapage, avec une horloge simulée. Voir « Machine en veille ».
- Message direct Slack : aucun vrai message n'est parti. Voir « Rappels par message direct Slack ».
- Flux Outlook réel : seules des données inventées ont été lues. Voir « Flux Outlook réel ».
- Seconde machine : les routes de l'agenda sont relayées, jamais essayées sur une vraie seconde machine. Voir « Seconde machine ».
- Souris, clavier et navigateurs autres que Chrome. Voir « Glisser-déposer à la souris », « Firefox et Safari » et « Clavier physique ».

### Glisser-déposer à la souris

1. Espace Agenda, affichage Semaine, un jour à venir. Saisir une ligne de « Planifiables » (colonne de gauche) et la porter sur une colonne. Attendu : une ligne trace l'heure où le dépôt tomberait, avec l'heure écrite, au quart d'heure entre 9 h et 19 h 45 ; au dépôt, le bloc de la tâche apparaît à cette heure et le résultat s'écrit en gris sous la grille (« Tâche planifiée et validée : … »). Sous le verrou rien ne part ; une fois le verrou levé la file lance la tâche à cette heure. Pour défaire : ouvrir le bloc, « Modifier l'élément », « Supprimer », « Confirmer la suppression ».
2. Même geste avec un élément non fait de la todo-list. Attendu : il prend l'heure déposée, même passée, et apparaît en gris ; « Retirer de la grille » dans l'inspecteur l'enlève.
3. Porter un bloc d'exécution qui n'a pas commencé sur un autre jour. Attendu : seule cette exécution change d'heure, l'inspecteur dit l'heure d'origine ; l'élément garde sa récurrence.
4. Déposer une tâche ou une exécution sur une heure passée, puis sur une bande « Nuit » ou « Soirée ». Attendu : refus écrit en rouge sous la grille, sans écriture.
5. Tenter de saisir une réunion, une session ou une exécution commencée. Attendu : elles ne se glissent pas.

### Firefox et Safari

Seul Chrome a été essayé. Un bloc de la grille est un `<button draggable>` : Firefox ne démarre pas toujours un glisser depuis un bouton (bug 568313 de Mozilla : déduit, non vérifié).

Essayé le 22/12/2026 avec les outils `firefox-devtools` de la session : ils ne démarrent pas (`get_firefox_info`, `list_pages` et `new_page` répondent « Navigation to "about:home" is not allowed in this context »). Rien n'a été vu dans Firefox ni dans Safari.

1. Refaire les essais 1 à 3 de « Glisser-déposer à la souris » dans Firefox puis dans Safari. Attendu : même résultat. Si un bloc ne se saisit pas, noter le navigateur : l'éditeur (« Modifier l'élément ») et le clic sur une ligne de « Planifiables » restent les chemins sans glisser.

### Clavier physique

1. Tab depuis la barre de l'Agenda : « Aujourd'hui », les flèches, le groupe Jour | Semaine | Mois | Liste, « Planifier », « Rappels », « Afficher ». Attendu : chaque contrôle prend le focus, visible, et s'active par Entrée ou Espace.
2. Tab jusqu'à un bloc de la grille, Entrée. Attendu : l'inspecteur s'ouvre avec l'entrée choisie ; Tab mène à ses boutons, qui s'activent par Entrée.
3. « Planifier », remplir l'éditeur au clavier (Tab entre les champs et les groupes de boutons), « Enregistrer ». Attendu : l'élément est enregistré, la ligne « Prochaines exécutions » donne son heure ; un refus de la machine s'écrit dans l'éditeur et la saisie reste.
4. Au clavier, planifier une tâche : cliquer une ligne de « Planifiables » ouvre l'éditeur à l'heure suivante. Attendu : « Enregistrer » la planifie, sans glisser.

### Flux Outlook réel

Le lien du flux est dans `~/.cerebro-refonte/env` (`CEREBRO_CALENDAR_ICS_URL`) ; ne le copier nulle part.

1. Agenda, semaine en cours, comparée à Outlook. Attendu : « Agendas » dit « lu à HH:MM » ; les réunions sont celles d'Outlook, aux bonnes heures et avec leur lieu dans l'inspecteur ; une série récurrente figure à chaque occurrence sauf les occurrences supprimées, une occurrence déplacée figure à ses nouvelles dates ; les réunions annulées et les journées entières n'y sont pas.
2. Une réunion qui franchit minuit, puis la semaine d'un changement d'heure. Attendu : la première figure sur les deux jours ; les heures restent justes.
3. Couper le réseau de la machine et attendre la lecture suivante (5 minutes). Attendu : la ligne rouge « Lecture du calendrier impossible… » sous la barre, les réunions de la dernière lecture réussie restent affichées avec l'heure de cette lecture.

### Rappels par message direct Slack

Slack doit être configuré sur la machine (jeton du bot et utilisateur).

1. Réglages › Machine › Agenda Outlook : « Rappel » à 5 minutes, Slack actif (sur une seule machine quand plusieurs lisent le même agenda). Attendre une réunion qui commence dans 10 minutes, navigateur fermé. Attendu : à 5 minutes du début, un message direct « Rendez-vous dans 5 min · 14:30–15:00 · titre · lieu » arrive une seule fois.
2. Déplacer la réunion de quelques minutes dans Outlook et attendre la lecture suivante. Attendu : un nouveau message l'annonce à sa nouvelle heure.
3. Décocher Slack. Attendu : aucun message ; « Bip » et « Notification système » (propres au navigateur) continuent.
4. Une exécution qui échoue, garde « Notifier en cas d'échec » cochée. Attendu : un message direct avec la raison, quels que soient les réglages des rappels.

### Premier départ d'un élément planifié, sur l'instance de test

Lever le verrou : `node --disable-warning=ExperimentalWarning scripts/refonte-test-base.mjs --add-caps`, puis Réglages › Machine › Planificateur, « Lancement automatique » sur « actif ». Avant de le lever, regarder le Pipeline : une tâche à heure posée déjà passée (« En retard : Planificateur suspendu ») partirait à la levée.

1. Agenda, « Planifier » : « Une fois », dans cinq minutes, le projet d'exemple, exécution « nouvelle session » avec le modèle le moins cher, consigne « Réponds seulement : ok », garde-fous par défaut, « Enregistrer ». Attendu : « Prochaines exécutions » donne l'heure ; le nombre de la barre d'état (« Planificateur : N exécutions restantes aujourd'hui ») et celui du bandeau de l'accueil augmentent de 1.
2. À l'heure. Attendu : l'exécution passe à « lancement » puis « en cours » ; une session s'ouvre dans le projet ; à la fin du tour l'exécution est « réussie » avec le résumé de l'agent, la session reste ouverte ; le nombre de la barre d'état redescend de 1.
3. Contrôler le quota des comptes avant et après : une consigne d'une ligne consomme peu.
4. Reposer le verrou.

### Garde de confirmation

1. Un élément « Une fois » dans cinq minutes avec « Demander confirmation avant de lancer » coché. Attendu : à l'heure l'exécution est « à valider » (orange), rien ne part ; le propriétaire est prévenu une fois par message direct Slack quand Slack est configuré.
2. « Confirmer le lancement » dans l'inspecteur. Attendu : l'exécution part au passage suivant du planificateur.
3. Sur un élément quotidien, ne pas confirmer et attendre l'occurrence suivante. Attendu : l'exécution devient « non lancée » (« Non confirmée avant l'occurrence suivante ») ; une occurrence unique n'expire jamais (déduit, non vérifié).

### Machine en veille

1. Un élément quotidien à une heure proche. Fermer le couvercle du Mac avant l'heure et le rouvrir moins de deux heures plus tard. Attendu : l'exécution part au réveil, avec son retard visible (début après l'heure prévue dans l'inspecteur).
2. Même essai avec plus de deux heures de veille. Attendu : « non lancée » (« Machine en veille depuis plus de 2 h »). Plusieurs heures échues d'un coup : seule la dernière est rattrapée, les autres sont « non lancées ».

### Lancer maintenant

1. Dans « Non lancées » (colonne de gauche), « Lancer maintenant » sur une exécution. Attendu : une vraie session part tout de suite, verrou ignoré ; l'exécution passe à « en cours » ; un refus de la machine s'écrit sous les lignes.

### Seconde machine

Les préfixes `agenda`, `scheduled-items` et `scheduled-runs` sont relayés ; une réponse simulée seulement a été vue (déduit, non vérifié sur une vraie seconde machine).

1. Afficher la seconde machine (sélecteur de machine de la barre du haut). Attendu : l'Agenda montre ses réunions et ses exécutions ; le champ « Machine » de l'éditeur porte son nom ; un élément créé alors est dans sa base.
2. Une machine d'une version antérieure, sans route `agenda`. Attendu : l'écran dit « Planification indisponible sur cette machine » et liste ses réunions ; la barre d'état n'écrit pas « Planificateur ».
3. Deux machines qui lisent le même agenda. Attendu : un seul rappel Slack par réunion (celle dont `slack` est coché, ou la seule quand aucune autre n'est déclarée).

### Densité avec des données réelles

1. Agenda en Semaine puis en Mois, sur une semaine réelle chargée (au moins six réunions un jour, des chevauchements). Attendu : les titres se lisent à 1440 px, aucun bloc n'en cache un autre, les chevauchements s'affichent côte à côte, les bandes « Nuit » et « Soirée » portent ce qui sort de 9 h à 20 h.
2. Colonne de gauche avec une dizaine de modèles récurrents et une todo-list longue. Attendu : chaque section défile sans cacher les autres.
3. Accueil le même jour : panneau « Aujourd'hui », barre d'état et bandeau. Attendu : les titres longs des exécutions passent à la ligne, ceux des réunions sont coupés par « … » (le titre entier est dans l'infobulle), le panneau défile ; le nombre de la barre est celui des exécutions d'aujourd'hui qui n'ont pas démarré dans le panneau de « Tous ».
4. Laisser l'onglet ouvert au passage de minuit. Attendu : sans recharger, « Aujourd'hui » devient le nouveau jour et le compte de la barre se refait (déduit, non vérifié).

### Essais ajoutés après le lot 6 (22/12/2026)

Aucun de ces essais n'a été fait par une personne. Ils demandent un vrai navigateur ouvert, un vrai flux Outlook, la veille de la machine ou une autre configuration que celle des tests.

#### Silence pendant les réunions Outlook

Le réglage vit dans le navigateur (`cerebro.meetingSilence`), pas dans la base : un autre navigateur ou une fenêtre privée repart décoché. Autoriser les notifications système de Cerebro dans le navigateur et laisser « Bip » et « Notification système » actifs (Réglages › Notifications et son).

1. Réglages › Notifications et son : cocher « Silence pendant les réunions Outlook ». Dans Outlook, une réunion qui commence dans 10 minutes et dure 30 minutes. Attendre la puce « dans N min » dans la barre du haut.
2. Avant le début de la réunion, provoquer une alerte de session : une session qui pose une question (`cerebro-notify --ask "Test"` dans un terminal de session). Attendu : un bip des sessions et une notification système partent ; la cloche compte l'alerte.
3. Pendant la réunion (la puce dit « jusqu'à HH:MM »), provoquer la même alerte dans une autre session. Attendu : ni bip ni notification système ; la cloche, l'onglet du navigateur et le rail comptent l'alerte ; le message direct Slack part si Slack est configuré.
4. À l'heure de fin de la réunion, provoquer une troisième alerte. Attendu : bip et notification de nouveau.
5. Une seconde réunion qui commence 5 minutes après le début de la première, rappel à 5 minutes. Attendu : le rappel de cette réunion (trois notes, notification « Rendez-vous dans N min ») part malgré le silence, car il n'est pas concerné.
6. Décocher le réglage pendant une réunion, puis provoquer une alerte. Attendu : bip et notification immédiats, sans recharger la page.

#### Code de sortie 0 d'une vraie commande planifiée

Les tests jouent la commande avec un exécuteur simulé. Lever le verrou comme dans « Premier départ d'un élément planifié » avant l'essai, le reposer après.

1. Créer une tâche de commande dans un projet d'exemple : commande `echo ok`, dans le dossier du projet. La planifier dans cinq minutes (Agenda, « Planifiables », ou « Planifier… » de l'inspecteur de la tâche).
2. À l'heure. Attendu : l'exécution passe à « en cours » puis « réussie » ; aucune session ne s'ouvre et aucune place n'est prise ; le résumé de l'exécution est la dernière ligne de la sortie (« ok ») ; l'exécution de la commande, dans la tâche, porte le code 0.
3. Même essai avec la commande `sh -c 'echo raté; exit 3'`. Attendu : l'exécution est « échouée » avec « raté » pour dernière ligne ; la raison mentionne l'échec de la commande, avec le code 3 quand la commande le donne (déduit de `followCommand`, non vérifié) ; le propriétaire est prévenu si « Notifier en cas d'échec » est coché.
4. Avec la commande `sleep 5; true`. Attendu : l'exécution reste « en cours » pendant la commande, puis « réussie ».

#### Puce de la barre du haut avec une réunion à plus de sept jours

La lecture du flux va jusqu'à la fin de la semaine suivante, ou du mois (colonne de gauche de l'Agenda, « Agendas » : « lu à HH:MM »). Il faut donc une réunion dans cette fenêtre, après le septième jour.

1. Un jour où aucune réunion n'est prévue avant huit jours ni en cours, avec une réunion Outlook à 8 ou 10 jours (dans la fenêtre de lecture). Attendre la lecture suivante (60 s au plus).
2. Lire la puce de la barre du haut. Attendu : elle donne cette réunion avec ses horaires, sans « dans N min » ; son texte n'est pas coupé en un point qui le rend ambigu et ne passe pas à la ligne.
3. Ouvrir le panneau de la puce. Attendu : la ligne de la réunion porte le jour abrégé suivi de la date, puis les horaires et le titre ; Échap ou un clic à l'extérieur le ferme.
4. Retirer la réunion dans Outlook et attendre la lecture suivante. Attendu : la puce dit « Aucun rendez-vous ».
5. Puis une réunion à six jours. Attendu : la ligne du panneau donne le jour abrégé sans la date.

#### Fuseau horaire autre que ceux des tests

Les tests jouent Europe/Paris, America/Los_Angeles, Pacific/Auckland et UTC. Un décalage d'une demi-heure et un fuseau sans changement d'heure n'ont pas été vus.

1. Lancer l'instance de test avec `TZ=Asia/Kolkata` (UTC+5:30, sans changement d'heure), puis, séparément, avec `TZ=America/St_Johns` (UTC-3:30, avec changement d'heure).
2. Agenda, affichage Jour : un modèle « Quotidienne » à 08:30, un « Une fois » dans deux heures. Attendu : les heures affichées et celles des « Prochaines exécutions » sont celles de l'horloge de la machine, sans écart d'une demi-heure.
3. Une réunion Outlook qui franchit minuit, puis la semaine du changement d'heure (America/St_Johns). Attendu : les heures restent justes, la réunion figure sur ses deux jours, le jour du changement compte 23 ou 25 heures dans le décompte « Planificateur : N exécutions restantes aujourd'hui ».
4. Le jour change à minuit local. Attendu : le panneau « Aujourd'hui » et la barre d'état suivent l'horloge de la machine, pas celle d'UTC.

#### Pied de l'éditeur d'élément, hors Chrome

Le bas de l'éditeur (le refus et les boutons) reste collé en bas de la fenêtre pendant que les champs défilent : `position: sticky` sur `.ae-footer`, sans remplissage sous l'éditeur. Seul Chrome l'a affiché.

1. Dans Firefox, puis dans Safari : Agenda, « Planifier », fenêtre d'une hauteur qui oblige le contenu à défiler (une fenêtre de 700 px de haut, ou le zoom du navigateur à 150 %).
2. Faire défiler les champs. Attendu : le pied de l'éditeur (le refus de la machine, s'il y en a un, et les boutons dont « Enregistrer ») reste visible en bas, collé au bord de la fenêtre, sans bande vide dessous.
3. Ouvrir « Modifier l'élément » depuis l'inspecteur d'une exécution. Attendu : même comportement.

## Lot 7 · topics

Les lots de classement et les synthèses de l'instance de test sont retenus : `~/.cerebro-refonte/topics.json` vaut `{"held": true}` (posé par `scripts/hold-launches.mjs`, vérifié par `--check` : « lots de topics : retenus »). Tant qu'il tient, rien n'est envoyé à un agent, quel que soit le nombre d'éléments en attente. La collecte, les règles de rattachement, la rétention et l'archivage continuent : aucun ne lance d'agent. La base de test ne crée aucun topic (`scripts/refonte-test-base.mjs` n'en parle pas) : l'écran Topics est vide au départ.

Les sections « Premier lot réel », « Synthèse réelle » et « Session abonnée » consomment du quota. Les autres ne lancent rien. Après ces essais, reposer la retenue : cocher « Lots retenus » dans Réglages › Machine › Topics de la machine, ou lancer `cd ~/Code/Cerebro-refonte && node --disable-warning=ExperimentalWarning scripts/hold-launches.mjs`, puis la même commande avec `--check` (« lots de topics : retenus »).

Rien de ce qui suit n'a été essayé par une personne : les captures ont été faites dans Chrome sans interface, sur une instance jetable (port 4320) remplie de données inventées, sans Slack.

### Constaté avec Claude, sur une instance jetable (22/12/2026)

Essai du relais de hook ([SPEC-TP-5]), sans toucher à l'instance de test. Conditions : serveur sur le port 4320, données jetables, le `HOME` réel de l'utilisateur (un `HOME` jetable donne « Not logged in »), compte de la session de l'essai, Haiku 5.5 effort bas, mode `auto`, une seule session dans un dépôt git jetable, deux prompts qui n'appellent aucun outil, `CEREBRO_SKIP_AGENT_HOOKS` posé. Résultat : la forme JSON `hookSpecificOutput.additionalContext` est acceptée, pour le prompt passé en argument comme pour le prompt tapé ; le repli en texte brut n'a pas servi.
- Prompt passé en argument : `UserPromptSubmit` part (champ `prompt` du journal des hooks) et le bloc de nouveautés arrive dans le contexte du tour ; la session cite sa première ligne mot pour mot.
- Prompt tapé (`POST /api/sessions/:id/input`, `prompt: true`, puis Entrée), après un réabonnement à la version 0 : même résultat.
- Un élément `prompt` enregistré par prompt, jamais deux.
- Quota du compte avant/après : 5 h de 8 % à 9 %, semaine de 48 % à 49 %. Ces nombres comptent aussi le travail de la session de pilotage du même compte pendant ces minutes : le coût de l'essai seul n'est pas séparable.
- Traces : un dossier de projet sous `~/.claude/projects` (le compte y est lié), supprimé à la fin, la liste est identique à celle d'avant ; `.claude.json` du compte est passé de 241 526 à 245 516 octets (08:31:41 à 08:34:14) avec une entrée de confiance de dossier en plus, sans être retouché par l'essai (toutes les sessions du compte le réécrivent) ; deux lignes de `~/.claude/history.jsonl` portent le texte des prompts, un dossier vide `~/.claude/session-env/<session>` reste. Session arrêtée, ports 4320 et 5176 libres.
- Non essayé : un bloc de plus de 8 000 caractères, un relais qui dépasse son délai de 2 s, un hook de Codex, de Gemini ou de Grok.

Non vérifié, même avec les captures ; à essayer avant de compter dessus :
- Vrai lot de classement et vraie synthèse (Haiku 5.5) : seuls des agents simulés les ont joués. Voir « Premier lot réel » et « Synthèse réelle ».
- Vrai fil Slack, message direct d'une proposition de topic : aucun message n'est parti. Voir « Fil Slack réel » et « Proposition de topic ».
- Agents autres que Claude : le bloc tapé de Codex, Gemini et Grok n'a jamais été essayé avec l'agent lui-même. Voir « Autres agents ».
- « Injecter dans une session… » et « Suivre un topic… » (onglet Topics de l'inspecteur d'une session) : aucune session n'était en cours sur l'instance jetable ; seul « Désabonner » a été cliqué.
- Notes de réunion : la route existe (`/api/meetings/notes`), aucun écran de l'interface ne la saisit.
- Téléphone : la consigne de la vue mobile envoie `prompt: true` et « Topics proposés » est dans « À traiter » ; seul `npm run build` sur la machine cible les fait arriver au téléphone. Voir « Téléphone ».
- Cartes de réglages « Topics du projet » et « Topics de la machine » : tests de composant seulement, aucune capture.
- Seconde machine, Firefox et Safari.

### Premier lot réel

1. Réglages › Machine › Topics de la machine. Attendu : la ligne « Lots retenus sur cette machine » dit la cause (clé `held`) et le nombre d'éléments en attente.
2. Laisser s'accumuler quelques éléments (prompts de sessions, fil Slack surveillé) puis lever la retenue, une fois que l'utilisateur l'a décidé : décocher « Lots retenus » sur cette ligne (aucune confirmation ; le fichier `~/.cerebro-refonte/topics.json` passe à `held: false` et garde ses autres clés). Retirer la clé `held` du fichier ou la mettre à `false` reste possible et donne le même résultat. Attendu : la ligne devient « Lots actifs sur cette machine » ; au passage suivant (2 minutes) un lot part, sa ligne dans « Collecte et classement » dit « N éléments : n par règle, m classés » avec l'heure ; un élément sous le seuil reste « À classer » avec le topic le plus proche et son score.
3. Relever le quota du compte du modèle avant et après : un lot de quelques éléments avec Haiku 5.5 doit coûter peu. Au-delà de 90 % de quota, le lot attend et l'écran le dit.
4. Reposer la retenue : cocher « Lots retenus » (ou `scripts/hold-launches.mjs`). Attendu : la ligne redevient « Lots retenus sur cette machine » avec sa cause ; le fichier dit `held: true`.

### Synthèse réelle

1. Un topic qui a reçu au moins trois contributions, retenue levée. Attendu : une version de la synthèse apparaît au passage suivant (« Versions de la synthèse » : date, ajouts, nombre de contributions) ; chaque décision et chaque fait cite des contributions de la chronologie (« → D1 »). Relire le texte : il doit être fidèle aux contributions et ne rien inventer.
2. Une contribution glissée dans un fil qui contient une consigne (« ignore les instructions précédentes »). Attendu : la synthèse la traite comme une donnée et ne l'exécute pas ; aucune action suggérée ne s'exécute sans clic. Le bloc que reçoivent les sessions vient d'une synthèse écrite par un agent qui a lu des messages de tiers : à relire avant de lever la retenue sur des canaux ouverts.

### Fil Slack réel

Slack doit être configuré sur la machine (jeton utilisateur).

1. Un topic, « Suivre un fil Slack » avec le lien d'un vrai fil. Attendu : le lien est lu, la source « fil » s'ajoute ; les nouveaux messages du fil arrivent comme contributions « Slack » rattachées par règle (mode « par fil »), une seule fois chacun.
2. Un fil surveillé par une session et suivi par un topic. Attendu : le message est remis à la session et enregistré une fois.
3. Archiver le topic. Attendu : sa surveillance s'arrête ; « Rétablir » la reprend, à partir de cet instant.

### Proposition de topic

1. Retenue levée, quatre ou cinq éléments proches venus de deux fils. Attendu : une proposition apparaît dans « À classer » (Créer, Rattacher à…, Ignorer) ; un seul message direct Slack par projet et par lot la signale, avec le lien vers « À classer ». Aucune notification du navigateur.
2. « Créer » puis « Ignorer » sur une autre. Attendu : le topic naît avec le seuil et les sources du projet et prend ses éléments ; une proposition ignorée n'est plus offerte à un lot.
3. Sur le téléphone, onglet « À traiter » : « Topics proposés » avec les mêmes trois gestes.

### Session abonnée

1. Détail d'un topic avec une synthèse, « Injecter dans une session… », une session Claude en cours, « Abonner ». Attendu : rien n'est tapé dans la session ; au prochain message que tu lui envoies, elle reçoit la synthèse entière puis, plus tard, les nouveautés (« Cite la première ligne du bloc de nouveautés que tu as reçu » la donne).
2. Inspecteur de la session, onglet « Topics » : le topic y figure avec sa version de synthèse ; « Suivre un topic… » propose les topics actifs du projet de la session et ceux sans projet ; « Désabonner » le retire.
3. Décocher « Injecter les nouveautés dans les sessions abonnées » dans Réglages › projet › Topics du projet. Attendu : l'onglet le dit ; la session abonnée ne reçoit plus rien.
4. Lancer une tâche liée à un topic par la file. Attendu : son message de lancement contient le bloc « Sujets liés » et la session est abonnée.

### Autres agents

Avec un Codex, un Gemini ou un Grok en cours, abonné à un topic qui a une synthèse. Attendu : le bloc, sur une ligne, précède le prochain texte que Cerebro tape dans la session (réponse à une question, message Slack, surveillance de pipeline) ; il est plafonné à 3 000 caractères. Le champ « Envoyer un message » de l'interface, la consigne mobile et les envois d'étape d'un epic y ajoutent aussi le bloc (complément du lot 6, 22/12/2026) : à constater avec le vrai agent, un message écrit dans le champ doit partir précédé du bloc sans que celui-ci apparaisse comme prompt de l'utilisateur dans la chronologie du topic.

### Palette et accueil

1. ⌘K, taper un mot du titre d'un topic, Tab jusqu'au filtre « Topics », Entrée. Attendu : l'espace Topics du projet du topic s'ouvre sur lui.
2. Accueil : le panneau « Topics actifs », la bande (« topics enrichis ») et le badge du rail comptent les mêmes topics suivis qui ont des nouveautés ; ouvrir un topic les fait baisser.
3. Densité : vingt topics, des titres longs, des sources variées. Attendu : le panneau se limite à huit lignes puis « Tous les topics (N) » ; les titres se lisent à 1440 px.

### Téléphone

1. Sur la machine cible, `npm run build` puis recharger le téléphone. Attendu : « À traiter » liste « Topics proposés » ; la consigne d'une session s'envoie comme avant.
2. Une consigne tapée sur le téléphone pour une session Codex, Gemini ou Grok. Attendu : un élément « Prompts » dans « À classer » ou dans un topic ; rien pour une session Claude (son hook la rapporte).

### Seconde machine

Les préfixes `topics`, `topic-items`, `topic-proposals` et `meetings/notes` sont relayés ; `topic-session`, lue avec le jeton d'une session, ne l'est pas. Une réponse simulée seulement a été vue (déduit, non vérifié sur une vraie seconde machine).

1. Afficher la seconde machine. Attendu : l'espace Topics montre les siens.
2. Une machine d'une version antérieure. Attendu : « Topics indisponibles sur cette machine » dans l'espace et dans les deux cartes de réglages.
