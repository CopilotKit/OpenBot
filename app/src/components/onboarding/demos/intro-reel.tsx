import welcomeVideo from "@/assets/onboarding/welcome.mp4";
import welcomePoster from "@/assets/onboarding/welcome-poster.webp";
import { type OnboardingScene, OnboardingSlides } from "../onboarding-slides";

const ASK = {
  id: "welcome",
  caption:
    "Ask in plain words. A Bot does the work and tells you when it's done.",
  label:
    "A message box where somebody asks a Bot to find somewhere near the office for a team dinner on Friday, for eight.",
};

/*
 * Where each scene starts in the designers' video, read off its frames: the first scene has gone by
 * 7.5s, the second by 12.6s, and the first comes back in at 18.8s and waits for the loop to join up.
 */
const WELCOME_SCENES: OnboardingScene[] = [
  { ...ASK, from: 0 },
  {
    id: "computer",
    /*
     * Said so it holds however OpenBot runs its computers: one shared by every Bot on Desktop, one
     * per person, or one per Bot. Each of those is apart from the person's own machine, and none is
     * promised to a single Bot.
     */
    caption: "Bots use a browser and files of their own, apart from yours.",
    label:
      "A Bot's own browser reading a page, and its own files, where it saves what it found.",
    from: 7.5,
  },
  {
    id: "team",
    caption: "Pick a Bot for the job, or make your own.",
    label: "A list of Bots, each working on its own job, and New Bot.",
    from: 12.6,
  },
  { ...ASK, from: 18.8 },
];

/**
 * The welcome step's picture: what OpenBot does, in the designers' video (OnboardingSlides).
 *
 * `computer` false leaves the Bot computer scene out, for an OpenBot that has none yet, so the
 * picture never promises one: the video jumps over it and it has no dot.
 */
export function IntroReel({ computer = true }: { computer?: boolean }) {
  return (
    <OnboardingSlides
      intro
      kind="intro"
      poster={welcomePoster}
      scenes={WELCOME_SCENES}
      skip={computer ? [] : ["computer"]}
      video={welcomeVideo}
    />
  );
}
