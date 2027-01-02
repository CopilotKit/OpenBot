import {
  BOT_TEMPLATE_CATEGORIES,
  type BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import { z } from "zod";

/*
 * The Templates pages' addresses, on their own. A route's `validateSearch` stays in the app's first
 * script (TanStack Router splits only its component), so what it imports is loaded on every page:
 * read from bots-address.tsx, it brought New Bot and Explore Bots, and through them opening a main
 * chat and every chat card, into the app's start.
 */

/** The Templates tab's address: what is searched and the category chosen, and `?new`. */
export const templatesPageSearch = z.object({
  q: z.string().optional(),
  category: z
    .enum(
      BOT_TEMPLATE_CATEGORIES as [
        BotTemplateCategory,
        ...BotTemplateCategory[],
      ],
    )
    .optional()
    // A category from an old link that no longer exists shows every template.
    .catch(undefined),
  new: z.boolean().optional(),
});

/** A template's address: `?new` is Use template. */
export const templatePageSearch = z.object({ new: z.boolean().optional() });
