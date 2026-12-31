/**
 * A person's Bot order behaves the same on the phone as in the web app's rail, in the new design: the same gesture
 * asks the server for the same move, the list shown while it answers is the same, and a screen reader hears the same
 * words. And a drag on the phone finds the same place to land, with the same numbers, as on a phone-sized web app.
 * Held on many orders built the way people build them.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BotOrder, BotOrderEntry } from "../src/api/generated/model";
import * as phoneDrag from "../src/personal-order/drag-maths";
import * as phone from "../src/personal-order/rail-order";

/*
 * The web app's rail rules live on its own branch until it lands; where they are in this tree, the phone's answers
 * are held to theirs. Until then these tests skip rather than fail.
 */
const WEB_DIR = join(import.meta.dir, "../../app/src/lib/sidebar-layout");
const WEB_PRESENT =
  existsSync(join(WEB_DIR, "rail-order.ts")) &&
  existsSync(join(WEB_DIR, "drag-maths.ts"));
const web = WEB_PRESENT ? await import(join(WEB_DIR, "rail-order.ts")) : null;
const webDrag = WEB_PRESENT
  ? await import(join(WEB_DIR, "drag-maths.ts"))
  : null;

/** A small seeded random, so a failure names the order it failed on. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const NAMES = [
  "Product team",
  "Sales",
  "Légal",
  "Ops 🚀",
  "research",
  "Ｍarketing",
];

function orderFor(seed: number): BotOrder {
  const next = random(seed);
  const entries: BotOrderEntry[] = [];
  let n = 0;
  const bot = () => ({
    botId: `agent_${seed}-${n++}`,
    pinned: next() < 0.3,
    placed: next() < 0.5,
  });
  const count = 1 + Math.floor(next() * 7);
  for (let i = 0; i < count; i++) {
    if (next() < 0.35)
      entries.push({
        kind: "group",
        group: {
          id: `grp_${seed}-${i}`,
          name: NAMES[i % NAMES.length] as string,
          folded: next() < 0.4,
          bots: Array.from({ length: 1 + Math.floor(next() * 3) }, bot),
          createdAt: "2026-12-20T09:00:00Z",
          updatedAt: "2026-12-20T09:00:00Z",
        },
      });
    else entries.push({ kind: "bot", bot: bot() });
  }
  return { entries };
}

const ORDERS = Array.from({ length: 160 }, (_, seed) => orderFor(seed + 1));
const names = (id: string) => `Bot ${id.slice(-3)}`;

test.skipIf(!WEB_PRESENT)(
  "every move, its shown result and its announcement match the web app's rail",
  () => {
    for (const order of ORDERS) {
      const bots = phone.arranged(order);
      const units = phone.topUnits(order);
      expect(phone.topUnits(order)).toEqual(web.topUnits(order));
      for (const namesOpen of [true, false])
        expect(phone.shownBots(order, namesOpen)).toEqual(
          web.shownBots(order, namesOpen),
        );
      for (const id of bots) {
        for (const direction of [-1, 1] as const)
          expect(phone.stepRequest(order, id, direction, true)).toEqual(
            web.stepRequest(order, id, direction, true),
          );
        for (const target of bots)
          for (const before of [true, false]) {
            const drop = { kind: "sort", target, before } as const;
            const request = phone.dropRequest(order, id, drop);
            expect(request).toEqual(web.dropRequest(order, id, drop));
            if (!request) continue;
            const after = phone.applyPlace(order, id, request);
            expect(after).toEqual(web.applyPlace(order, id, request));
            expect(phone.botMoveMessage(order, after, id, names)).toEqual(
              web.botMoveMessage(order, after, id, names),
            );
          }
        for (const group of phone.groups(order)) {
          const drop = { kind: "join", group: group.id } as const;
          expect(phone.dropRequest(order, id, drop)).toEqual(
            web.dropRequest(order, id, drop),
          );
        }
        for (const drop of [
          { kind: "exit" },
          { kind: "sort", target: "", before: false, outside: true },
        ] as const)
          expect(phone.dropRequest(order, id, drop)).toEqual(
            web.dropRequest(order, id, drop),
          );
      }
      for (const group of phone.groups(order)) {
        for (const direction of [-1, 1] as const) {
          const request = phone.groupStepRequest(order, group.id, direction);
          expect(request).toEqual(
            web.groupStepRequest(order, group.id, direction),
          );
          if (!request) continue;
          const after = phone.applyGroupMove(order, group.id, request);
          expect(after).toEqual(web.applyGroupMove(order, group.id, request));
          expect(phone.groupMoveMessage(after, group.id)).toEqual(
            web.groupMoveMessage(after, group.id),
          );
        }
        for (const over of units)
          for (const before of [true, false])
            expect(
              phone.groupMoveRequest(order, group.id, over, before),
            ).toEqual(web.groupMoveRequest(order, group.id, over, before));
        for (const name of [...NAMES, " product  TEAM ", "ops 🚀"]) {
          expect(phone.groupNameKey(name)).toBe(web.groupNameKey(name));
          expect(phone.groupNameTaken(order, name, group.id)).toBe(
            web.groupNameTaken(order, name, group.id),
          );
        }
      }
    }
    for (const [asks, unread] of [
      [0, 0],
      [1, 0],
      [0, 4],
      [2, 3],
    ] as const) {
      expect(phone.railSignal(asks, unread)).toBe(web.railSignal(asks, unread));
      expect(phone.railSignalLabel(phone.railSignal(asks, unread))).toBe(
        web.railSignalLabel(web.railSignal(asks, unread)),
      );
    }
    expect([phone.TOP, phone.GROUP_NAME_MAX, phone.GROUP_LIMIT]).toEqual([
      web.TOP,
      web.GROUP_NAME_MAX,
      web.GROUP_LIMIT,
    ]);
  },
);

test.skipIf(!WEB_PRESENT)(
  "a drag on the phone lands where a phone-sized web rail lands it, with the same numbers",
  () => {
    expect(phoneDrag.LIFT_TOUCH).toBe(webDrag.LIFT.railTouch);
    expect(phoneDrag.SWALLOW_TAP_MS).toBe(webDrag.SWALLOW_CLICK_MS.rail);
    expect(phoneDrag.PREVIEW_DELAY_MS).toEqual(webDrag.PREVIEW_DELAY_MS);
    expect(phoneDrag.AIM_STICKINESS).toBe(webDrag.AIM_STICKINESS.phone);
    expect([phoneDrag.GAP.phone, phoneDrag.GAP.falloff]).toEqual([
      webDrag.GAP.phone,
      webDrag.GAP.falloff,
    ]);
    for (let distance = -400; distance <= 400; distance += 37)
      for (const carried of [true, false])
        expect(phoneDrag.railSettleDuration(distance, carried)).toBe(
          webDrag.railSettleDuration(distance, carried),
        );
    for (let y = 60; y <= 860; y += 3)
      for (const dt of [4, 16, 33, 50])
        expect(
          phoneDrag.railEdgeScroll(y, { top: 100, bottom: 800 }, dt, true),
        ).toBe(webDrag.railEdgeScroll(y, { top: 100, bottom: 800 }, dt, true));
    for (const order of ORDERS.slice(0, 60)) {
      const rows = phone.orderRows(order, phone.arranged(order));
      let y = 0;
      const slots: phoneDrag.RailSlot[] = rows.map((row, i) => {
        const h = row.kind === "heading" ? 44 : 70;
        const s = {
          ...phoneDrag.slot(y, h),
          i,
          ...(row.kind === "heading"
            ? { group: row.group.id, section: "other" }
            : {
                bot: row.botId,
                section: row.section === phone.TOP ? "other" : row.section,
              }),
        };
        y += h;
        return s;
      });
      const endY = (slots.at(-1) as phoneDrag.RailSlot).bottom;
      for (const start of slots.filter((s) => s.bot))
        for (let at = -10; at <= endY + 40; at += 7) {
          const options = { phone: true, sortOnly: true, endY };
          expect(phoneDrag.railLocate(slots, start, at, options)).toEqual(
            webDrag.railLocate(slots, start, at, options),
          );
        }
    }
  },
);
