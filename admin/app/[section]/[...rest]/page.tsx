import { Console } from "@/components/console";

/** Вложенные адреса раздела (/agents/{id}/edit, /settings/llm): тот же экран, консоль разбирает путь сама. */
export default async function SubSection({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <Console error={error} />;
}
