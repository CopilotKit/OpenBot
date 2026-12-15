/**
 * sign-out-browser.check.ts against an OpenBot on a company's own servers, which publishes no end-session address:
 * the sign-out can't sign the phone's browser out of it, so the next sign-in asks it to show its sign-in page
 * (`prompt=login`). In a run of its own, since the app reads the server's metadata once.
 */
process.env.OPENBOT_TEST_NO_END_SESSION = "1";
await import("./sign-out-browser.check");
