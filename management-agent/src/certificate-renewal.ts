/**
 * The install's client certificate, renewed before it expires: at two thirds of its life
 * (`CERTIFICATE_RENEW_AT`) the agent makes a new key in memory, sends the management service a
 * request for it over the mutual TLS it already has (`CERTIFICATE_RENEWAL_PATH`), and swaps to the
 * new certificate and key for every call after that. The key never leaves the cluster, as at
 * enrollment. The certificate it renewed from stays valid until it expires or is revoked, so a call
 * already on its way, or one that fails here, still goes through.
 *
 * The new certificate and key are written to the agent's own Secret (enroll.ts) before the agent
 * uses them, so a restart always reads a certificate the service still renews from: the one in use,
 * or the one before it while the new one has never been used (the service allows that, for an
 * answer lost on its way). When the write fails the agent stays on its current certificate and
 * renews again later, for a new key; nothing waits on a write that keeps failing. Before it asks
 * for a certificate it writes the Secret back as it is, so a Secret it cannot write costs no
 * certificate. An agent whose certificate is mounted from the customer's Secret (no `enrollment`)
 * cannot write it: it says once, when its certificate is due, that a person must replace it.
 */
// @peculiar/x509 resolves its ASN.1 types through tsyringe, which needs the Reflect metadata API.
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { CERTIFICATE_RENEW_AT } from "../../shared/management-contract";
import type { ManagementClient } from "./client";
import type { Credentials, ReadyAgent } from "./config";
import {
  checkCredentials,
  keyAndRequest,
  SECRET_KEYS,
  type SecretStore,
} from "./enroll";

type Log = (message: string, fields?: Record<string, unknown>) => void;

/** Longest wait before trying a failed renewal again. */
const RETRY_MAX_MS = 10 * 60_000;

/** When a certificate is due for renewal: two thirds of the way from its notBefore to its notAfter. */
export function renewalDue(certificatePem: string) {
  const certificate = new x509.X509Certificate(certificatePem);
  const from = certificate.notBefore.getTime();
  const to = certificate.notAfter.getTime();
  return {
    dueAt: new Date(from + (to - from) * CERTIFICATE_RENEW_AT),
    notAfter: certificate.notAfter,
    serial: certificate.serialNumber,
    lifetimeMs: to - from,
  };
}

export class CertificateRenewal {
  /** Not before this time (ms) after a failed attempt. */
  private retryAt = 0;
  private warnedMounted = false;

  constructor(
    private readonly agent: Pick<ReadyAgent, "config" | "credentials">,
    private readonly client: Pick<
      ManagementClient,
      "renewCertificate" | "useCredentials"
    >,
    /** The agent's own Secret, or null when the certificate is mounted from the customer's. */
    private readonly secret: SecretStore | null,
    private readonly log: Log,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Renews the certificate when it is due; never throws. */
  async renewIfDue() {
    try {
      await this.step();
    } catch (error) {
      this.failed("certificate renewal failed", error);
    }
  }

  private failed(message: string, error: unknown) {
    const { lifetimeMs } = renewalDue(this.agent.credentials.cert);
    this.retryAt =
      this.clock().getTime() +
      Math.min(RETRY_MAX_MS, Math.max(5_000, lifetimeMs / 50));
    this.log(message, {
      error: error instanceof Error ? error.message : String(error),
      retryAt: new Date(this.retryAt).toISOString(),
    });
  }

  private async step() {
    const now = this.clock().getTime();
    if (now < this.retryAt) return;
    const { dueAt, notAfter, serial } = renewalDue(this.agent.credentials.cert);
    if (now < dueAt.getTime()) return;
    if (!this.secret) {
      if (!this.warnedMounted)
        this.log(
          "the client certificate is due for renewal, but it is mounted from your Secret: replace tls.crt and tls.key before it expires",
          { serial, notAfter: notAfter.toISOString() },
        );
      this.warnedMounted = true;
      return;
    }
    // A Secret the agent cannot write would waste the certificate: find out before asking for one.
    const existing = await this.secret.read();
    try {
      if (existing) await this.secret.write(existing);
    } catch (error) {
      throw new Error(
        `the agent cannot write its Secret, so it asked for no certificate: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const installId = this.agent.config.installId.toLowerCase();
    const { csrPem, keyPem } = await keyAndRequest(installId);
    const issued = await this.client.renewCertificate(csrPem);
    const named = checkCredentials(issued.certificatePem, keyPem);
    if (named !== installId || issued.installId.toLowerCase() !== installId)
      throw new Error("the renewed certificate names another install");
    const credentials: Credentials = {
      ...this.agent.credentials,
      cert: issued.certificatePem,
      key: keyPem,
    };
    // Saved before it is used: a restart reads it. Unsaved, it is never used, and the service still
    // renews from the current certificate; the failure is logged and retried by renewIfDue.
    try {
      await this.save(credentials);
    } catch (error) {
      throw new Error(
        `the renewed certificate ${renewalDue(issued.certificatePem).serial} could not be written to the agent's Secret, so it is not used: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // In use at once: the new certificate is valid now, and the old one until it expires.
    this.client.useCredentials(credentials);
    this.agent.credentials = credentials;
    const renewed = renewalDue(issued.certificatePem);
    this.log("certificate renewed", {
      previousSerial: serial,
      serial: renewed.serial,
      notAfter: renewed.notAfter.toISOString(),
      renewsAt: renewed.dueAt.toISOString(),
    });
  }

  /** The Secret's other keys stay as they are. */
  private async save(credentials: Credentials) {
    const secret = this.secret;
    if (!secret) return;
    const existing = (await secret.read()) ?? {};
    await secret.write({
      ...existing,
      [SECRET_KEYS.cert]: credentials.cert,
      [SECRET_KEYS.key]: credentials.key,
    });
  }
}
