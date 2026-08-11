import type {
  Client,
  InArgs,
  InStatement,
  InValue,
  ResultSet,
  Row,
} from "@libsql/client/web";

type D1Meta = D1Result<unknown>["meta"];

function rowsFrom(result: ResultSet): Record<string, unknown>[] {
  return result.rows.map((row) =>
    Object.fromEntries(
      result.columns.map((column, index) => [column, row[index]]),
    ),
  );
}

function metaFrom(result: ResultSet): D1Meta {
  return {
    changed_db: result.rowsAffected > 0,
    changes: result.rowsAffected,
    duration: 0,
    last_row_id: Number(result.lastInsertRowid ?? 0),
    rows_read: result.rows.length,
    rows_written: result.rowsAffected,
    size_after: 0,
  };
}

function d1Result<T>(result: ResultSet): D1Result<T> {
  return {
    results: rowsFrom(result) as T[],
    success: true,
    meta: metaFrom(result),
  };
}

class LibSqlPreparedStatement {
  constructor(
    private readonly client: Client,
    readonly query: string,
    readonly args: InValue[] = [],
  ) {}

  bind(...values: unknown[]): LibSqlPreparedStatement {
    return new LibSqlPreparedStatement(
      this.client,
      this.query,
      values as InValue[],
    );
  }

  statement(): InStatement {
    return { sql: this.query, args: this.args as InArgs };
  }

  async first<T = Record<string, unknown>>(
    columnName?: string,
  ): Promise<T | null> {
    const result = await this.client.execute(this.statement());
    const row = result.rows[0];
    if (!row) return null;
    if (columnName) return (row[columnName] ?? null) as T | null;
    return rowsFrom(result)[0] as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return d1Result<T>(await this.client.execute(this.statement()));
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return d1Result<T>(await this.client.execute(this.statement()));
  }

  async raw<T extends unknown[] = unknown[]>(): Promise<T[]> {
    const result = await this.client.execute(this.statement());
    return result.rows.map((row: Row) =>
      result.columns.map((_, index) => row[index]),
    ) as T[];
  }
}

/**
 * Remote libSQL speaks SQLite over HTTPS. This adapter deliberately exposes
 * the small D1 surface used by DChat so the existing, audited SQL and Drizzle
 * schema remain identical in Cloudflare and self-hosted deployments.
 */
export function createLibSqlD1Binding(client: Client): D1Database {
  const binding = {
    prepare(query: string) {
      return new LibSqlPreparedStatement(client, query);
    },
    async batch(statements: LibSqlPreparedStatement[]) {
      const results = await client.batch(
        statements.map((statement) => statement.statement()),
        "write",
      );
      return results.map((result) => d1Result(result));
    },
    async exec(query: string) {
      const startedAt = Date.now();
      await client.executeMultiple(query);
      return { count: 1, duration: Date.now() - startedAt };
    },
    async dump() {
      throw new Error("Remote libSQL dump is not exposed through DChat.");
    },
  };

  return binding as unknown as D1Database;
}
