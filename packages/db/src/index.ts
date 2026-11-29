import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { connectTo } from "./client.ts";

export { SECRET_COLUMNS, type SecretColumns } from "./secret-columns.ts";
export { millisecondKey, millisecondValue } from "./sort-key.ts";

export type Db = PostgresJsDatabase;

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

type Listener = (payload: string | null) => void;

export const SESSION_PARAMETERS = {
  tcp_keepalives_idle: "10",
  tcp_keepalives_interval: "5",
  tcp_keepalives_count: "3",
  tcp_user_timeout: "30000",
  idle_in_transaction_session_timeout: "60000",
  statement_timeout: "30000",
  jit: "off",
};

export function createDb(url: string, options: { max?: number; applicationName?: string; role?: string } = {}) {
  const client = connectTo(url, {
    max: options.max ?? 10,
    onnotice: () => {},
    connection: {
      ...SESSION_PARAMETERS,
      idle_in_transaction_session_timeout: Number(SESSION_PARAMETERS.idle_in_transaction_session_timeout),
      statement_timeout: Number(SESSION_PARAMETERS.statement_timeout),
      application_name: options.applicationName ?? "marquekey",
      ...(options.role === undefined ? {} : { role: options.role }),
    },
  });
  const db: Db = drizzle(client);
  const channels = new Map<string, { listeners: Set<Listener>; subscription: ReturnType<typeof client.listen> }>();
  return {
    db,
    listen: async (channel: string, onNotify: Listener) => {
      const known = channels.get(channel);
      const listeners = known?.listeners ?? new Set<Listener>();
      const subscription =
        known?.subscription ??
        client.listen(
          channel,
          (payload) => {
            for (const listener of listeners) {
              listener(payload);
            }
          },
          () => {
            for (const listener of listeners) {
              listener(null);
            }
          },
        );
      const entry = known ?? { listeners, subscription };
      channels.set(channel, entry);
      const listener: Listener = (payload) => onNotify(payload);
      listeners.add(listener);
      await subscription.catch((error: unknown) => {
        listeners.delete(listener);
        if (listeners.size === 0 && channels.get(channel) === entry) {
          channels.delete(channel);
        }
        throw error;
      });
      return async () => {
        listeners.delete(listener);
        if (listeners.size > 0 || channels.get(channel) !== entry) {
          return;
        }
        channels.delete(channel);
        await (await subscription).unlisten();
      };
    },
    close: () => client.end({ timeout: 5 }),
  };
}
