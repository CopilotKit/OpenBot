import type { PageCapability } from "@openbot/shared/artifacts/page-protocol";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { setPagePermission } from "@/lib/artifacts/page-permissions/mutations";
import {
  askPageModel,
  callPageAppAction,
  deletePageDocument,
  getPageDocument,
  getPageUser,
  listPageAppActions,
  listPageDocuments,
  pageCallFailure,
  setPageDocument,
} from "@/lib/artifacts/page-permissions/page-calls";
import {
  type PagePermissions,
  pagePermissionKeys,
  pagePermissionsQueryOptions,
} from "@/lib/artifacts/page-permissions/queries";
import { queryClient as appQueryClient } from "@/query-client";
import {
  type Capability,
  type CapabilityContext,
  CapabilityError,
  type CapabilityRegistry,
  capabilities,
} from "../capabilities";

/**
 * What a page artifact may ask of the person viewing it, registered on the bridge's capability
 * registry (../capabilities.ts): `storage`, `model`, `apps` and `user`, each asked for first with
 * its `use` method, then called as the person through the API (api/openapi/artifact-pages.yaml).
 *
 * WHO IS ASKED. A viewer that may offer these (a person signed in to the organization, never a
 * public link or an outside invitation) says so for its artifact with `offerPageCapabilities`, with
 * the consent dialog's `askConsent`. A page asking anywhere else (no viewer offered them) is told
 * the capability isn't available, without anybody being asked.
 *
 * WHAT `use` DOES. Reads what the person answered before (the server keeps it, on every device). A
 * capability not available here, or one they refused, is `granted: false` at once; one they never
 * answered asks them, keeps their answer on the server, and grants it or not. Two asks for the same
 * capability while the dialog is open share the one question.
 *
 * EVERY CALL checks the page asked first, and the server checks the person's answer again.
 * Arguments are checked here against the shapes the API takes before anything is sent, and nothing
 * a page sends is drawn, evaluated or used in an address beyond the key and scope parameters.
 */

/** What the consent dialog is told about the capability it asks for. */
export type ConsentInfo = {
  capability: PageCapability;
  /** For apps: the Bot to offer first, the one that made the artifact when the person may use it. */
  defaultBotId: string | null;
};

/** The person's answer. For apps, `botId` is the Bot the page acts through. */
export type ConsentAnswer = { allow: boolean; botId?: string };

type Offer = {
  askConsent: (info: ConsentInfo) => Promise<ConsentAnswer>;
  granted: Set<PageCapability>;
  asking: Map<PageCapability, Promise<boolean>>;
};

/** The viewers offering capabilities now, by artifact. */
const offers = new Map<string, Offer>();

/**
 * Offer a page artifact's capabilities while its viewer is open, asking the person with
 * `askConsent`. Returns what withdraws the offer (the viewer closing): a page's calls after that are
 * told the capability isn't available.
 */
export function offerPageCapabilities(
  artifactId: string,
  askConsent: (info: ConsentInfo) => Promise<ConsentAnswer>,
): () => void {
  const offer: Offer = { askConsent, granted: new Set(), asking: new Map() };
  offers.set(artifactId, offer);
  return () => {
    if (offers.get(artifactId) === offer) offers.delete(artifactId);
  };
}

/** Whether the page has been granted `capability` in its viewer now: for the shared-data events. */
export function pageHasCapability(
  artifactId: string,
  capability: PageCapability,
): boolean {
  return offers.get(artifactId)?.granted.has(capability) ?? false;
}

let client: QueryClient = appQueryClient;

/** The query client the permissions are read through: the app's own, or a test's. */
export function setPageCapabilitiesClient(next: QueryClient): void {
  client = next;
}

async function decide(
  artifactId: string,
  capability: PageCapability,
): Promise<boolean> {
  const offer = offers.get(artifactId);
  if (!offer) return false;
  if (offer.granted.has(capability)) return true;
  const known: PagePermissions = await client.fetchQuery({
    ...pagePermissionsQueryOptions(artifactId),
    staleTime: 0,
  });
  const state = known[capability];
  if (!state.available || state.decision === "deny") return false;
  if (state.decision === "allow") {
    offer.granted.add(capability);
    return true;
  }
  const answer = await offer.askConsent({
    capability,
    defaultBotId: known.defaultBotId ?? null,
  });
  if (offers.get(artifactId) !== offer) return false;
  await setPagePermission({
    artifactId,
    capability,
    decision: answer.allow ? "allow" : "deny",
    ...(answer.allow && answer.botId ? { botId: answer.botId } : {}),
  });
  void client.invalidateQueries({
    queryKey: pagePermissionKeys.artifact(artifactId),
  });
  if (answer.allow) offer.granted.add(capability);
  return answer.allow;
}

/** `use`: whether the page may have it, asking once. Never throws for a no. */
function askingMethod(capability: PageCapability) {
  return {
    args: z.unknown(),
    async run(_args: unknown, context: CapabilityContext) {
      const offer = offers.get(context.artifactId);
      if (!offer) return { granted: false };
      let pending = offer.asking.get(capability);
      if (!pending) {
        pending = decide(context.artifactId, capability).finally(() =>
          offer.asking.delete(capability),
        );
        offer.asking.set(capability, pending);
      }
      try {
        return { granted: await pending };
      } catch (error) {
        throw named(error);
      }
    },
  };
}

/** A failure as the page is told it: the protocol's code, the server's sentence. */
function named(error: unknown): CapabilityError {
  const failure = pageCallFailure(error);
  return new CapabilityError(failure.message, failure.code);
}

/** A method of `capability` that needs the page to have asked for it first. */
function method<A>(
  capability: PageCapability,
  args: z.ZodType<A>,
  run: (args: A, context: CapabilityContext) => Promise<unknown>,
) {
  return {
    args,
    async run(given: A, context: CapabilityContext) {
      if (!pageHasCapability(context.artifactId, capability))
        throw new CapabilityError(
          `Ask for ${capability} with openbot.use("${capability}") first.`,
          offers.has(context.artifactId) ? "denied" : "unavailable",
        );
      try {
        return await run(given, context);
      } catch (error) {
        throw named(error);
      }
    },
  };
}

const scope = z.enum(["mine", "shared"]);
const key = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const version = z.number().int().min(0).optional();

const storage: Capability = {
  name: "storage",
  methods: {
    use: askingMethod("storage"),
    get: method("storage", z.object({ scope, key }), (args, context) =>
      getPageDocument(context.artifactId, args.scope, args.key, context.signal),
    ),
    set: method(
      "storage",
      z.object({ scope, key, value: z.unknown(), ifVersion: version }),
      (args, context) =>
        setPageDocument(context.artifactId, args, context.signal),
    ),
    delete: method(
      "storage",
      z.object({ scope, key, ifVersion: version }),
      (args, context) =>
        deletePageDocument(context.artifactId, args, context.signal),
    ),
    list: method(
      "storage",
      z.object({ scope, prefix: z.string().max(200).optional() }),
      (args, context) =>
        listPageDocuments(context.artifactId, args, context.signal),
    ),
  },
};

const model: Capability = {
  name: "model",
  methods: {
    use: askingMethod("model"),
    stream: method(
      "model",
      z.object({
        system: z.string().max(20000).optional(),
        messages: z
          .array(
            z.object({
              role: z.enum(["user", "assistant"]),
              content: z.string().min(1).max(100000),
            }),
          )
          .min(1)
          .max(100),
        maxTokens: z.number().int().min(1).max(8192).optional(),
      }),
      (args, context) =>
        askPageModel(
          context.artifactId,
          args,
          (text) => context.chunk?.({ text }),
          context.signal,
        ),
    ),
  },
};

const apps: Capability = {
  name: "apps",
  methods: {
    use: askingMethod("apps"),
    list: method("apps", z.unknown(), (_args, context) =>
      listPageAppActions(context.artifactId, context.signal),
    ),
    call: method(
      "apps",
      z.object({
        action: z.string().min(1).max(256),
        args: z.record(z.string(), z.unknown()).optional(),
      }),
      (args, context) =>
        callPageAppAction(context.artifactId, args, context.signal),
    ),
  },
};

const user: Capability = {
  name: "user",
  methods: {
    use: askingMethod("user"),
    get: method("user", z.unknown(), (_args, context) =>
      getPageUser(context.artifactId, context.signal),
    ),
  },
};

/** The four, on a registry: the app's own unless a test passes another. Returns what removes them. */
export function registerPageCapabilities(
  registry: CapabilityRegistry = capabilities,
): () => void {
  const removes = [storage, model, apps, user].map((capability) =>
    registry.register(capability),
  );
  return () => {
    for (const remove of removes) remove();
  };
}

registerPageCapabilities();
