import { Console } from "@/components/console";

/** Console section by route (/users, /databases, ...): same screen, the section is selected from the path. */
export default async function Section({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <Console error={error} />;
}
