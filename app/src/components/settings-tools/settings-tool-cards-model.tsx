import { OfferModelChoiceCard } from "./offer-model-choice-card";
import type { SettingsToolCards } from "./registry";

/**
 * The model card: `offer_model_choice`, the person's own model picker for this conversation, which
 * only their press changes.
 */
export const modelSettingsToolCards: SettingsToolCards = {
  offer_model_choice: OfferModelChoiceCard,
};
