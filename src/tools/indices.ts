import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { esClient } from "../client.ts";
import { formatTable } from "../utils/formatter.ts";

export function registerIndicesTools(server: McpServer) {
  server.tool(
    "list_indices",
    "List all Elasticsearch indices with doc counts and sizes",
    { pattern: z.string().optional().describe("Glob pattern for index names (default: *)") },
    async ({ pattern }) => {
      const result = await esClient.cat.indices({
        index: pattern || "*",
        format: "json",
        h: "index,docs.count,store.size,health,status",
        s: "index",
      });

      const indices = (result as Array<Record<string, string>>)
        .filter((idx) => !idx.index?.startsWith("."));

      if (indices.length === 0) {
        return { content: [{ type: "text", text: "No indices found." }] };
      }

      const table = formatTable(
        ["Index", "Docs", "Size", "Health", "Status"],
        indices.map((idx) => [
          idx.index || "",
          idx["docs.count"] || "0",
          idx["store.size"] || "0",
          idx.health || "",
          idx.status || "",
        ]),
      );

      return { content: [{ type: "text", text: table }] };
    },
  );

  server.tool(
    "get_mapping",
    "Get field names and types for an Elasticsearch index",
    { index: z.string().describe("Index name") },
    async ({ index }) => {
      const result = await esClient.indices.getMapping({ index });

      const indexMapping = result[index];
      if (!indexMapping) {
        return { content: [{ type: "text", text: `Index '${index}' not found.` }] };
      }

      const properties = indexMapping.mappings?.properties || {};
      const fields: [string, string][] = [];

      function flatten(props: Record<string, unknown>, prefix: string) {
        for (const [name, mapping] of Object.entries(props)) {
          const m = mapping as Record<string, unknown>;
          const fullName = prefix ? `${prefix}.${name}` : name;

          if (m.type === "dense_vector") {
            fields.push([fullName, `dense_vector (${m.dims} dims)`]);
          } else if (m.properties) {
            flatten(m.properties as Record<string, unknown>, fullName);
          } else {
            const type = (m.type as string) || "object";
            fields.push([fullName, type]);
          }
        }
      }

      flatten(properties as Record<string, unknown>, "");

      const table = formatTable(
        ["Field", "Type"],
        fields.map(([f, t]) => [f, t]),
      );

      return { content: [{ type: "text", text: `**${index}** mapping (${fields.length} fields):\n\n${table}` }] };
    },
  );
}
