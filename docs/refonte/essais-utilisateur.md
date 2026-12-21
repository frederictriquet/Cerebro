# Refonte · essais que seul l'utilisateur peut faire

Ce que les tests automatiques et les captures de la branche `refonte` ne peuvent pas vérifier, lot par lot. Chaque lot ajoute ses points à sa clôture.

Ces essais se font sur l'instance de test permanente (interface sur le port 5174, API sur le port 4318), jamais sur l'instance principale. Aucun ne lance de session réelle : là où un bouton de lancement existe, la procédure dit de ne pas cliquer dessus.

Un résultat attendu qui n'a pas été observé dans Chrome porte la mention « déduit, non vérifié ».

## Lot 2 · cadre de l'interface

### Clavier physique : ⌘K, ⌘+Entrée, ⌘1 à ⌘9, G puis une lettre

Les essais automatiques envoient les touches par le protocole de débogage de Chrome, qui contourne les raccourcis du navigateur : seule la frappe sur un vrai clavier prouve que ⌘K, ⌘+Entrée, ⌘1 à ⌘9 et G puis une lettre arrivent à la page.

Préparation : instance de test permanente ouverte dans Chrome, fenêtre d'au moins 1280 px de large, au moins deux projets actifs à droite de « Tous ». Cliquer une fois sur une zone vide de la page pour que le focus ne soit dans aucun champ. Sur un clavier AZERTY, les chiffres se lisent sur la position de la touche : ⌘& est le premier.

1. ⌘K depuis l'accueil. Attendu : une fenêtre s'ouvre au centre, le curseur est dans « Rechercher, lancer, aller à… », cinq filtres Tout · Sessions · Tâches · Agenda · Actions dont « Tout » actif.
2. ⌘K encore. Attendu : la fenêtre se ferme.
3. Cliquer dans « Nouvelle tâche… » du panneau « Todo perso », taper « essai », puis ⌘K. Attendu : la palette s'ouvre malgré le champ actif. Échap la ferme et le champ contient encore « essai » (le vider ensuite).
4. Ouvrir une session en cours (agent vivant) et cliquer dans son terminal, ⌘K. Attendu : la palette s'ouvre. Ctrl+K dans le terminal n'ouvre rien : la touche va au terminal. Échap ferme la palette.
5. ⌘K, taper un mot du titre d'une session. Attendu : résultats groupés par section, première ligne choisie. ↓ jusqu'à la dernière ligne, puis encore ↓ : le choix reste sur la dernière. ↑ jusqu'à la première, puis encore ↑ : il reste sur la première. Tab : le filtre suivant s'active (Sessions) et la liste se réduit ; Maj+Tab : retour à « Tout ».
6. Entrée sur une ligne de session. Attendu : l'écran de la session s'ouvre et la palette se ferme.
7. Cliquer l'onglet d'un projet, ⌘K, taper « essai », puis ⌘+Entrée. Attendu : la fenêtre « Nouvelle session · <projet> » s'ouvre avec « essai » dans le champ du prompt, rien n'est lancé (ne pas cliquer sur le bouton de lancement), Échap la ferme. Avec « Tous », la fenêtre commence par le choix du projet, puis affiche le formulaire avec le texte.
8. Focus hors champ, ouvrir l'espace Git. ⌘1 (ou ⌘& en AZERTY). Attendu : l'onglet du premier projet s'ouvre et l'écran reste sur Git. ⌘2 : le deuxième projet. Un chiffre sans onglet (⌘9 avec deux projets) : rien. « Tous » n'a pas de chiffre. Dans un champ de saisie (« Chercher un réglage… » des Réglages), ⌘1 ne change pas de projet. Si Chrome change d'onglet du navigateur à la place, essayer Ctrl+1, que la page accepte aussi, ou ouvrir l'instance dans une fenêtre d'application de Chrome (déduit, non vérifié).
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
