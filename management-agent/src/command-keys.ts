/**
 * The command keys the agent trusts: the chart's (`commandPublicKey`, `commandPublicKeys`), plus the
 * keys the service staged in a signed desired state, less every id it revoked. The staged keys and
 * the revoked ids are kept in the state ConfigMap (`command-keys.json`), so a restarted agent still
 * trusts the key the service now signs with, and never again trusts one it revoked, even one the
 * chart still names.
 *
 * A key is staged only from a desired state signed by a key the agent already trusts, so the service
 * hands over from one key to the next without a chart upgrade: it publishes the next key while it
 * still signs with the current one, then signs with the next, then revokes the old one. A desired
 * state never revokes the key that signed it.
 */
import { z } from "zod";
import {
  CommandKey,
  CommandKeyId,
  type CommandKeys,
  commandKeyId,
  type TrustedCommandKeys,
  trustedCommandKeys,
} from "../../shared/management-contract";
import type { AgentConfig } from "./config";

/** The most keys staged at once; the oldest is dropped past it. */
export const STAGED_KEYS_MAX = 8;
/** The most revoked ids kept; the oldest is dropped past it, as the service revokes few. */
export const REVOKED_KEYS_MAX = 64;

export const CommandKeyState = z.strictObject({
  staged: z.array(CommandKey).max(STAGED_KEYS_MAX),
  revoked: z.array(CommandKeyId).max(REVOKED_KEYS_MAX),
});
export type CommandKeyState = z.infer<typeof CommandKeyState>;
export const EMPTY_KEY_STATE: CommandKeyState = { staged: [], revoked: [] };

/** The keys the chart names, each under its own id. */
export async function configuredKeys(
  config: Pick<AgentConfig, "commandPublicKey" | "commandPublicKeys">,
): Promise<CommandKey[]> {
  const keys = [...(config.commandPublicKeys ?? [])];
  if (config.commandPublicKey !== undefined)
    keys.push({
      keyId: await commandKeyId(config.commandPublicKey),
      publicKey: config.commandPublicKey,
    });
  return keys;
}

/**
 * What the agent verifies with: the chart's keys and the staged ones, without any revoked id. Throws
 * when a configured key's id is not its own.
 */
export async function trustedKeys(
  config: Pick<
    AgentConfig,
    "commandPublicKey" | "commandPublicKeys" | "acceptUnkeyedSignatures"
  >,
  state: CommandKeyState,
): Promise<TrustedCommandKeys> {
  const revoked = new Set(state.revoked);
  return trustedCommandKeys(
    [...(await configuredKeys(config)), ...state.staged].filter(
      (key) => !revoked.has(key.keyId),
    ),
    config.acceptUnkeyedSignatures ?? true,
  );
}

/**
 * The key state after a signed desired state's `commandKeys`, signed by `signedBy`, and what changed,
 * one line each. Revoked first, so a key that is both trusted and revoked stays revoked. A trusted
 * key whose id is not its own, or that the agent already holds, is skipped.
 */
export async function applyCommandKeys(
  state: CommandKeyState,
  keys: CommandKeys,
  signedBy: string,
  configured: readonly CommandKey[],
): Promise<{ state: CommandKeyState; changes: string[] }> {
  const changes: string[] = [];
  const revoked = [...state.revoked];
  let staged = [...state.staged];
  for (const id of keys.revoke) {
    if (id === signedBy) {
      changes.push(`not revoked: ${id} signed this desired state`);
      continue;
    }
    if (revoked.includes(id)) continue;
    revoked.push(id);
    staged = staged.filter((key) => key.keyId !== id);
    changes.push(`revoked ${id}`);
  }
  const held = new Set([
    ...configured.map((key) => key.keyId),
    ...staged.map((key) => key.keyId),
  ]);
  for (const key of keys.trust) {
    if (held.has(key.keyId) || revoked.includes(key.keyId)) continue;
    let id: string;
    try {
      id = await commandKeyId(key.publicKey);
    } catch {
      id = "";
    }
    if (id !== key.keyId) {
      changes.push(`not staged: ${key.keyId} is not that key's id`);
      continue;
    }
    staged.push(key);
    held.add(key.keyId);
    changes.push(`staged ${key.keyId}`);
  }
  return {
    state: {
      staged: staged.slice(-STAGED_KEYS_MAX),
      revoked: revoked.slice(-REVOKED_KEYS_MAX),
    },
    changes,
  };
}
