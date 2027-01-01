import { View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useUniwind } from "uniwind";
import { ORGANIZATION_ID } from "../api";
import type { OrganizationPlan } from "../api/generated/model";
import { getOrganizationPlan } from "../api/generated/organizations/organizations";
import { Text } from "../components";
import { type PlanChip as Chip, planChip } from "../plan-chip";
import { notOffered } from "../queries";
import { REDESIGN_PALETTE } from "../redesign-palette";
import { useLoad } from "../use-load";

/**
 * The organization's plan, as getOrganizationPlan answers it for the person. An OpenBot from before plans answers not
 * found: it needs none, so that is no plan (null), and the chip draws nothing. Read again each time Home opens, as the
 * count moves with every run.
 */
export const planQuery = () => ({
  queryKey: ["plan", "current"],
  queryFn: async (): Promise<OrganizationPlan | null> => {
    try {
      return await getOrganizationPlan(ORGANIZATION_ID);
    } catch (error) {
      if (notOffered(error)) return null;
      throw error;
    }
  },
  staleTime: 0,
});

/** A date as the phone writes one: "Jan 5". */
const day = (at: string) =>
  new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

/**
 * Home's plan chip: read the plan, draw what {@link planChip} says, nothing while it is read, where it couldn't be, or
 * where there is nothing to say. Read-only: the phone has no billing screen, and a card is added on the web.
 */
export function HomePlanChip({ signedIn }: { signedIn: boolean }) {
  const plan = useLoad(planQuery(), signedIn);
  const chip = planChip(plan.data, day);
  return chip ? <PlanChipView chip={chip} /> : null;
}

/** The dev gallery's chips: the server's own answers, from a fresh trial to one used up. */
const SAMPLES: OrganizationPlan[] = [
  { freeRunsUsedPercent: 42, freeRunsUsed: 212, freeRunsLimit: 500 },
  { freeRunsUsedPercent: 42 },
  { freeRunsUsedPercent: 90, freeRunsUsed: 450, freeRunsLimit: 500 },
  { status: "trialing", trialEndsAt: "2027-01-05T12:00:00Z" },
  { status: "none", freeRunsUsedPercent: 100, freeRunsAllowance: 500 },
].map((sample) => ({
  required: true,
  status: "free",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  ...sample,
}));

export function PlanChipGallery() {
  return (
    <View className="items-end gap-1">
      {SAMPLES.map((sample) => {
        const chip = planChip(sample, day);
        return chip ? <PlanChipView key={chip.spoken} chip={chip} /> : null;
      })}
    </View>
  );
}

/** The ring, the plan's name and the count, as the design's `#homeUsage` on a phone. */
export function PlanChipView({ chip }: { chip: Chip }) {
  const { theme } = useUniwind();
  const paint = REDESIGN_PALETTE[theme === "dark" ? "dark" : "light"];
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={chip.spoken}
      className="min-h-11 flex-row items-center gap-[5px] px-[11px]"
    >
      {chip.percent === null ? null : (
        <Svg width={17} height={17} viewBox="0 0 20 20">
          <Circle
            r={7.6}
            cx={10}
            cy={10}
            fill="none"
            stroke={paint.border}
            strokeWidth={2.4}
          />
          <Circle
            r={7.6}
            cx={10}
            cy={10}
            fill="none"
            stroke={chip.attention ? paint.alert : paint.ring}
            strokeWidth={2.4}
            strokeLinecap="round"
            // Drawn from the top, clockwise, as far as the share used: the circle's length is 2πr.
            strokeDasharray={`${(chip.percent / 100) * 2 * Math.PI * 7.6} ${2 * Math.PI * 7.6}`}
            transform="rotate(-90 10 10)"
          />
        </Svg>
      )}
      <Text weight={535} className="text-[13px]">
        {chip.label}
      </Text>
      <Text
        weight={chip.attention ? 600 : 480}
        tone={chip.attention ? undefined : "muted"}
        className="text-[12px]"
        style={[
          { fontVariant: ["tabular-nums"] },
          chip.attention ? { color: paint.alert } : null,
        ]}
      >
        {chip.what}
      </Text>
    </View>
  );
}
