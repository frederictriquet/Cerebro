// [SPEC-UI-5] What the server answers on the terminal socket when it could not write what a person typed: the cause is
// shown next to the field « Envoyer un message », and a message that was refused is given back to the field.

/** `count` rises with each refusal, so that the same cause twice is told twice. */
export interface InputRefusal {
  reason: string;
  count: number;
}

/** The refusals so far, plus this one. */
export const nextRefusal = (previous: InputRefusal | null, reason: string): InputRefusal => ({
  reason,
  count: (previous?.count ?? 0) + 1,
});

/** The line under the field, or nothing once the person has gone on typing (`dismissed` is the last count seen). */
export function refusalNote(refusal: InputRefusal | null, dismissed: number): string | null {
  if (refusal === null || refusal.count <= dismissed) return null;
  return `Non envoyé : ${refusal.reason}.`;
}

/** The field after a refusal: the message that was lost comes back unless something else was written meanwhile. */
export const fieldAfterRefusal = (current: string, lost: string | null): string =>
  current === '' && lost !== null ? lost : current;
