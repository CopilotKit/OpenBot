import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { countAppLoad } from "@/lib/usage-pixel";

/**
 * Counts this load of the signed-in app with the usage pixel (lib/usage-pixel), once the server has
 * said whether this OpenBot may: only OpenBot Cloud and the OpenBot that OpenBot Desktop runs. Until
 * the answer is in, and where it couldn't be read, nothing is asked. Draws nothing.
 */
export function UsagePixel() {
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const answered = deployment.isSuccess;
  const usagePixel = deployment.data?.usagePixel;
  useEffect(() => {
    if (answered) void countAppLoad(usagePixel);
  }, [answered, usagePixel]);
  return null;
}
