import { Console } from "@/components/console";

/** Раздел консоли по адресу (/users, /databases, …): тот же экран, раздел выбирается по пути. */
export default async function Section({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <Console error={error} />;
}
