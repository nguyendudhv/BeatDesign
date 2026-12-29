/**
 * The error of a submit that Genway never confirmed, so the job may be running
 * and charged. Card errors keep provider text as it is behind a translated
 * prefix, which makes this text the mark to recognize such an attempt by.
 */
export const UNCONFIRMED_SUBMIT_MESSAGE =
  'Genway did not confirm this generation. It may still have been created and charged: check your jobs at https://console.genway.io before generating again.';

export const isUnconfirmedSubmitError = (error: string | null | undefined) =>
  Boolean(error?.includes(UNCONFIRMED_SUBMIT_MESSAGE));
