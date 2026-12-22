// [SPEC-TP-2] What the client tells the server about the text it types into a session.

export interface InputOptions {
  /**
   * The text is a message the user wrote (the field « Envoyer un message », the instruction of the mobile view), not a
   * key of the terminal: the topics collect it for the agents whose hook does not report prompts.
   */
  prompt?: boolean;
}

/** The body of `POST /api/sessions/:id/input` and the payload of the `input` message of `/ws/term/:id`. */
export const inputPayload = (data: string, options?: InputOptions): { data: string; prompt?: true } =>
  options?.prompt === true ? { data, prompt: true } : { data };
