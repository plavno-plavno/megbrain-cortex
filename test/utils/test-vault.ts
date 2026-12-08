import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';

/** Хранилище с API Vault KV v2 в памяти процесса теста: только `data` и `metadata` выбранного движка. */
export interface TestVault {
  readonly address: string;
  readonly token: string;
  readonly data: Map<string, Record<string, string>>;
  close(): Promise<void>;
}

export async function startTestVault(mount = 'secret'): Promise<TestVault> {
  const token = 'test-vault-token';
  const data = new Map<string, Record<string, string>>();
  const server: Server = createServer((req, res) => {
    if (req.headers['x-vault-token'] !== token)
      return void res.writeHead(403).end();
    const m = /^\/v1\/([^/]+)\/(data|metadata)\/(.+)$/.exec(req.url ?? '');
    if (!m || m[1] !== mount) return void res.writeHead(404).end();
    const [, , kind, path] = m;
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (kind === 'data' && req.method === 'POST') {
        data.set(
          path,
          (JSON.parse(body) as { data: Record<string, string> }).data,
        );
        return void res
          .writeHead(200, { 'content-type': 'application/json' })
          .end('{}');
      }
      if (kind === 'data' && req.method === 'GET') {
        const v = data.get(path);
        if (!v) return void res.writeHead(404).end();
        return void res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ data: { data: v } }));
      }
      if (kind === 'metadata' && req.method === 'GET') {
        if (!data.has(path)) return void res.writeHead(404).end();
        return void res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ data: { current_version: 1 } }));
      }
      if (kind === 'metadata' && req.method === 'DELETE') {
        data.delete(path);
        return void res.writeHead(204).end();
      }
      res.writeHead(405).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    data,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
