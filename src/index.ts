import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerIndicesTools } from "./tools/indices.ts";
import { registerSearchTool } from "./tools/search.ts";
import { registerCountTools } from "./tools/count.ts";
import { registerDocumentTool } from "./tools/document.ts";
import { registerAggregateTool } from "./tools/aggregate.ts";

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "elasticsearch",
    version: "1.0.0",
  });
  registerIndicesTools(server);
  registerSearchTool(server);
  registerCountTools(server);
  registerDocumentTool(server);
  registerAggregateTool(server);
  return server;
}

const port = parseInt(process.env.PORT || "3100", 10);

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);

  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }

  if (url.pathname === "/mcp") {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = createMcpServer();
    await server.connect(transport);

    try {
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        await transport.handleRequest(req, res, body);
      } else {
        await transport.handleRequest(req, res);
      }
    } finally {
      await transport.close();
      await server.close();
    }
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

httpServer.listen(port, () => {
  console.log(`ES MCP server listening on port ${port}`);
});
