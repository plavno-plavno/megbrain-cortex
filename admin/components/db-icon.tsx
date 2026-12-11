import { Database } from "lucide-react";
import {
  siApachecassandra,
  siClickhouse,
  siCockroachlabs,
  siCouchbase,
  siDgraph,
  siElasticsearch,
  siFirebase,
  siGooglebigquery,
  siGooglebigtable,
  siGooglecloud,
  siGooglecloudspanner,
  siMariadb,
  siMongodb,
  siMysql,
  siNeo4j,
  siOceanbase,
  siPostgresql,
  siRedis,
  siScylladb,
  siSinglestore,
  siSnowflake,
  siSqlite,
  siTidb,
  siTrino,
  type SimpleIcon,
} from "simple-icons";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";

type Engine = { label: string; group: Group; icon?: SimpleIcon; mono?: { text: string; hex: string } };
type Group = "Реляционные" | "Google Cloud" | "Аналитические" | "Документы и ключ-значение" | "Поиск и графы" | "Другое";

/**
 * MCP Toolbox database engines (googleapis/mcp-toolbox, internal/sources) — order and keys match DB_ENGINES in cortex.
 * Logos come from simple-icons (CC0); engines missing there (Oracle, SQL Server, Valkey, YugabyteDB...) use a monogram on brand color.
 */
export const ENGINES: Record<string, Engine> = {
  postgres: { label: "PostgreSQL", group: "Реляционные", icon: siPostgresql },
  mysql: { label: "MySQL", group: "Реляционные", icon: siMysql },
  mariadb: { label: "MariaDB", group: "Реляционные", icon: siMariadb },
  mssql: { label: "SQL Server", group: "Реляционные", mono: { text: "SQL", hex: "CC2927" } },
  oracle: { label: "Oracle", group: "Реляционные", mono: { text: "ORA", hex: "C74634" } },
  sqlite: { label: "SQLite", group: "Реляционные", icon: siSqlite },
  cockroachdb: { label: "CockroachDB", group: "Реляционные", icon: siCockroachlabs },
  yugabytedb: { label: "YugabyteDB", group: "Реляционные", mono: { text: "YB", hex: "FF6E42" } },
  tidb: { label: "TiDB", group: "Реляционные", icon: siTidb },
  oceanbase: { label: "OceanBase", group: "Реляционные", icon: siOceanbase },
  singlestore: { label: "SingleStore", group: "Реляционные", icon: siSinglestore },
  firebird: { label: "Firebird", group: "Реляционные", mono: { text: "FB", hex: "F40F02" } },
  alloydb: { label: "AlloyDB", group: "Google Cloud", icon: siGooglecloud },
  "cloudsql-pg": { label: "Cloud SQL PostgreSQL", group: "Google Cloud", icon: siPostgresql },
  "cloudsql-mysql": { label: "Cloud SQL MySQL", group: "Google Cloud", icon: siMysql },
  "cloudsql-mssql": { label: "Cloud SQL SQL Server", group: "Google Cloud", mono: { text: "SQL", hex: "CC2927" } },
  spanner: { label: "Spanner", group: "Google Cloud", icon: siGooglecloudspanner },
  bigtable: { label: "Bigtable", group: "Google Cloud", icon: siGooglebigtable },
  firestore: { label: "Firestore", group: "Google Cloud", icon: siFirebase },
  bigquery: { label: "BigQuery", group: "Аналитические", icon: siGooglebigquery },
  clickhouse: { label: "ClickHouse", group: "Аналитические", icon: siClickhouse },
  snowflake: { label: "Snowflake", group: "Аналитические", icon: siSnowflake },
  trino: { label: "Trino", group: "Аналитические", icon: siTrino },
  mongodb: { label: "MongoDB", group: "Документы и ключ-значение", icon: siMongodb },
  couchbase: { label: "Couchbase", group: "Документы и ключ-значение", icon: siCouchbase },
  cassandra: { label: "Cassandra", group: "Документы и ключ-значение", icon: siApachecassandra },
  scylladb: { label: "ScyllaDB", group: "Документы и ключ-значение", icon: siScylladb },
  redis: { label: "Redis", group: "Документы и ключ-значение", icon: siRedis },
  valkey: { label: "Valkey", group: "Документы и ключ-значение", mono: { text: "VK", hex: "6983FF" } },
  elasticsearch: { label: "Elasticsearch", group: "Поиск и графы", icon: siElasticsearch },
  neo4j: { label: "Neo4j", group: "Поиск и графы", icon: siNeo4j },
  dgraph: { label: "Dgraph", group: "Поиск и графы", icon: siDgraph },
  falkordb: { label: "FalkorDB", group: "Поиск и графы", mono: { text: "FK", hex: "FF5A5F" } },
  arcadedb: { label: "ArcadeDB", group: "Поиск и графы", mono: { text: "AR", hex: "5A3FC0" } },
  mindsdb: { label: "MindsDB", group: "Другое", mono: { text: "MDB", hex: "00B06D" } },
  other: { label: "Другая база", group: "Другое" },
};
export const ENGINE_GROUPS: Group[] = ["Реляционные", "Google Cloud", "Аналитические", "Документы и ключ-значение", "Поиск и графы", "Другое"];
export const ENGINE_LABEL: Record<string, string> = Object.fromEntries(Object.entries(ENGINES).map(([k, e]) => [k, e.label]));

const lightHex = (hex: string) => parseInt(hex.slice(0, 2), 16) * 0.299 + parseInt(hex.slice(2, 4), 16) * 0.587 + parseInt(hex.slice(4, 6), 16) * 0.114 > 160;

/** Tile with engine logo (or monogram) on its brand color. */
export function DbIcon({ engine, className }: { engine: string; className?: string }) {
  const t = useT();
  const e = ENGINES[engine];
  const hex = e?.icon?.hex ?? e?.mono?.hex ?? "2a2a2a";
  return (
    <span
      className={cn("@container inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10", className ?? "h-10 w-10")}
      style={{ background: `#${hex}`, color: lightHex(hex) ? "#000" : "#fff" }}
      title={e ? t(e.label) : engine}
      data-engine={engine}
    >
      {e?.icon ? (
        <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill="currentColor" aria-hidden>
          <path d={e.icon.path} />
        </svg>
      ) : e?.mono ? (
        <span className="font-semibold leading-none tracking-tight" style={{ fontSize: e.mono.text.length > 2 ? "28cqw" : "36cqw" }} aria-hidden>
          {e.mono.text}
        </span>
      ) : (
        <Database className="h-1/2 w-1/2" />
      )}
    </span>
  );
}
