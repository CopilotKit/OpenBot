import { Redirect, useLocalSearchParams } from "expo-router";
import { ImportResultScreen } from "../src/imports/import-result";

/** One import: how far it has got, and once done, what came in (src/imports/import-result.tsx). */
export default function ImportResult() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  if (!id) return <Redirect href="/import" />;
  return <ImportResultScreen importId={id} />;
}
