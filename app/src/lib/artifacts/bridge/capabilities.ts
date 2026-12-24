import type { z } from "zod";

/*
 * What a page may ask OpenBot to do for it, by name: `window.openbot.call(capability, method,
 * args)` in the page reaches `run` here. A capability lives in a file of its own and registers
 * itself on `capabilities`; nothing is reachable that was not registered.
 */

/** Which artifact a call came from, and the signal that ends it when the page goes away. */
export type CapabilityContext = {
  artifactId: string;
  version: number | null;
  signal: AbortSignal;
  /** Send the page one piece of the answer before `run` returns the whole (a stream). */
  chunk?: (value: unknown) => void;
};

/**
 * A failure a capability names for the page: `code` reaches the page as the call's error code
 * (protocol.ts, `CallErrorCode`), where any other error is `failed`.
 */
export class CapabilityError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "CapabilityError";
    this.code = code;
  }
}

/** One method: its arguments, checked before `run` sees them, and what it does. */
export type CapabilityMethod<A = unknown, R = unknown> = {
  args: z.ZodType<A>;
  run(args: A, context: CapabilityContext): Promise<R>;
};

export type Capability = {
  name: string;
  // biome-ignore lint/suspicious/noExplicitAny: each method has its own argument and result types.
  methods: Record<string, CapabilityMethod<any, any>>;
};

export type CapabilityRegistry = {
  /** Add `capability`. Returns what takes it away again. A second one of the same name replaces it. */
  register(capability: Capability): () => void;
  get(name: string): Capability | undefined;
  names(): string[];
};

export function createCapabilityRegistry(): CapabilityRegistry {
  const registered = new Map<string, Capability>();
  return {
    register(capability) {
      registered.set(capability.name, capability);
      return () => {
        if (registered.get(capability.name) === capability)
          registered.delete(capability.name);
      };
    },
    get: (name) => registered.get(name),
    names: () => [...registered.keys()],
  };
}

/**
 * A capability's method by name, only if it is one the capability itself declares: never a name
 * every object answers to, such as `constructor` or `__proto__`.
 */
export function methodOf(
  capability: Capability | undefined,
  method: string,
): CapabilityMethod | undefined {
  if (!capability || !Object.hasOwn(capability.methods, method))
    return undefined;
  return capability.methods[method];
}

/** The app's own registry, which every artifact's page is offered. */
export const capabilities: CapabilityRegistry = createCapabilityRegistry();
