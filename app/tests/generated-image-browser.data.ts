/**
 * The pictures generated-image-browser.fixture.tsx draws and generated-image-browser.test.tsx serves,
 * shared so the page and the server agree on each one's address, name and size.
 */
export const PICTURES = {
  chart: {
    id: "0c6a3f2e-9b14-4d8e-a1f7-3e5b2c9d8a01",
    name: "q3-revenue.png",
    width: 1200,
    height: 800,
    sizeBytes: 182_311,
  },
  logo: {
    id: "5b0e6f1c-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
    name: "retro-teal-offsite-logo.png",
    width: 1024,
    height: 1024,
    sizeBytes: 1_482_113,
  },
  banner: {
    id: "8d2f4a6b-3c5e-4f70-9a1b-2c3d4e5f6a7b",
    name: "offsite-event-banner.png",
    width: 1536,
    height: 1024,
    sizeBytes: 2_104_557,
  },
  /** A Bot's picture in a group: the group's reply carries the file, and no size. */
  poster: {
    id: "6a1f0c2e-3d4b-4e5f-8a9b-0c1d2e3f4a5b",
    name: "retro-teal-offsite-poster.png",
    width: 1024,
    height: 1536,
    sizeBytes: 1_677_721,
  },
} as const;
