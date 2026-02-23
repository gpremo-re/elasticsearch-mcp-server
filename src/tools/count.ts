import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { esClient } from "../client.ts";
import { buildQuery, type Filter, type QueryMode } from "../utils/query-builder.ts";
import { formatNumber, formatTable } from "../utils/formatter.ts";

const filterSchema = z.object({
  field: z.string(),
  op: z.enum(["eq", "gt", "gte", "lt", "lte", "exists", "not"]),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export function registerCountTools(server: McpServer) {
  server.tool(
    "count",
    "Count documents in an index, optionally filtered by query",
    {
      index: z.string().describe("Index to count"),
      query: z.string().optional().describe("Optional search text"),
      query_mode: z.enum(["match", "match_phrase"]).default("match").describe("Query mode"),
      field: z.string().default("text").describe("Field to search"),
      filters: z.array(filterSchema).default([]).describe("Array of {field, op, value} filters"),
    },
    async ({ index, query, query_mode, field, filters }) => {
      const esQuery = buildQuery(query, query_mode as QueryMode, field, filters as Filter[]);

      const countBody: Record<string, unknown> = {};
      if (esQuery) countBody.query = esQuery;

      const result = await esClient.count({ index, body: countBody });

      let text = `**${formatNumber(result.count)}** documents`;
      if (query) text += ` matching "${query}"`;
      text += ` in ${index}`;

      return { content: [{ type: "text", text }] };
    },
  );

  server.tool(
    "multi_count",
    "Count multiple phrases in one call using msearch for efficiency",
    {
      index: z.string().describe("Index to search"),
      phrases: z.array(z.string()).max(50).describe("Phrases to count (max 50)"),
      field: z.string().default("text").describe("Field to match"),
      co_occur_query: z.string().optional().describe("Additional match query for co-occurrence"),
      co_occur_field: z.string().default("text").describe("Field for co-occurrence query"),
      filters: z.array(filterSchema).default([]).describe("Array of {field, op, value} filters"),
    },
    async ({ index, phrases, field, co_occur_query, co_occur_field, filters }) => {
      const operations: object[] = [];

      for (const phrase of phrases) {
        operations.push({ index });

        const mustClauses: object[] = [
          { match_phrase: { [field]: phrase } },
        ];

        if (co_occur_query) {
          mustClauses.push({ match: { [co_occur_field]: co_occur_query } });
        }

        const filterClauses = (filters as Filter[]).map((f) => {
          switch (f.op) {
            case "eq": return { term: { [f.field]: f.value } };
            case "gt": return { range: { [f.field]: { gt: f.value } } };
            case "gte": return { range: { [f.field]: { gte: f.value } } };
            case "lt": return { range: { [f.field]: { lt: f.value } } };
            case "lte": return { range: { [f.field]: { lte: f.value } } };
            case "exists": return { exists: { field: f.field } };
            case "not": return { bool: { must_not: [{ term: { [f.field]: f.value } }] } };
            default: return {};
          }
        });

        const query: Record<string, unknown> = {
          bool: {
            must: mustClauses,
            ...(filterClauses.length > 0 ? { filter: filterClauses } : {}),
          },
        };

        operations.push({ size: 0, query, track_total_hits: true });
      }

      const result = await esClient.msearch({ body: operations });

      const counts: [string, number][] = phrases.map((phrase, i) => {
        const response = result.responses[i];
        if ("error" in response) return [phrase, -1];
        const total = response.hits.total;
        const count = typeof total === "number" ? total : (total as { value: number }).value;
        return [phrase, count];
      });

      counts.sort((a, b) => b[1] - a[1]);

      let header = `**Phrase counts in ${index}**`;
      if (co_occur_query) header += ` (co-occurring with "${co_occur_query}")`;
      header += `\n\n`;

      const table = formatTable(
        ["Phrase", "Count"],
        counts.map(([phrase, count]) => [phrase, count === -1 ? "error" : count]),
      );

      return { content: [{ type: "text", text: header + table }] };
    },
  );
}
