# Refonte · signalement de bug

Demande de l’utilisateur du 29/12/2026 : un widget flottant, affichable ou masquable dans les Réglages, pour signaler un défaut de Cerebro. Le rapport prend l’URL de la page, une capture d’écran, un texte et d’éventuelles images ; il est remis à une session de correction du projet Cerebro, réutilisée d’un rapport à l’autre.

Décision de l’utilisateur du 29/12/2026 : la capture est la capture native du navigateur (`navigator.mediaDevices.getDisplayMedia`). Un point marqué « choix du 29/12/2026 » vient du découpage de la tâche ; un point marqué « choix de cette spec » a été tranché en l’écrivant. Les deux restent réversibles.

## [SPEC-BR-1] Widget

- Bouton flottant en bas à droite, au-dessus de la barre d’état, sur tous les écrans du bureau, avec l’infobulle « Signaler un bug ». Le panneau s’ouvre au-dessus du bouton.
- Dans une session dont le panneau de droite est fermé, la barre de message atteint ce coin : elle laisse 52 px à droite tant que le widget est affiché, et le bouton ne couvre ni son champ, ni « Envoyer », ni le terminal. Sous 800 px de large, le panneau de droite passe par-dessus la session et la place est toujours laissée.
- Le widget est monté hors de l’arbre de la machine affichée (`web/src/App.tsx`) : changer de machine garde le brouillon.
- Bureau seulement, pas dans la vue mobile (choix du 29/12/2026) : le widget n’est pas monté quand `isMobilePath` est vrai (`web/src/mobile/redirect.ts`). La capture native manque à Chrome et Firefox sur Android et à la WebView Android ; Safari sur iOS ne l’a que depuis la version 27 (données de compatibilité MDN, lues le 29/12/2026).
- Le widget n’est pas monté sur l’écran « Token requis » : aucune route ne répondrait.
- Une fenêtre modale (`<dialog>` ouvert par `showModal`, `web/src/Dialog.tsx`) rend le bouton inaccessible tant qu’elle est ouverte. Pour signaler un défaut d’une fenêtre, copier une capture faite avec le système, fermer la fenêtre et coller l’image dans le panneau (choix de cette spec).

Tests attendus : bouton présent sur le bureau, absent sous `/mobile` et `/mobile/` ; de 700 à 1920 px de large, aucun recouvrement avec la barre d’état, la barre de message et le terminal.

## [SPEC-BR-2] Réglage

- Carte « Signalement de bug » de la colonne Machine des Réglages, après « Notifications et son », avec un interrupteur « afficher le bouton » (choix du 29/12/2026). Infobulle du libellé : « Ce réglage vaut pour ce navigateur. »
- Valeur mémorisée par navigateur, comme le son : clé `cerebro.bugReport`, lue et écrite par `readFlag` et `writeFlag` (`web/src/storage.ts`). Widget affiché par défaut (choix du 29/12/2026).
- Le bouton apparaît ou disparaît au clic, sans recharger la page. Masquer le widget ferme le panneau et garde le brouillon. Un choix que le navigateur ne peut pas mémoriser s’applique jusqu’au rechargement, et la carte le dit.
- La carte entre dans le catalogue (`web/src/settings/catalog.ts`, mots-clés « bug signaler rapport widget capture ») et dans la liste des cartes de [SPEC-UI-9], mise à jour avec le code.

Tests attendus : sans valeur enregistrée, le widget est affiché ; décocher le masque aussitôt et le choix survit à un rechargement ; la recherche « bug » trouve la carte.

## [SPEC-BR-3] Capture d’écran

- Un clic sur le bouton flottant relève l’URL et lance la capture, puis ouvre le panneau quand la capture est prise ou a échoué (choix de cette spec) : le navigateur n’accepte `getDisplayMedia` que dans la suite directe d’un geste, et le panneau ne doit pas figurer sur l’image. Le bouton et le panneau sont masqués pendant la capture. Aucune capture n’est demandée quand le panneau sait déjà qu’aucun projet Cerebro n’existe, et « Reprendre la capture » est alors masqué ([SPEC-BR-6]).
- Options demandées : `displaySurface: 'browser'`, `preferCurrentTab: true`, `selfBrowserSurface: 'include'`, sans son. Chrome et Edge proposent alors l’onglet courant ; Firefox et Safari ignorent `preferCurrentTab` et `selfBrowserSurface`, et l’utilisateur choisit la surface. Le navigateur demande l’autorisation à chaque capture, sans moyen de la mémoriser. Quand `CaptureController` existe, `setFocusBehavior('no-focus-change')` garde Cerebro au premier plan si un autre onglet est choisi.
- Une seule image est tirée du flux, 0,5 s après la première reçue : la barre « partage de cet onglet » de Chrome redimensionne la page en arrivant. Sans image au bout de 5 s, la capture a échoué. L’image est dessinée dans un canevas et convertie en PNG ; toutes les pistes sont arrêtées dès qu’elle est dessinée, y compris en cas d’erreur, pour que l’indicateur de partage disparaisse.
- La taille de l’image est celle que donne le navigateur, sans demande de définition. Mesuré le 29/12/2026 avec Chrome sans fenêtre : une page de 1440 points de large donne 1440 pixels, y compris avec un `devicePixelRatio` de 2, et l’image est réduite à la taille de l’écran quand celui-ci est plus petit que la page. L’écran de Chrome sans fenêtre fait 800 × 600 par défaut : un essai qui juge la lisibilité passe `--screen-info={1440x1040}`.
- Un PNG de plus de 20 Mio, limite du serveur (`MAX_IMAGE_BYTES`, `shared/attachments.ts`), est réduit, proportions gardées, jusqu’à passer dessous.
- La capture est envoyée comme les images jointes et compte pour un brouillon : rouvrir le panneau la retrouve, même sans texte.
- La miniature permet de vérifier l’image. « Retirer » l’enlève du rapport ; « Reprendre la capture » masque le panneau, capture à nouveau et remplace l’image. L’URL du rapport reste celle du premier clic. Une reprise refusée ou échouée garde la capture précédente et le dit : « Capture refusée. La précédente reste jointe. » (choix de cette spec).
- Capture impossible ou refusée : le panneau s’ouvre avec un message visible, et l’envoi reste possible avec ou sans images collées ou choisies (choix du 29/12/2026).

| Cas | Message du panneau | « Reprendre la capture » |
|---|---|---|
| `navigator.mediaDevices?.getDisplayMedia` absent, page hors contexte sécurisé (HTTP hors localhost) | « Capture indisponible : la page n’est pas servie en HTTPS ni depuis localhost. Colle ou choisis une image. » | masqué |
| `getDisplayMedia` absent en contexte sécurisé | « Capture indisponible dans ce navigateur. Colle ou choisis une image. » | masqué |
| `NotAllowedError` | « Capture refusée. Reprends-la, ou colle ou choisis une image. » | proposé |
| Autre erreur, dont l’envoi de l’image au serveur | « Capture échouée : <message de l’erreur>. Reprends-la, ou colle ou choisis une image. » | proposé |

Tests attendus : une capture réussie donne un PNG de la page sans le bouton ni le panneau, et arrête les pistes ; une image trop lourde est réduite sous la limite ; chaque ligne du tableau affiche son message et laisse « Envoyer » actif dès qu’un texte est saisi.

## [SPEC-BR-4] Saisie et envoi

- Contenu du panneau : URL relevée (lecture seule), capture ou message de [SPEC-BR-3], champ « Que se passe-t-il ? », bande des images jointes, bouton « Choisir des images », « Envoyer » et « Annuler ».
- Texte obligatoire, de 1 à 20 000 caractères ; capture et images facultatives (choix de cette spec).
- Images ajoutées par collage, glisser-déposer ou sélection de fichiers, avec le mécanisme existant (`useAttachedField`, `web/src/attachments.tsx`) : jeton « [Image #N] » dans le texte, miniature, retrait. Formats PNG, JPEG, GIF et WebP, 20 Mo au plus par image, comme les autres pièces jointes.
- Une image déposée n’importe où dans le panneau est jointe ; plusieurs images déposées ou choisies ensemble le sont toutes. Un autre fichier est refusé avec un message.
- Une image dont l’envoi échoue est retirée du rapport, comme dans les autres champs, et le panneau demande de la joindre de nouveau.
- « Envoyer » (ou ⌘+Entrée) attend la fin de l’envoi des images. Un refus ou une panne du serveur s’affiche dans le panneau, qui garde le texte, la capture et les images.
- Fermer le panneau (bouton flottant, Échap) garde le brouillon en mémoire jusqu’au rechargement de la page. Rouvrir un brouillon ne relance pas la capture. « Annuler » l’efface.
- Après l’envoi, le panneau dit ce qui s’est passé (« Envoyé à la session », « Session reprise avec le rapport », « Session occupée : le rapport partira à la fin du tour », « Nouvelle session ouverte ») avec un lien vers la session, et le brouillon est effacé.

## [SPEC-BR-5] Machine et URL

- Le rapport va toujours à la machine qui sert l’interface, même quand une autre machine est affichée (choix du 29/12/2026) : c’est son code d’interface qui est à l’écran.
- Les appels du widget, envoi des images compris, n’utilisent donc pas `apiBase()` et partent sans le préfixe `/m/<machine>`. `bug-reports` reste hors de `RELAYED_API_ROUTES` (`server/remotes.ts`) et est déclaré local, avec cette raison, dans `tests/relay-routes.test.mjs`.
- Le lien vers la session vise la machine locale (`#/s/<id>`, sans passer par `href()`, qui ajouterait la machine affichée).
- L’URL du rapport est `window.location.href` et garde « #/m/<machine> » quand une autre machine est affichée (choix du 29/12/2026).
- Le paramètre `token` est retiré de l’URL avant l’envoi : `/?token=…` porte le jeton d’accès de Cerebro, qui finirait sinon dans la conversation de l’agent (choix de cette spec).

Tests attendus : depuis `#/m/autre/git`, le rapport part vers `/api/bug-reports` et son URL contient `#/m/autre/git` ; `?token=secret` n’apparaît ni dans la requête ni dans le message.

## [SPEC-BR-6] Projet Cerebro

- Le projet Cerebro est celui dont le dossier est celui du serveur en cours d’exécution : `ROOT` (`server/config.ts`) et `Project.path` sont comparés par égalité de leurs chemins réels (`realpath`) (choix du 29/12/2026). Un sous-dossier ou un dossier parent ne convient pas. Un projet dont le dossier n’existe plus est ignoré.
- Aucun projet ne correspond : erreur visible dans le widget, aucun projet n’est créé (choix du 29/12/2026). Message : « Aucun projet Cerebro sur cette machine : le dossier du serveur (<ROOT>) n’est le dossier d’aucun projet. » Il s’affiche dès l’ouverture du panneau et « Envoyer » est inactif. Il n’est dit qu’une fois : un clic plus rapide que la lecture du projet prend une capture, qui est abandonnée sans second message.
- Plusieurs projets correspondent : le premier projet actif dans l’ordre des onglets, sinon le premier en pause (choix de cette spec). Ouvrir ou reprendre une session réactive un projet en pause, comme aujourd’hui.
- Un serveur lancé depuis une copie de travail ou depuis l’instance de test a un autre `ROOT` : le widget y affiche l’erreur, sauf si un projet pointe sur ce dossier.

Tests attendus : dossier du projet donné par un lien symbolique → trouvé ; aucun projet → 409 avec le message, et la liste des projets est inchangée.

## [SPEC-BR-7] Session de correction

- Une seule session, dont l’identifiant est mémorisé côté serveur ([SPEC-BR-10]) (choix du 29/12/2026).

| Session mémorisée | Effet |
|---|---|
| En cours (`starting`, `running`, `waiting`, `idle`) | elle reçoit le rapport ([SPEC-BR-8]) |
| Terminée (`exited`) | elle est reprise par `SessionManager.resume`, avec le rapport pour prompt de reprise |
| Supprimée, non reprenable (pas d’`agentSessionId`) ou reprise en échec | nouvelle session, dont l’identifiant remplace l’ancien |
| Aucune, ou session d’un autre projet que le projet Cerebro actuel | nouvelle session |

- Nouvelle session : réglages de session par défaut du projet (agent, modèle, effort, mode), ses extensions et son mode de dossier, compte Claude choisi automatiquement (choix du 29/12/2026 pour les réglages par défaut). Son titre est « Signalements de bug » et son prompt de lancement est le message du rapport ([SPEC-BR-9]).
- La session est créée avec `rememberDefaults: false` : le rapport ne remplace ni les réglages ni le prompt mémorisés du formulaire « Nouvelle session ».
- Ouvrir ou reprendre cette session est un geste de l’utilisateur : elle part même au plafond de sessions ([SPEC-PL-5]).
- Le prompt de reprise part avec la commande de l’agent, plutôt que d’être tapé avant qu’il soit prêt. Essai réel du 29/12/2026 : Claude, Codex et Gemini (agy) reprennent la conversation et répondent au prompt ; Grok accepte l’identifiant de la session et envoie le prompt, sa réponse n’a pas pu être observée (crédits épuisés).
- Un agent qui refuse sa commande s’arrête en moins de 2 s (conversation introuvable : 0,7 à 1,8 s mesurées avec Claude, Codex et Grok). Le serveur relit donc l’état de la session 3 s après une création ou une reprise : si elle s’est arrêtée, la reprise ou la création a échoué. Gemini ouvre une nouvelle conversation avec le rapport quand la sienne est introuvable.
- Quand une reprise échoue, le panneau affiche sa raison à côté de « Nouvelle session ouverte ».
- Les rapports sont traités l’un après l’autre côté serveur : deux envois simultanés n’ouvrent pas deux sessions.

Tests attendus : deux rapports de suite → une session ; session terminée → reprise avec le même identifiant ; session supprimée, sans `agentSessionId` ou reprise en échec → nouvelle session mémorisée ; deux envois simultanés sans session → une seule session ; réglages par défaut du projet inchangés après l’envoi.

## [SPEC-BR-8] Livraison à une session ouverte

- Le rapport est tapé par `typeIntoSession` (`server/session-input.ts`), sans fermeture de dialogue, seulement quand la session est `idle`, sans question ouverte (`pendingQuestions`), sans brouillon (`hasDraft`) et sans suppression ni opération Git en cours sur son dossier (`isHeld`).
- Sinon le rapport est conservé et livré à la fin du tour, jamais tapé sur un dialogue ouvert (choix du 29/12/2026). Cela vaut pour `starting`, `running` et `waiting`, et pour un prompt en cours de saisie.
- La livraison est retentée à chaque changement d’état de la session et toutes les 5 s tant qu’un rapport attend, car effacer un brouillon n’émet aucun événement (choix de cette spec).
- Les rapports en attente partent dans l’ordre d’arrivée, un seul à la fois : le suivant attend la fin du tour ouvert par le précédent (choix du 29/12/2026). Un nouveau rapport passe après ceux qui attendent déjà.
- Une session terminée est elle aussi laissée en paix pendant sa suppression ou une opération Git sur son dossier : le rapport attend, au lieu d’ouvrir une nouvelle session.
- Si la session se termine ou est supprimée avant la livraison, [SPEC-BR-7] s’applique au plus ancien rapport en attente ; les suivants attendent la fin de son tour. Si l’ouverture de la nouvelle session échoue alors, ils restent conservés, `deliveryError` donne la raison au panneau, et l’essai suivant a lieu au prochain rapport, au prochain démarrage du serveur ou quand la session est reprise à la main.
- Cet échec, ou une reprise impossible remplacée par une nouvelle session, survient sans requête du navigateur pour le dire : la session terminée lève aussi l’alerte habituelle (`alertAttention`, notification du navigateur) avec la raison. Une session supprimée ne peut pas la porter : seul le panneau montre alors l’échec.
- Terminal hors d’atteinte pour une session ouverte : `deliveryError` donne la raison, le rapport reste en attente et la saisie est retentée toutes les 5 s. Aucune alerte n’est levée : elle mettrait la session en attente de réponse et bloquerait la livraison.
- Un rapport quitte la file après une saisie réussie. Un arrêt normal du serveur attend la fin de la livraison en cours. Un arrêt brutal entre la saisie, ou le lancement de l’agent, et l’écriture de la file peut le livrer deux fois.
- Un point sur le bouton flottant signale qu’un rapport attend ou que sa livraison a échoué ; le panneau dit lequel des deux.

Tests attendus : session `running` → rien n’est tapé, puis livraison au passage à `idle` ; session `waiting` → rien n’est tapé, dialogue intact ; brouillon présent → livraison après son effacement ; plusieurs rapports en attente → un par tour, dans l’ordre, une seule fois ; session terminée ou supprimée avant la livraison → reprise ou nouvelle session ; échec → `deliveryError` et alerte, sans nouvel essai en boucle.

## [SPEC-BR-9] Message remis à l’agent

- Même message pour le prompt d’une nouvelle session et pour une session ouverte. Il contient l’URL de la page, le chemin de la capture, le texte et les chemins des images jointes :

```text
[Signalement de bug sur Cerebro, 29/12/2026 15:04]
URL de la page : http://localhost:4317/#/m/autre/p/3f2a/git
Capture d’écran : /Users/moi/.cerebro/attachments/project-3f2a/2026-12-29T14-04-11-512Z-a1b2c3.png
Description :
Le bouton « Diff » reste grisé après l’intégration, voir /Users/moi/.cerebro/attachments/project-3f2a/2026-12-29T14-04-40-030Z-d4e5f6.png
Images jointes :
- /Users/moi/.cerebro/attachments/project-3f2a/2026-12-29T14-04-40-030Z-d4e5f6.png
Reproduis ce défaut, corrige-le dans ce projet, puis vérifie qu’il a disparu.
```

- Date et heure de la machine qui reçoit le rapport.
- Sans capture : « Capture d’écran : aucune ». Sans image jointe : la rubrique « Images jointes » est absente.
- Chaque jeton « [Image #N] » du texte est remplacé par le chemin de son image, comme dans les autres champs de saisie.
- Chemins absolus sur la machine qui reçoit le rapport, lisibles par l’agent.
- Les fins de ligne du texte deviennent `\n` et les caractères de contrôle sont retirés, sauf `\n` et la tabulation : tapé dans un terminal, un `\r` enverrait le message avant sa fin et un Échap agirait comme une touche.

Tests attendus : message exact avec capture et deux images, sans capture, sans image ; texte contenant `\r\n` et `\x1b`.

## [SPEC-BR-10] Routes et stockage

| Route | Corps | Réponse |
|---|---|---|
| `GET /api/bug-reports` | | `{ project: { id, name } \| null, error: string \| null, sessionId: string \| null, waiting: number, deliveryError: string \| null }` |
| `POST /api/bug-reports` | `{ url, text, screenshot: string \| null, images: { n, path }[] }` | 201 `{ sessionId, session: 'existing' \| 'resumed' \| 'created', delivered: boolean, resumeError: string \| null }` ; 400 corps invalide ; 409 sans projet Cerebro ; 500 session non ouverte ou rapport non enregistré |

- `delivered` : faux quand le rapport attend ; `session` et `resumeError` disent alors ce qui est arrivé à la session, où un rapport plus ancien a pu partir avant lui. `waiting` : nombre de rapports en attente. `deliveryError` : raison du dernier échec de livraison, nul quand ils attendent seulement la fin d’un tour.
- `GET` est lu au chargement de la page (le point du bouton signale ainsi un rapport resté en attente), à l’ouverture du panneau, après un envoi, puis toutes les 5 s tant que `waiting` n’est pas nul. `error` porte le message de [SPEC-BR-6].
- `url` : adresse `http` ou `https` de 4 000 caractères au plus ; le serveur retire lui aussi le paramètre `token`.
- `screenshot` et `images[].path` : images existantes du dossier des pièces jointes du projet, sinon 400. Le contrôle suit celui des images d’un council (`server/council-runner.ts`).
- Images et capture : route existante `POST /api/projects/:id/attachments`, avec l’identifiant de projet rendu par `GET` ; fichiers dans `<DATA_DIR>/attachments/project-<id>/`. Elles survivent à la suppression de la session et partent avec le projet. Une image envoyée puis abandonnée reste sur le disque, comme les autres pièces jointes.
- Table `settings` de la base, sans migration : clé `bug_report_session` pour l’identifiant de la session, clé `bug_report_pending` pour les rapports en attente `[{ id, createdAt, url, text, screenshot, images }]`, écrite avant toute attente.
- Un message de plus de 100 Kio, chemins compris, est refusé (400).
- Un 500 à l’ouverture de la session retire le rapport de la file : le panneau a gardé le brouillon, et un second envoi ne doit pas le livrer deux fois.

## [SPEC-BR-11] Redémarrage, machine plus ancienne, hors périmètre

- Redémarrage : l’identifiant de la session et les rapports en attente sont relus, et la livraison reprend selon [SPEC-BR-7] et [SPEC-BR-8].
- Machine plus ancienne : sans effet, aucune route n’est relayée ([SPEC-BR-5]).
- Aucune migration de la base.
- Hors périmètre : vue mobile, vidéo, annotation de la capture, journaux de la console joints au rapport, création d’une tâche du backlog, choix de la session dans le widget, signalement d’un défaut d’un autre projet.

Tests attendus : rapports en attente livrés après un redémarrage, dans l’ordre et une seule fois ; arrêt pendant la vérification d’un lancement → le rapport n’est pas renvoyé.
