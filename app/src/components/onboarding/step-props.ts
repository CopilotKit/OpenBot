/**
 * What every onboarding step's screen is given by the route.
 *
 * - `next`: on to the person's next step (or, on the last, out of onboarding).
 * - `back`: to the step before, where there is one.
 * - `finish`: completes onboarding, fades the page out, then runs `then` (the first task opens
 *   its conversation there). `fade: false` keeps the page up for a screen already drawn as the app
 *   (the first task, inside the app's frame), so the app takes its place with no blank between. It rejects when the completion fails, so the step can say so and
 *   let the person press again.
 */
export type StepProps = {
  next: () => void;
  back?: () => void;
  finish: (then: () => void, options?: { fade?: boolean }) => Promise<void>;
};
