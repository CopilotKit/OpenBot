import { createContext, useContext } from "react";
import type { ActivityRow } from "@/lib/onboarding/activity";
import type { StepId } from "@/lib/onboarding/steps";

export type SetupIdentity = {
  name?: string;
  organization?: string;
  avatarUrl?: string | null;
};
export type Setup = {
  step: StepId;
  identity: SetupIdentity;
  rows: readonly ActivityRow[];
  progress?: { position: number; total: number };
  confirmNotifications: () => void;
  /**
   * The card's close (the new design's X): leaves setup for good, as done, and goes where the
   * person was headed, or home (to Your AI first, where OpenBot Cloud needs one). Absent only on
   * Your AI while it holds the person (OpenBot Cloud with no AI connected): it is that step.
   */
  close?: () => void;
  /** A completion is on its way (the close's or the last step's): the close waits. */
  closing?: boolean;
  /** Why the last close didn't finish setup, said in the card. */
  closeError?: string | null;
};

export const SetupContext = createContext<Setup | null>(null);
export const useSetup = () => useContext(SetupContext);
