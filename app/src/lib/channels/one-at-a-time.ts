/**
 * A line where one task runs at a time, in the order they joined it. A task that fails ends only
 * itself: the next one runs as if it had finished. A task already in the line can't be taken out;
 * one that should no longer run checks for that when its turn comes.
 */
export function oneAtATime(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task);
    last = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
