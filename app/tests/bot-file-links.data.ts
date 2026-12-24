/** The sent deck in bot-file-links-browser: the fixture draws it, the test serves and checks it. */
export const ATTACHMENT = "5d1c8a2e-0b7f-4c3e-9a51-6f2b9e4d7c10";
export const FILE_NAME = "historical_mystery.pptx";
export const SIZE_BYTES = 35_840;

/**
 * Two versions of one CSV, of one name, sent from original/ and revised/: the fixture draws them and
 * a link to each, the test serves each with its own bytes and checks each link saves its own.
 */
export const CSV_NAME = "hubspot-cleanup.csv";
export const CSVS = [
  {
    folder: "original",
    attachment: "0b6f3e1a-7c42-4d9e-8a15-2f9c4b7d1e01",
    bytes: "email,company,owner,lifecycle\nana@acme.test,Acme,Lee,lead\n",
  },
  {
    folder: "revised",
    attachment: "9e2d7c4b-1a3f-4b8e-b6c5-7d1f0a9e3c02",
    bytes:
      "email,company,owner,lifecycle,review_bucket\nana@acme.test,Acme,Lee,lead,keep\n",
  },
] as const;
