import {
  type CommandResult,
  signCommand,
  toBase64,
  type UnsignedCommand,
} from "../../shared/management-contract";
import { ManagementAgent } from "../src/agent";

export const INSTALL = "6f1c1a52-2f0e-4c3b-9b1e-6a3f0f6b2d11";
export const OTHER_INSTALL = "0b6d1f3e-7a42-4c55-8e21-3d9a1c7b4e60";

/**
 * A ManagementAgent over a Kubernetes that keeps ConfigMaps as the API server does: apply replaces
 * the object's data, a merge patch merges into it (RFC 7386). Every other patch (the HelmRelease a
 * pause suspends) is recorded, so a test counts the commands that ran. `serviceKey`: the raw
 * public key of a real service the agent trusts instead of the harness's own (whose `sign` then
 * signs nothing the agent accepts).
 */
export async function commandHarness(installId = INSTALL, serviceKey?: string) {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey =
    serviceKey ??
    toBase64(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    );
  const maps = new Map<string, Record<string, string>>();
  const patches: unknown[] = [];
  const kube = {
    get: async (
      _namespace: string,
      resource: { kind: string },
      name: string,
    ) =>
      resource.kind === "ConfigMap" && maps.has(name)
        ? { data: { ...maps.get(name) } }
        : null,
    apply: async (manifest: {
      metadata: { name: string };
      data: Record<string, string>;
    }) => {
      maps.set(manifest.metadata.name, { ...manifest.data });
      return "";
    },
    patch: async (
      namespace: string,
      resource: { kind: string },
      name: string,
      body: { data?: Record<string, string> },
    ) => {
      if (resource.kind === "ConfigMap") {
        maps.set(name, { ...maps.get(name), ...body.data });
        return "";
      }
      patches.push([namespace, resource, name, body]);
      return "";
    },
  };
  const results: CommandResult[] = [];
  const client = {
    result: async (result: CommandResult) => {
      results.push(result);
    },
  };
  const clock = { now: new Date("2026-11-19T12:00:00Z") };
  const agent = new ManagementAgent(
    {
      config: {
        installId,
        commandPublicKey: publicKey,
        agentNamespace: "openbot-system",
        stateConfigMap: "openbot-agent-state",
        product: { helmRelease: "openbot" },
      },
    } as never,
    kube as never,
    client as never,
    () => {},
    () => clock.now,
  );
  /** A command signed by the service's key, for this install unless `installId` says otherwise;
   * `installId: undefined` signs one that names no install, as every service before it did. */
  const sign = (command: Partial<UnsignedCommand> & { id: string }) => {
    const unsigned: UnsignedCommand = {
      kind: "pause",
      args: {},
      installId,
      issuedAt: new Date(clock.now.getTime() - 1000).toISOString(),
      expiresAt: new Date(clock.now.getTime() + 60_000).toISOString(),
      ...command,
    };
    if (unsigned.installId === undefined) delete unsigned.installId;
    return signCommand(unsigned, pair.privateKey);
  };
  const state = () => maps.get("openbot-agent-state") ?? {};
  return { agent, sign, patches, results, clock, state, publicKey };
}
