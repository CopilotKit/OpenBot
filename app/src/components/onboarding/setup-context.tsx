import { createContext, useContext } from "react";
import type { ActivityRow } from "@/lib/onboarding/activity";
import type { OnboardingFacts, StepId } from "@/lib/onboarding/steps";

export type SetupIdentity = { name?: string; organization?: string };
export type Setup = {
  step: StepId;
  identity: SetupIdentity;
  rows: readonly ActivityRow[];
  progress?: { position: number; total: number };
  previewOnly: boolean;
  simulatedEdition?: OnboardingFacts;
  confirmNotifications: () => void;
};

export const SetupContext = createContext<Setup | null>(null);
export const useSetup = () => useContext(SetupContext);
