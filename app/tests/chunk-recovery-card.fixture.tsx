/**
 * A part of a page that a card of its own loads, for chunk-recovery.fixture.tsx: a chart in a
 * conversation, a provider's mark in Settings. Not a route, so its failure never reaches the route's
 * error screen.
 */
export default function CardPart() {
  return <p data-loaded="card">The card's part</p>;
}
