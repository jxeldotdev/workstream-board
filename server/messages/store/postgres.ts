// Keeps the messages in one table of a Postgres database, which several machines can use at once.
import { closes } from "../state.ts";
import { AlreadyClosed, checkLimit, MaybeStored, optional, UnknownCursor, type Store } from "../store.ts";
import type { Event } from "../types.ts";

type Result = { rows: Record<string, string | null>[]; rowCount: number | null };
type Client = { query(text: string, values?: unknown[]): Promise<Result>; release(error?: boolean): void };
type Pool = { query: Client["query"]; connect(): Promise<Client>; end(): Promise<void>; on(event: "error", listener: () => void): void };

// Writers take turns with this lock until they commit. Without it, seq 8 could become visible before seq 7.
const TURN = "BEGIN ISOLATION LEVEL READ COMMITTED; SELECT pg_advisory_xact_lock(hashtext('workstream_board_events'))";
// The body is text, because jsonb changes the order of the fields and refuses \u0000.
const TABLE = `CREATE TABLE IF NOT EXISTS workstream_board_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  closes TEXT UNIQUE,
  body TEXT NOT NULL
)`;

export async function openPostgres(address: string): Promise<Store> {
  if (!URL.canParse(address)) throw new Error("the address of the messages must be like postgres://user@host:5432/database");
  const { default: pg } = await optional("pg");
  const pool: Pool = new pg.Pool({ connectionString: address, max: 3, connectionTimeoutMillis: 10_000, query_timeout: 30_000, allowExitOnIdle: true });
  pool.on("error", () => {}); // an idle connection broke. The next call opens another one

  // A connection that failed is thrown away, and Postgres then undoes what it did not commit.
  async function inTurn(text: string, values?: unknown[]): Promise<Result> {
    const client = await pool.connect();
    let done = false;
    try {
      await client.query(TURN);
      const result = await client.query(text, values);
      await client.query("COMMIT");
      done = true;
      return result;
    } finally {
      client.release(!done);
    }
  }

  try {
    // A user who may not create tables can still use one that is there.
    const { rows } = await pool.query("SELECT to_regclass('workstream_board_events') AS found");
    if (!rows[0]!.found) await inTurn(TABLE);
  } catch (error) {
    await pool.end();
    throw error;
  }

  return {
    async append(event: Event) {
      const body = JSON.stringify(event);
      const decision = closes(event);
      const { rowCount } = await inTurn("INSERT INTO workstream_board_events (id, closes, body) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [event.id, decision, body]).catch((error) => {
        throw new MaybeStored(error); // the connection can break after the commit
      });
      if (rowCount) return;
      const old = (await pool.query("SELECT body FROM workstream_board_events WHERE id = $1", [event.id])).rows[0];
      if (!old) throw new AlreadyClosed(decision!);
      if (old.body !== body) throw new Error(`the store has another event with the id ${event.id}`);
    },
    async since(cursor, limit) {
      checkLimit(limit);
      const from = cursor === null ? { seq: "0" } : (await pool.query("SELECT seq FROM workstream_board_events WHERE id = $1", [cursor])).rows[0];
      if (!from) throw new UnknownCursor();
      const { rows } = await pool.query("SELECT id, body FROM workstream_board_events WHERE seq > $1 ORDER BY seq LIMIT $2", [from.seq, limit ?? null]);
      return { events: rows.map((r) => JSON.parse(r.body!) as Event), cursor: rows.at(-1)?.id ?? cursor };
    },
    close: () => pool.end(),
  };
}
