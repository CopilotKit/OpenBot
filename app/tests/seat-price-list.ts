import type {
  OrganizationPlanPrice,
  OrganizationSeatRates,
} from "@/lib/api/generated/model";

/**
 * The server's answer to getOrganizationPlanPrice, in the spec's own types: what OpenBot Cloud
 * charges its seats by, as the management plane's price list has it (openbot-people-2026-12-29):
 * seats 1 to 5 at $5 each, 6 to 25 at $29, 26 to 100 at $18, and past 100 the price of 100.
 */
export const SEAT_RATES: OrganizationSeatRates = {
  bands: [
    { fromSeat: 1, toSeat: 5, centsPerSeat: 500 },
    { fromSeat: 6, toSeat: 25, centsPerSeat: 2900 },
    { fromSeat: 26, toSeat: 100, centsPerSeat: 1800 },
  ],
  lastListedSeat: 100,
};

/** Three seats, what a fourth adds, and the list: as the server answers today. */
export const THREE_SEATS: OrganizationPlanPrice = {
  price: {
    seats: 3,
    monthlyCents: 1500,
    nextSeatCents: 500,
    rates: SEAT_RATES,
  },
};

/** The same from a server that predates the list: the three numbers alone. */
export const THREE_SEATS_NO_LIST: OrganizationPlanPrice = {
  price: { seats: 3, monthlyCents: 1500, nextSeatCents: 500 },
};
