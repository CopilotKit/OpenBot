import type {
  OrganizationSeatBand,
  OrganizationSeatRates,
} from "@/lib/api/generated/model";

/** The price list the server charges seats by (`rates` on the plan's price). */
export type SeatRates = OrganizationSeatRates;

/** One band of it. */
export type SeatBand = OrganizationSeatBand;

/** The seats of one band in an estimate, and what they come to. */
export type SeatLine = {
  seats: number;
  centsPerSeat: number;
  cents: number;
};

/** What a number of seats costs a month, by the server's price list. */
export type SeatEstimate = {
  /** The seats asked about. */
  seats: number;
  /** The seats charged for: all of them, up to the last one with a list price. */
  charged: number;
  /** One line per band the charged seats reach, in the list's order. */
  lines: SeatLine[];
  /** What the month comes to, before tax. */
  totalCents: number;
  /** What one more seat would add to that. Nothing past the last listed seat. */
  nextSeatCents: number;
};

/** The most seats Estimate your bill's field takes, as the design's does. */
export const MOST_SEATS = 10_000;

/** What the field holds, read as seats: a whole number from 1 to {@link MOST_SEATS}, or nothing. */
export function seatsTyped(typed: string): number | null {
  const trimmed = typed.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seats = Number(trimmed);
  return seats >= 1 && seats <= MOST_SEATS ? seats : null;
}

/** What the first `seats` seats cost a month, band by band. */
function charge(rates: SeatRates, seats: number): SeatLine[] {
  const lines: SeatLine[] = [];
  for (const band of rates.bands) {
    const count = Math.min(band.toSeat, seats) - band.fromSeat + 1;
    if (count <= 0) continue;
    lines.push({
      seats: count,
      centsPerSeat: band.centsPerSeat,
      cents: count * band.centsPerSeat,
    });
  }
  return lines;
}

const total = (lines: readonly SeatLine[]) =>
  lines.reduce((sum, line) => sum + line.cents, 0);

/**
 * What `seats` seats cost a month by the server's price list, as the server charges them: each seat
 * at its band's price, and past `lastListedSeat` the price of that many. Only the server's amounts,
 * multiplied and added: no price lives here.
 */
export function estimateSeats(rates: SeatRates, seats: number): SeatEstimate {
  const charged = Math.min(
    Math.max(0, Math.floor(seats)),
    rates.lastListedSeat,
  );
  const lines = charge(rates, charged);
  const totalCents = total(lines);
  return {
    seats,
    charged,
    lines,
    totalCents,
    nextSeatCents:
      charged < rates.lastListedSeat
        ? total(charge(rates, charged + 1)) - totalCents
        : 0,
  };
}
