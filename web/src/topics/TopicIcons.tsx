// [SPEC-TP-7] The icons of the gestures of a topic: the header shows them alone, the words stay in the tooltip and in
// the accessible name of the button.
const props = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

/** « Injecter dans une session… »: an arrow that goes into a box. */
export function InjectIcon() {
  return (
    <svg {...props}>
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <path d="m10 17 5-5-5-5" />
      <path d="M15 12H3" />
    </svg>
  );
}

/** « Créer une tâche »: a checked list. */
export function TaskIcon() {
  return (
    <svg {...props}>
      <path d="M10 6h11M10 12h11M10 18h11" />
      <path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" />
    </svg>
  );
}

/** « Résumer sur Slack »: the hash of a channel. */
export function SlackIcon() {
  return (
    <svg {...props}>
      <path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16" />
    </svg>
  );
}

/** « Rattacher à… »: a link. */
export function AttachIcon() {
  return (
    <svg {...props}>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
    </svg>
  );
}

/** « Créer un topic »: a plus. */
export function CreateIcon() {
  return (
    <svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** « Ignorer »: a cross. */
export function IgnoreIcon() {
  return (
    <svg {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}
