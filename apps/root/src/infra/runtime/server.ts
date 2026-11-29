export const RUNTIME = `bun ${Bun.version}`;

export function serveHttp(
  fetch: (request: Request) => Response | Promise<Response>,
  options: { port: number; hostname: string },
) {
  const server = Bun.serve({ port: options.port, hostname: options.hostname, fetch });
  return { port: server.port ?? options.port, stop: () => server.stop() };
}
