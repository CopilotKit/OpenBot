import { describe, expect, test } from "bun:test";
import { estimateSeats, seatsTyped } from "@/lib/plan/estimate";
import { SEAT_RATES, THREE_SEATS } from "./seat-price-list";

/**
 * Estimate your bill prices a typed number of seats by the server's own price list (`rates` on
 * getOrganizationPlanPrice), as the server charges them: each seat at its band's price, and past the
 * last listed seat the price of that many. The list is the server's shape, typed by the generated
 * client, and the amounts are the management plane's price list (seat-price-list.ts).
 */
describe("Estimate your bill's arithmetic", () => {
  test("the organization's own seats come to the server's own figures", () => {
    const price = THREE_SEATS.price;
    if (!price?.rates) throw new Error("the fixture carries the list");
    const estimate = estimateSeats(price.rates, price.seats);
    expect(estimate.totalCents).toBe(price.monthlyCents);
    expect(estimate.nextSeatCents).toBe(price.nextSeatCents);
  });

  test("ten seats are five at $5 and five at $29: $170", () => {
    const estimate = estimateSeats(SEAT_RATES, 10);
    expect(estimate.lines).toEqual([
      { seats: 5, centsPerSeat: 500, cents: 2500 },
      { seats: 5, centsPerSeat: 2900, cents: 14500 },
    ]);
    expect(estimate.totalCents).toBe(17000);
    expect(estimate.nextSeatCents).toBe(2900);
  });

  test("each band's edge: the next seat costs the next band's price", () => {
    expect(estimateSeats(SEAT_RATES, 5)).toMatchObject({
      totalCents: 2500,
      nextSeatCents: 2900,
    });
    expect(estimateSeats(SEAT_RATES, 25)).toMatchObject({
      totalCents: 2500 + 20 * 2900,
      nextSeatCents: 1800,
    });
    expect(estimateSeats(SEAT_RATES, 26).lines).toEqual([
      { seats: 5, centsPerSeat: 500, cents: 2500 },
      { seats: 20, centsPerSeat: 2900, cents: 58000 },
      { seats: 1, centsPerSeat: 1800, cents: 1800 },
    ]);
  });

  test("past the last listed seat, the price of that many, and one more adds nothing", () => {
    const hundred = 2500 + 20 * 2900 + 75 * 1800;
    expect(estimateSeats(SEAT_RATES, 100)).toMatchObject({
      charged: 100,
      totalCents: hundred,
      nextSeatCents: 0,
    });
    for (const seats of [101, 150, 10_000])
      expect(estimateSeats(SEAT_RATES, seats)).toMatchObject({
        seats,
        charged: 100,
        totalCents: hundred,
        nextSeatCents: 0,
      });
  });

  test("the field takes a whole number of seats from 1 to 10,000", () => {
    expect(seatsTyped("10")).toBe(10);
    expect(seatsTyped(" 3 ")).toBe(3);
    expect(seatsTyped("10000")).toBe(10_000);
    for (const typed of ["", "0", "-1", "2.5", "1e3", "10001", "ten"])
      expect(seatsTyped(typed)).toBeNull();
  });
});
