import { sessionStore } from "@openbot/shared/browser-storage";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { newId } from "@/lib/new-id";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

const PREFIX = "openbot.onboarding-attempt:";
const IDLE_MS = 30 * 60 * 1000;
export const ONBOARDING_VERSION = "split_v1";

export type OnboardingAttempt = {
  id: string;
  organization: string;
  key: string;
};
type StoredAttempt = OnboardingAttempt & { lastSeen: number };

function scope() {
  const user = queryClient.getQueryData<AuthenticatedUser | null>(
    authKeys.currentUser(),
  );
  const organization = currentOrganizationId();
  if (!user || !organization) return;
  return {
    organization,
    key: PREFIX + JSON.stringify([user.id, organization, ONBOARDING_VERSION]),
  };
}

function read(key: string): StoredAttempt | undefined {
  try {
    const stored = sessionStore().getItem(key);
    if (!stored) return;
    const visit = JSON.parse(stored) as StoredAttempt;
    if (typeof visit?.id === "string" && Number.isFinite(visit.lastSeen))
      return visit;
  } catch {
    // Corrupt or unavailable storage starts a fresh attempt.
  }
}

function remember(visit: StoredAttempt) {
  try {
    sessionStore().setItem(visit.key, JSON.stringify(visit));
  } catch {
    // A reload can start a fresh attempt when storage is unavailable.
  }
}

/** Reuse the attempt across steps, refreshes and sign-in redirects in this tab. */
export function startOnboardingVisit() {
  const account = scope();
  if (!account) return;
  const now = Date.now();
  const prior = read(account.key);
  const id = prior && now - prior.lastSeen < IDLE_MS ? prior.id : newId();
  remember({ ...account, id, lastSeen: now });
}

export function currentOnboardingAttempt(): OnboardingAttempt | undefined {
  const account = scope();
  return account && read(account.key);
}

export function touchOnboardingAttempt(attempt: OnboardingAttempt) {
  if (read(attempt.key)?.id === attempt.id)
    remember({ ...attempt, lastSeen: Date.now() });
}

export function closeOnboardingAttempt(attempt: OnboardingAttempt) {
  if (read(attempt.key)?.id !== attempt.id) return;
  try {
    sessionStore().removeItem(attempt.key);
  } catch {
    // Storage is optional.
  }
}

export function clearOnboardingAttempts() {
  try {
    const storage = sessionStore();
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Storage is optional.
  }
}
