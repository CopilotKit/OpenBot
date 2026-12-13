import {
  ProactivityActivityCard,
  RaiseHeldBackApproval,
  RaiseHeldBackCard,
} from "./proactivity-activity-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for what the person's Bots looked at on their own (Proactivity 2, activity and cost):
 * `get_proactivity_activity` and `raise_held_back_item`, registered here by the tool's name.
 */
export const proactivityActivitySettingsToolCards: SettingsToolCards = {
  get_proactivity_activity: (props) => <ProactivityActivityCard {...props} />,
  raise_held_back_item: (props) => <RaiseHeldBackCard {...props} />,
};

export const proactivityActivitySettingsApprovalBodies: SettingsApprovalBodies =
  {
    raise_held_back_item: RaiseHeldBackApproval,
  };
