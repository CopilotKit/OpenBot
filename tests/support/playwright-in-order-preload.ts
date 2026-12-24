/**
 * Every `bun test` run's Playwright passes its messages in the order they were sent
 * (playwright-in-order.ts says why). Where playwright-core is not installed it loads nothing.
 */
import { keepPlaywrightInOrder } from "./playwright-in-order";

await keepPlaywrightInOrder();
