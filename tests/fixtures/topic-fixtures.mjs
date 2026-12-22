import { randomUUID } from 'node:crypto';

/** A session of `project` in the database, without any process. */
export function makeSession(db, project, over = {}) {
  return db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: 'consigne',
      title: 'Session',
      status: 'idle',
      agentSessionId: 'fake',
      subtaskId: null,
      ...over,
    },
    'token',
  );
}
