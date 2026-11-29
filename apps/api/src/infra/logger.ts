export type Log = (event: string, fields?: Record<string, unknown>) => void;

export function jsonLog(write: (line: string) => void, now: () => Date): Log {
  return (event, fields = {}) => {
    write(JSON.stringify({ ...fields, time: now().toISOString(), event }));
  };
}

export const silentLog: Log = () => {};
