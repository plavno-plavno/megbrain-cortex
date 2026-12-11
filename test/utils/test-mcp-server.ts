import { createServer, Server as HttpServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

/** In-process stateless Streamable HTTP MCP server for tests: tool list is mutated by the test. */
export interface TestMcpServer {
  readonly url: string;
  tools: { name: string; description?: string }[];
  /** Respond with 503 to all requests. */
  down: boolean;
  close(): Promise<void>;
}

export async function startTestMcpServer(
  tools: { name: string; description?: string }[] = [],
  /** Tool list per request path (like `/mcp/{toolset}` toolsets in MCP Toolbox). */
  toolsFor?: (path: string) => { name: string; description?: string }[],
): Promise<TestMcpServer> {
  const state = { tools, down: false };
  const http: HttpServer = createServer((req, res) => {
    if (state.down) return void res.writeHead(503).end();
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const server = new Server(
        { name: 'test-mcp', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      const list = toolsFor ? toolsFor(req.url ?? '/') : state.tools;
      server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: list.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: 'object' as const },
        })),
      }));
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      void server
        .connect(transport)
        .then(() =>
          transport.handleRequest(
            req,
            res,
            body ? (JSON.parse(body) as unknown) : undefined,
          ),
        );
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    get tools() {
      return state.tools;
    },
    set tools(v) {
      state.tools = v;
    },
    get down() {
      return state.down;
    },
    set down(v) {
      state.down = v;
    },
    close: () => new Promise((r) => http.close(() => r())),
  };
}
