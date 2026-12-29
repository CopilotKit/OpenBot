/**
 * One module both the page's entry point and its lazy chunk import (browser-bundle.fixture.ts,
 * browser-bundle-lazy.ts): a split bundle must load it once, as React is, whichever loads it first.
 */
export const presses = { count: 0 };
