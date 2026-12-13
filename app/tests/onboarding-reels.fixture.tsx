import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BusinessReel } from "@/components/onboarding/demos/business-reel";
import { IntroReel } from "@/components/onboarding/demos/intro-reel";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * Onboarding's reels as a page of their own, for onboarding-reels.test.tsx to bundle and load in a
 * browser: `?reel=welcome` or `?reel=business`, in a pane the size of onboarding's right-hand pane
 * at 1440×900, on the pane's own background. `?computer=0` leaves the
 * Bot computer's scene out of the welcome reel. `?width=<px>` draws it as a phone does instead: a
 * card in a column that wide.
 */
const params = new URLSearchParams(location.search);
const reel = params.get("reel") ?? "welcome";
const computer = params.get("computer") !== "0";
const phone = params.get("width");

function Pane() {
  if (phone)
    return (
      <div
        className="px-4"
        data-onboarding-demo=""
        style={{ width: Number(phone) }}
      >
        {reel === "business" ? (
          <BusinessReel />
        ) : (
          <IntroReel computer={computer} />
        )}
      </div>
    );
  return (
    <div
      className="relative overflow-hidden bg-background"
      data-onboarding-demo=""
      // 856×876 where there is room, as onboarding's pane at 1440×900; narrower in a smaller window.
      style={{
        aspectRatio: "856 / 876",
        width: "min(856px, calc(100vw - 32px))",
      }}
    >
      {reel === "business" ? (
        <BusinessReel />
      ) : (
        <IntroReel computer={computer} />
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <QueryClientProvider client={new WatchedQueryClient()}>
    <Pane />
  </QueryClientProvider>,
);
