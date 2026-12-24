import {
  ManageEventWakeUpsApproval,
  ManageEventWakeUpsCard,
} from "./manage-event-wake-ups-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for the events that wake a person's check-in (`manage_event_wake_ups`), registered here
 * by the tool's name.
 */
export const eventWakeUpsSettingsToolCards: SettingsToolCards = {
  manage_event_wake_ups: (props) => <ManageEventWakeUpsCard {...props} />,
};

export const eventWakeUpsSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_event_wake_ups: ManageEventWakeUpsApproval,
};
