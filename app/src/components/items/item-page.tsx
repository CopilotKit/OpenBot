/** Something a Bot found, on a page of its own. Drawn in full by the item page task. */
export function ItemPage({ itemId }: { itemId: string }) {
  return <main data-item={itemId} />;
}
