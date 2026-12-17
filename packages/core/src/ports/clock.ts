// The core never reads the time itself, so its tests and generated files are reproducible.
export interface Clock {
  now(): Date;
}

/** An ISO 8601 time in UTC with seconds, the form every timestamp in the model takes. */
export function timestampOf(clock: Clock): string {
  return clock.now().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
