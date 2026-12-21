import { createContext, useContext } from 'react';
import type { Epic, Task } from '../../../shared/types.ts';

// Ce que les lignes, les en-têtes d'epic et l'inspecteur partagent avec le backlog qui les affiche : les tâches et
// epics du projet, le suivi des lancements (la modale se ferme, le backlog garde l'état « Lancement… »),
// les commandes en cours et la zone d'erreur commune.
export interface BacklogScope {
  projectId: string;
  projectTasks: Task[];
  epics: Epic[];
  launching: ReadonlySet<string>;
  // Tâches dont la commande tourne : leur bouton « Traiter » disparaît, quelle que soit la ligne sélectionnée.
  commandActive: ReadonlySet<string>;
  setCommandActive: (taskId: string, active: boolean) => void;
  startTask: (task: Task) => void;
  startEpic: (epic: Epic, prompt: string) => void;
  // null efface l'erreur affichée.
  reportError: (message: string | null) => void;
}

export const BacklogContext = createContext<BacklogScope | null>(null);

export function useBacklog(): BacklogScope {
  const scope = useContext(BacklogContext);
  if (!scope) throw new Error('Backlog manquant');
  return scope;
}
