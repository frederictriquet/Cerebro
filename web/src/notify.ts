import { attentionCounts, plural } from './format.ts';
import { parseHash, parseMachine, taskHash } from './route.ts';
import { alertsSilenced } from './meeting-state.ts';
import { readFlag, writeFlag } from './storage.ts';
import { stoppedByError } from '../../shared/sessions.ts';
import type { OwnerCall } from '../../shared/owner-calls.ts';
import type { Session } from '../../shared/types.ts';

const MUTE_KEY = 'cerebro.mute';
const DESKTOP_NOTIF_KEY = 'cerebro.desktopNotif';

export function readMuted(): boolean {
  return readFlag(MUTE_KEY, false);
}

export function writeMuted(muted: boolean): void {
  writeFlag(MUTE_KEY, muted);
}

// Notifications système (toaster du bureau). Activées par défaut ; sous certains bureaux Linux
// elles jouent un son non contrôlable par la page, d'où cet interrupteur dédié.
export function readDesktopNotif(): boolean {
  return readFlag(DESKTOP_NOTIF_KEY, true);
}

export function writeDesktopNotif(enabled: boolean): void {
  writeFlag(DESKTOP_NOTIF_KEY, enabled);
}

/** Arme la demande de permission au premier geste ; renvoie la fonction qui retire l'écouteur. */
export function armNotificationPermission(): () => void {
  const once = (): void => {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  };
  window.addEventListener('pointerdown', once, { once: true });
  return () => window.removeEventListener('pointerdown', once);
}

export function sessionIsOpenAndVisible(id: string, machineId?: string | null): boolean {
  if (document.visibilityState !== 'visible') return false;
  const route = parseHash(window.location.hash);
  if (route.kind !== 'session' || route.sessionId !== id) return false;
  if (machineId === undefined) return true;
  return parseMachine(window.location.hash) === machineId;
}

/**
 * Présence réelle de l'utilisateur devant la session : `visibilityState` reste « visible » pour
 * une fenêtre non focalisée (autre application, second écran, poste laissé allumé), ce qui ne
 * suffit pas à acquitter une alerte. Le filtrage des notifications garde sessionIsOpenAndVisible.
 */
export function sessionIsWatched(id: string, machineId?: string | null): boolean {
  return sessionIsOpenAndVisible(id, machineId) && document.hasFocus();
}

function sessionHash(sessionId: string, machineId: string | null, panel?: 'findings'): string {
  const path = machineId === null ? `#/s/${sessionId}` : `#/m/${machineId}/s/${sessionId}`;
  return panel ? `${path}/${panel}` : path;
}

export function showAlertNotification(session: Session, machineId?: string | null): void {
  // Sans machine explicite : celle affichée (le store ne passe pas l'id).
  const target = machineId === undefined ? parseMachine(window.location.hash) : machineId;
  if (!readDesktopNotif() || alertsSilenced()) return;
  if (sessionIsOpenAndVisible(session.id, target)) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const waiting = session.status === 'waiting';
  // Titre selon le type : « attend une réponse » n'apparaît que pour une vraie question/permission.
  const head = `${session.agent} ${waiting ? 'attend une réponse' : stoppedByError(session) ? 's’est arrêté' : 'a terminé'}`;
  // Certains agents renvoient « waiting for your input » en fin de tour : trompeur pour un simple idle.
  const rawReason = session.attentionReason ?? '';
  const reason = !waiting && /waiting for your input/i.test(rawReason) ? '' : rawReason;
  const body = [reason, session.title].filter((p) => p.length > 0).join(' — ');
  try {
    const n = new Notification(`Cerebro — ${head}`, {
      body,
      tag: target === null ? session.id : `${target}:${session.id}`,
      // Le son est fourni par le WebAudio (playAlert), distinct selon le type d'attente :
      // on coupe le son par défaut de l'OS pour ne pas doubler. Le toaster reste le signal visuel.
      silent: true,
    });
    n.onclick = () => {
      window.focus();
      window.location.hash = sessionHash(session.id, target);
      n.close();
    };
  } catch {
    /* Notifications indisponibles */
  }
}

export function showFindingsNotification(session: Session, machineId?: string | null): void {
  const target = machineId === undefined ? parseMachine(window.location.hash) : machineId;
  if (!session.pendingFindings || !readDesktopNotif() || alertsSilenced()) return;
  if (sessionIsOpenAndVisible(session.id, target)) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const count = session.pendingFindings;
  try {
    const notification = new Notification(`Cerebro — ${plural(count, 'finding')} de review à traiter`, {
      body: [session.epic ? `Epic « ${session.epic.title} »` : '', session.title].filter(Boolean).join(' — '),
      tag: `findings:${target ?? 'local'}:${session.id}`,
      silent: true,
    });
    notification.onclick = () => {
      window.focus();
      window.location.hash = sessionHash(session.id, target, 'findings');
      notification.close();
    };
  } catch {
    /* Notifications indisponibles. */
  }
}

const CALL_HEADS: Record<OwnerCall['kind'], string> = {
  question: 'une tâche attend ta réponse',
  action: 'une tâche attend une action de ta part',
  confirm: 'une tâche attend ta confirmation',
  stopped: 'une tâche s’est arrêtée',
};

/** [SPEC-PL-3] A task began to wait for its owner: a click opens it. Nothing while the owner is looking at that task. */
export function showOwnerCallNotification(call: OwnerCall, machineId?: string | null): void {
  const target = machineId === undefined ? parseMachine(window.location.hash) : machineId;
  if (!readDesktopNotif() || alertsSilenced()) return;
  const route = parseHash(window.location.hash);
  const shown =
    route.kind === 'project' && route.taskId === call.taskId && parseMachine(window.location.hash) === target;
  if (shown && document.visibilityState === 'visible' && document.hasFocus()) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const others = call.count > 1 ? ` (+${call.count - 1})` : '';
  try {
    const notification = new Notification(`Cerebro — ${CALL_HEADS[call.kind]}`, {
      body: `${call.text}${others}\n${[call.title, call.projectName].filter(Boolean).join(' · ')}`,
      tag: `task:${target ?? 'local'}:${call.taskId}`,
      silent: true,
    });
    notification.onclick = () => {
      window.focus();
      const path = taskHash(call.projectId, call.taskId);
      window.location.hash = target === null ? path : `#/m/${target}${path.slice(1)}`;
      notification.close();
    };
  } catch {
    /* Notifications indisponibles. */
  }
}

/** [SPEC: Calendrier Outlook > Widget] Returns false when the browser refuses notifications. */
export function showAgendaNotification(key: string, head: string, body: string): boolean {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  try {
    const notification = new Notification(`Cerebro — ${head}`, { body, tag: `agenda:${key}`, silent: true });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}

let audioCtx: AudioContext | null = null;

interface ToneStep {
  freq: number;
  /** Décalage de départ depuis le début du motif, en secondes. */
  start: number;
  dur: number;
  peak: number;
}

function playTone(steps: readonly ToneStep[]): void {
  try {
    const Ctx = window.AudioContext;
    audioCtx ??= new Ctx();
    const ac = audioCtx;
    void ac.resume();
    const t0 = ac.currentTime;
    for (const s of steps) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = s.freq;
      const t = t0 + s.start;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(s.peak, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + s.dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + s.dur + 0.02);
    }
  } catch {
    /* WebAudio bloqué */
  }
}

// « Tour terminé » : une seule note douce et brève, volontairement très discrète.
export function beepDone(): void {
  playTone([{ freq: 523, start: 0, dur: 0.11, peak: 0.03 }]);
}

// « Question / permission » : deux notes ascendantes — reconnaissable au motif, pas au volume.
// Gain gardé sous l'ancien bip (0.07) pour rester agréable.
export function beepAsk(): void {
  playTone([
    { freq: 784, start: 0, dur: 0.12, peak: 0.055 },
    { freq: 1175, start: 0.15, dur: 0.16, peak: 0.06 },
  ]);
}

// [SPEC: Calendrier Outlook > Widget] Rendez-vous imminent : trois notes identiques, distinctes des bips de session.
export function beepAgenda(): void {
  playTone([
    { freq: 880, start: 0, dur: 0.12, peak: 0.06 },
    { freq: 880, start: 0.2, dur: 0.12, peak: 0.06 },
    { freq: 880, start: 0.4, dur: 0.12, peak: 0.06 },
  ]);
}

// 'waiting' = l'agent attend une réponse/permission ; tout le reste = tour terminé.
export function playAlert(status: Session['status']): void {
  // [SPEC-AG-4] Silence pendant les réunions Outlook : l'alerte reste comptée, seul le son se tait.
  if (alertsSilenced()) return;
  if (status === 'waiting') beepAsk();
  else beepDone();
}

function updateFavicon(kind: 'waiting' | 'idle' | 'none'): void {
  try {
    const color = kind === 'waiting' ? '#f0a04b' : kind === 'idle' ? '#5ea2d8' : '#6b7280';
    const dot =
      kind === 'none'
        ? ''
        : kind === 'waiting'
          ? `<circle cx='23' cy='9' r='9' fill='${color}'/>` +
            `<text x='23' y='14.5' font-size='15' font-family='sans-serif' font-weight='800' text-anchor='middle' fill='#1b1e24'>?</text>`
          : `<circle cx='25' cy='7' r='6' fill='${color}'/>`;
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>` +
      `<rect width='32' height='32' rx='7' fill='#1b1e24'/>` +
      `<text x='15' y='23' font-size='19' font-family='sans-serif' font-weight='700' text-anchor='middle' fill='#e6e8ec'>C</text>` +
      `${dot}</svg>`;
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.type = 'image/svg+xml';
    link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  } catch {
    /* DOM indisponible */
  }
}

// Titre et favicon de l'onglet : signal distinct selon le type d'attention (utile hors de l'app).
export function updateAttentionIndicators(waiting: number, done: number, findings = 0): void {
  const total = waiting + done;
  const mark = waiting > 0 ? '❓ ' : findings > 0 ? '📋 ' : done > 0 ? '✅ ' : '';
  const suffix = findings > 0 ? ` · ${plural(findings, 'finding')} à traiter` : '';
  document.title = total > 0 ? `${mark}(${total}) Cerebro${suffix}` : 'Cerebro';
  updateFavicon(waiting > 0 ? 'waiting' : done > 0 ? 'idle' : 'none');
}

/** Titre et favicon de l'onglet pour ces sessions : le décompte unique qu'affichent aussi la cloche et le rail ([SPEC-UI-3]). */
export function updateAttentionFromSessions(
  sessions: readonly Pick<Session, 'attention' | 'pendingFindings' | 'status'>[],
): void {
  const { total, waiting, pendingFindings } = attentionCounts(sessions);
  updateAttentionIndicators(waiting, total - waiting, pendingFindings);
}
