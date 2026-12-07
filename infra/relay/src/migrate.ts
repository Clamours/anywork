// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - standalone migration CLI runs outside an Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Pool } from "pg";

export async function runRelayMigrations(pool: Pool): Promise<ReadonlyArray<string>> {
  const migrationsRoot = NodePath.resolve(
    NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
    "../migrations/postgres",
  );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "relay_node_migrations" (
      "name" text PRIMARY KEY,
      "applied_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  const appliedResult = await pool.query<{ name: string }>(
    `SELECT "name" FROM "relay_node_migrations"`,
  );
  const applied = new Set(appliedResult.rows.map((row) => row.name));
  const entries = (await NodeFSP.readdir(migrationsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

  const newlyApplied: Array<string> = [];
  for (const name of entries) {
    if (applied.has(name)) continue;
    const sqlPath = NodePath.join(migrationsRoot, name, "migration.sql");
    const sql = await NodeFSP.readFile(sqlPath, "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(`INSERT INTO "relay_node_migrations" ("name") VALUES ($1)`, [name]);
      await client.query("COMMIT");
      newlyApplied.push(name);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Failed applying migration ${name}: ${String(error)}`, { cause: error });
    } finally {
      client.release();
    }
  }
  return newlyApplied;
}

if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    console.error("DATABASE_URL is required.");
    process.exit(1);
  }
  const pool = new Pool({ connectionString });
  try {
    const applied = await runRelayMigrations(pool);
    console.log(
      applied.length > 0
        ? `Applied ${applied.length} migration(s): ${applied.join(", ")}`
        : "Database schema is up to date.",
    );
  } finally {
    await pool.end();
  }
}
