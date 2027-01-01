/**
 * The checks across Bots, as these pages read them. The rule lives with the Chief of Staff's data
 * (lib/chief-of-staff/coordinator.ts), so the lists of Bots read the same one.
 */
export {
  type Coordinator,
  useCoordinator,
} from "@/lib/chief-of-staff/coordinator";
