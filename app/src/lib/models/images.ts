import type { ImageModelOption } from "@/lib/api/generated/model";
import type { ModelCatalogue } from "./queries";

/**
 * What one AI connection's page says about pictures (AI providers, a provider's page).
 *
 * - `default`: Bots make pictures with this connection's model when nobody names one.
 * - `by-name`: this connection can make them, but Bots use another connection's model unless
 *   someone asks for this one by name.
 * - `none`: this connection can't make pictures.
 */
export type ConnectionImages =
  | { kind: "default"; model: ImageModelOption }
  | { kind: "by-name"; model: ImageModelOption }
  | { kind: "none" };

/**
 * Which of the catalogue's image models a connection makes, by the provider it is connected to.
 *
 * The catalogue lists image models across every connection, each with its maker's brand id, which is
 * the connection's provider id for a provider's own API (openai, google, xai). The one OpenBot uses
 * by default (`imageModel`) wins when it is this connection's. Otherwise the first of its own in the
 * catalogue's order: the server lists image models by preference (the default first, then each
 * maker's best first), so the first is the one a person would ask for, never a Lite beside it. A
 * catalogue from an OpenBot older than pictures has no `imageModels`, and then no connection makes
 * any.
 */
export function connectionImages(
  catalogue: Pick<ModelCatalogue, "imageModels" | "imageModel">,
  provider: string,
): ConnectionImages {
  const own = (catalogue.imageModels ?? []).filter(
    (model) => model.vendor === provider,
  );
  const chosen = own.find((model) => model.id === catalogue.imageModel);
  if (chosen) return { kind: "default", model: chosen };
  const preferred = own[0];
  return preferred ? { kind: "by-name", model: preferred } : { kind: "none" };
}

/** The row's value, in the words a person reads. */
export function connectionImagesWords(images: ConnectionImages): string {
  switch (images.kind) {
    case "default":
      return `Made with ${images.model.label}`;
    case "by-name":
      return `${images.model.label}, when someone asks for it`;
    case "none":
      return "Not available with this connection";
  }
}
