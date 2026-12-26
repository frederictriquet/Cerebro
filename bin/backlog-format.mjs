// Texte compact du backlog, commun à cerebro-backlog et à l'outil MCP cerebro_backlog (JS pur, sans dépendance).
// Chaque fonction rend un texte sans saut de ligne final.

export function firstLine(text) {
  const line = text.split('\n', 1)[0];
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

// Texte complet décalé sous son identifiant.
function indent(text) {
  return text
    .trim()
    .split('\n')
    .map((line) => `      | ${line}`)
    .join('\n');
}

function epicLabel(epics, id) {
  const epic = epics.find((e) => e.id === id);
  return epic === undefined ? id : `${firstLine(epic.title)} (${id})`;
}

export function formatProjects(projects) {
  return projects
    .map(({ id, name, current }) => `${id}  ${name}${current ? ' [projet de la session]' : ''}`)
    .join('\n');
}

export function formatTasks(tasks, epics, full = false) {
  if (tasks.length === 0) return 'Backlog vide.';
  const lines = [];
  for (const task of tasks) {
    const mine = task.mine ? ' [créée par cette session]' : '';
    const assigned = task.assigned ? ' [confiée à cette session]' : '';
    lines.push(`${task.id}  ${task.status}${mine}${assigned}  ${firstLine(task.text)}`);
    if (task.epicId) lines.push(`    epic : ${epicLabel(epics, task.epicId)}`);
    if (task.dependsOn.length > 0) lines.push(`    après : ${task.dependsOn.join(', ')}`);
    if (full) lines.push(indent(task.text));
  }
  return lines.join('\n');
}

export function formatEpics(epics, tasks, full = false) {
  if (epics.length === 0) return 'Aucun epic.';
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const lines = [];
  for (const epic of epics) {
    lines.push(`${epic.id}${epic.mine ? ' [cette session]' : ''}  ${firstLine(epic.title)}`);
    if (epic.description !== '') lines.push(full ? indent(epic.description) : `    ${firstLine(epic.description)}`);
    for (const id of epic.tasks) {
      const task = byId.get(id);
      lines.push(`    - ${id}  ${task?.status ?? '?'}  ${task === undefined ? '' : firstLine(task.text)}`);
    }
  }
  return lines.join('\n');
}

// Résultat d'un ajout ; `project` : le projet nommé par l'appel, null pour celui de la session.
export function formatAdded({ tasks, epic }, project) {
  const lines = [];
  if (epic) lines.push(`Epic créé : ${epic.id}  ${firstLine(epic.title)}`);
  lines.push(`${tasks.length} tâche(s) ajoutée(s) au backlog ${project === null ? 'du projet' : `de ${project}`} :`);
  tasks.forEach((task, index) => {
    const deps = task.dependsOn.length > 0 ? ` (après ${task.dependsOn.join(', ')})` : '';
    const inEpic = task.epicId ? ` [epic ${task.epicId}]` : '';
    lines.push(`${index + 1}. ${task.id}  ${firstLine(task.text)}${deps}${inEpic}`);
  });
  return lines.join('\n');
}
