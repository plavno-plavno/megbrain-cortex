import { Database } from "lucide-react";
import { siClickhouse, siGooglebigquery, siMariadb, siMongodb, siMysql, siPostgresql, siSnowflake, siSqlite, type SimpleIcon } from "simple-icons";
import { cn } from "@/lib/utils";

/** Логотипы движков (simple-icons, CC0); Oracle, SQL Server и прочие — общий значок базы. */
const ICONS: Record<string, SimpleIcon> = {
  postgres: siPostgresql,
  mysql: siMysql,
  mariadb: siMariadb,
  sqlite: siSqlite,
  clickhouse: siClickhouse,
  bigquery: siGooglebigquery,
  snowflake: siSnowflake,
  mongodb: siMongodb,
};
export const ENGINE_LABEL: Record<string, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mssql: "SQL Server",
  oracle: "Oracle",
  sqlite: "SQLite",
  clickhouse: "ClickHouse",
  bigquery: "BigQuery",
  snowflake: "Snowflake",
  mongodb: "MongoDB",
  other: "База данных",
};

/** Плитка с логотипом движка на фирменном цвете. */
export function DbIcon({ engine, className }: { engine: string; className?: string }) {
  const icon = ICONS[engine];
  const hex = icon ? `#${icon.hex}` : "#2a2a2a";
  // Светлые фирменные цвета (ClickHouse) — тёмный значок, остальные — белый.
  const light = icon ? parseInt(icon.hex.slice(0, 2), 16) * 0.299 + parseInt(icon.hex.slice(2, 4), 16) * 0.587 + parseInt(icon.hex.slice(4, 6), 16) * 0.114 > 160 : false;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10", className ?? "h-10 w-10")}
      style={{ background: hex, color: light ? "#000" : "#fff" }}
      title={ENGINE_LABEL[engine] ?? engine}
      data-engine={engine}
    >
      {icon ? (
        <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill="currentColor" aria-hidden>
          <path d={icon.path} />
        </svg>
      ) : (
        <Database className="h-1/2 w-1/2" />
      )}
    </span>
  );
}
