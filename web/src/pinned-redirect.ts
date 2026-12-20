import { useLayoutEffect, useRef } from 'react';
import { INITIAL_REDIRECT_STATE, stepPinnedRedirect, type PinnedRedirectState } from './pinned-redirect-model.ts';
import { replaceRoute, type Route } from './route.ts';
import { useStore } from './store.tsx';

/**
 * Arriver sur l'accueil d'un projet dont une session est épinglée ouvre cette session, sauf en venant d'elle :
 * depuis la session épinglée, le lien du projet (onglet, fil d'Ariane, Échap) mène bien à sa page. Passer d'un espace
 * du projet à un autre (`#/p/<id>/git`) ne redirige jamais. La décision est prise une fois par arrivée, après le
 * premier snapshot : épingler depuis la page du projet n'en fait pas sortir. [SPEC-UI-15]
 */
export function usePinnedSessionRedirect(route: Route): void {
  const { sessions, loaded } = useStore();
  const projectId = route.kind === 'project' ? route.projectId : null;
  const atHome = route.kind === 'project' && route.space === undefined;
  const sessionId = route.kind === 'session' ? route.sessionId : null;
  const state = useRef<PinnedRedirectState>(INITIAL_REDIRECT_STATE);

  // Avant l'affichage : la page du projet ne clignote pas avant la redirection.
  useLayoutEffect(() => {
    const step = stepPinnedRedirect(state.current, { projectId, atHome, sessionId, loaded, sessions });
    state.current = step.state;
    if (step.target !== null) replaceRoute(`#/s/${step.target}`);
  }, [projectId, atHome, sessionId, loaded, sessions]);
}
