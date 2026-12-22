import { useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { taskHash } from '../route.ts';
import { createTaskFromTopic, sendToSlack, subscribeSession, unsubscribeSession } from './topic-api.ts';

// [SPEC-TP-7] The gestures of the detail of a topic: « Résumer sur Slack », « Poser sur Slack », « Créer une tâche »,
// « Injecter dans une session… ». Each one tells what it did (`notice`) or why it could not (`error`), above the
// detail: a failure is never left to the console.

/** What a gesture did, with the address of what it made when there is one. */
export interface GestureNotice {
  text: string;
  href: string | null;
}

export function useTopicGestures(topicId: string) {
  const [notice, setNotice] = useState<GestureNotice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = (fallback: string) => ({ fallback, onError: setError });
  const summarize = useAsyncAction(async () => {
    setNotice(null);
    await sendToSlack(topicId, { kind: 'summary' });
    setNotice({ text: 'Résumé envoyé en message direct sur Slack.', href: null });
  }, options('Envoi sur Slack impossible'));
  const ask = useAsyncAction(async (question: string) => {
    setNotice(null);
    await sendToSlack(topicId, { kind: 'question', question });
    setNotice({ text: 'Question envoyée en message direct sur Slack.', href: null });
  }, options('Envoi sur Slack impossible'));
  const createTask = useAsyncAction(async (text: string) => {
    setNotice(null);
    const made = await createTaskFromTopic(topicId, text);
    setNotice(
      made.projectId === null
        ? { text: 'Tâche créée dans le backlog global.', href: null }
        : { text: 'Tâche créée dans le projet et liée au topic.', href: taskHash(made.projectId, made.taskId) },
    );
  }, options('Création de la tâche impossible'));
  const unsubscribe = useAsyncAction(async (sessionId: string) => {
    setNotice(null);
    await unsubscribeSession(topicId, sessionId);
    setNotice({ text: 'Session désabonnée : elle ne lit plus ce topic.', href: null });
  }, options('Désabonnement impossible'));
  return {
    notice,
    error,
    setError,
    busy: summarize.busy || ask.busy || createTask.busy || unsubscribe.busy,
    summarize: summarize.run,
    ask: ask.run,
    createTask: createTask.run,
    unsubscribe: unsubscribe.run,
    /** For the picker, which shows the failure itself: it rejects. */
    subscribe: async (sessionId: string): Promise<void> => {
      setNotice(null);
      await subscribeSession(topicId, sessionId);
      setNotice({ text: 'Session abonnée : elle lira la synthèse du topic à son prochain tour.', href: null });
    },
  };
}

export type TopicGestures = ReturnType<typeof useTopicGestures>;
