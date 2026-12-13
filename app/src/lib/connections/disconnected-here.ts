/**
 * What a disconnect says when OpenBot ended its own copy of the sign-in but the app couldn't be
 * asked to end it there: the app offers no way to, or didn't answer. Said plainly, so nobody
 * believes they ended access the app still lists.
 *
 * Said by every page that disconnects an app OpenBot signs the person in to itself: the app's own
 * page under Apps in either edition, and a person's page for it in the team edition.
 */
export function disconnectedHere(title: string, where: string): string {
  return `Disconnected. No Bot can use your ${title} account now. To remove OpenBot from it too, use your ${where} account's third-party access settings.`;
}
