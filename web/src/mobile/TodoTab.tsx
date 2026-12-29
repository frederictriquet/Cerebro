import { decisionsToTake } from '../backlog/decision-signal.ts';
import { PendingQuestions } from '../backlog/PendingQuestions.tsx';
import { useStore } from '../store.tsx';
import { TopicProposals } from '../topics/TopicProposals.tsx';
import { useTopicProposals } from '../topics/useTopicProposals.ts';
import type { Session } from '../../../shared/types.ts';
import { SessionCard } from './SessionCard.tsx';
import { TodaySection } from './TodaySection.tsx';
import { todoSessions } from './todo.ts';

function Section({ id, title, sessions }: { id: string; title: string; sessions: Session[] }) {
  if (sessions.length === 0) return null;
  return (
    <section className="m-section" aria-labelledby={id}>
      <h3 className="m-section-title" id={id}>
        {title}
      </h3>
      <ul className="m-list">
        {sessions.map((session) => (
          <li key={session.id}>
            <SessionCard session={session} showProject />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Onglet « À traiter » de l'accueil : « Aujourd'hui » (réunions et exécutions du jour), puis ce qui attend l'utilisateur. */
export function TodoTab() {
  return (
    <>
      <TodaySection />
      <TodoList />
    </>
  );
}

/** Ce qui attend : décisions, topics proposés, sessions qui attendent une réponse, tours terminés, sessions en cours. */
function TodoList() {
  const { sessions, hasData, questions, questionsError } = useStore();
  const { proposals, topics, error: proposalsError } = useTopicProposals();
  if (!hasData) return <p className="m-hint">Chargement…</p>;
  const { awaiting, running } = todoSessions(sessions);
  const toDecide = decisionsToTake(questions, null);
  if (
    awaiting.length === 0 &&
    running.length === 0 &&
    toDecide.length === 0 &&
    questionsError === null &&
    proposals.length === 0 &&
    proposalsError === null
  ) {
    return <p className="m-hint">Rien à traiter.</p>;
  }
  return (
    <>
      {toDecide.length > 0 || questionsError !== null ? (
        <section className="m-section" aria-labelledby="m-todo-decide">
          <h3 className="m-section-title" id="m-todo-decide">
            Attend ta réponse
          </h3>
          {questionsError === null ? null : (
            <p className="form-error" role="alert">
              {questionsError}
            </p>
          )}
          <PendingQuestions pending={toDecide} />
        </section>
      ) : null}
      {proposals.length > 0 || proposalsError !== null ? (
        <section className="m-section" aria-labelledby="m-todo-topics">
          <h3 className="m-section-title" id="m-todo-topics">
            Topics proposés
          </h3>
          {proposalsError === null ? null : (
            <p className="form-error" role="alert">
              {proposalsError}
            </p>
          )}
          <TopicProposals proposals={proposals} topics={topics} />
        </section>
      ) : null}
      <Section
        id="m-todo-awaiting"
        title="En attente"
        sessions={awaiting.filter((session) => session.status === 'waiting')}
      />
      <Section
        id="m-todo-turns"
        title="Tours terminés"
        sessions={awaiting.filter((session) => session.status !== 'waiting')}
      />
      <Section id="m-todo-running" title="En cours" sessions={running} />
    </>
  );
}
