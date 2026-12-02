/**
 * The object kinds the agent reads and writes, as the Kubernetes API names them. Kept apart from the
 * client (kube.ts) so code that only describes objects (flux.ts) loads without it.
 */

/** An object kind, as the API names it. */
export interface Kind {
  apiVersion: string;
  kind: string;
}

export const CONFIG_MAP: Kind = { apiVersion: "v1", kind: "ConfigMap" };
export const SECRET: Kind = { apiVersion: "v1", kind: "Secret" };
export const POD: Kind = { apiVersion: "v1", kind: "Pod" };
export const JOB: Kind = { apiVersion: "batch/v1", kind: "Job" };
export const CRON_JOB: Kind = { apiVersion: "batch/v1", kind: "CronJob" };
export const DEPLOYMENT: Kind = { apiVersion: "apps/v1", kind: "Deployment" };
export const STATEFUL_SET: Kind = {
  apiVersion: "apps/v1",
  kind: "StatefulSet",
};
export const HELM_RELEASE: Kind = {
  apiVersion: "helm.toolkit.fluxcd.io/v2",
  kind: "HelmRelease",
};
export const OCI_REPOSITORY: Kind = {
  apiVersion: "source.toolkit.fluxcd.io/v1",
  kind: "OCIRepository",
};
