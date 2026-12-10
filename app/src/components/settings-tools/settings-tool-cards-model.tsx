import { OfferConversationMoveCard } from "./offer-conversation-move-card";
import { OfferModelChoiceCard } from "./offer-model-choice-card";
import type { SettingsToolCards } from "./registry";

/**
 * The cards for what only the person's press changes in this conversation: `offer_model_choice`,
 * their own model picker, and `offer_conversation_move`, moving it to another Bot.
 */
export const modelSettingsToolCards: SettingsToolCards = {
  offer_model_choice: OfferModelChoiceCard,
  offer_conversation_move: OfferConversationMoveCard,
};
