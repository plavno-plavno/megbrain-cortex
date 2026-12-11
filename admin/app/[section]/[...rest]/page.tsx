import { Console } from "@/components/console";

/** Nested section routes (/agents/{id}/edit, /settings/llm): same screen, the console parses the path itself. */
export default async function SubSection({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <Console error={error} />;
}
