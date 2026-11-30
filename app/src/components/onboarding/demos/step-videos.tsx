import businessVideo from "@/assets/onboarding/business.mp4";
import businessPoster from "@/assets/onboarding/business-poster.webp";
import { appConfig } from "@/lib/generated/application-config";
import { type OnboardingScene, OnboardingSlides } from "../onboarding-slides";

const PRODUCT = appConfig.brand.productName;

const DEPLOY = {
  id: "deploy",
  caption: `Deploy self-hosted or in the cloud. That's ${PRODUCT} for Business.`,
  label: `${PRODUCT} on Kubernetes in your own infrastructure, on AWS, GCP or Azure, or in ${PRODUCT} Cloud`,
};

/* The designers' video (Figma, Onboarding_it2): where it runs, then the teams it serves. */
const BUSINESS_SCENES: OnboardingScene[] = [
  { ...DEPLOY, from: 0 },
  {
    id: "teams",
    caption: "Built for teams. With full governance, admin and audit.",
    label:
      "Four teams around one OpenBot, with policies, an audit trail and access",
    from: 6,
  },
  { ...DEPLOY, from: 12.75 },
];

/** OpenBot for Business's picture: the designers' video of where it runs and who it serves. */
export function BusinessVideo() {
  return (
    <OnboardingSlides
      kind="self-host"
      poster={businessPoster}
      scenes={BUSINESS_SCENES}
      video={businessVideo}
    />
  );
}
