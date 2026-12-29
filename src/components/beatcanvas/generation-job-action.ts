/** Sent by a generation node when one of its job buttons is pressed. */
export const GENERATION_JOB_ACTION_EVENT = 'beatcanvas:generation-job-action';

export type GenerationJobAction = {
  nodeId: string;
  /** `dequeue` takes out a node that is still waiting to be sent. */
  action: 'cancel' | 'dequeue' | 'run-again';
};
