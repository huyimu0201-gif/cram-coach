/** Accumulate visible solving time only, independent of wall-clock changes. */
export function createRecallClock(now = () => performance.now()) {
  let elapsed = 0;
  let started: number | null = null;
  const current = () => elapsed + (started === null ? 0 : Math.max(0, now() - started));
  return {
    resume() { started ??= now(); },
    pause() { elapsed = current(); started = null; },
    reset(offset = 0) { elapsed = offset; if (started !== null) started = now(); },
    milliseconds() { return Math.round(current()); },
  };
}
