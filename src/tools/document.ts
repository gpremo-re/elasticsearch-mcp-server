import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { esClient } from "../client.ts";
import { excludeEmbeddingFields, truncateText, formatNumber, autoSourceExcludes } from "../utils/formatter.ts";

export function registerDocumentTool(server: McpServer) {
  server.tool(
    "get_document",
    "Retrieve a single document by ID or document_id field value",
    {
      index: z.string().describe("Index to search"),
      id: z.string().describe("Document _id or document_id field value"),
      source_fields: z.array(z.string()).optional().describe("Fields to return"),
      max_text_length: z.number().default(5000).describe("Truncate text fields beyond this (0 = no limit)"),
    },
    async ({ index, id, source_fields, max_text_length }) => {
      let doc: Record<string, unknown> | null = null;
      let docId = id;

      // Try direct ID lookup first
      try {
        const sourceExcludes = autoSourceExcludes(source_fields);
        const result = await esClient.get({
          index,
          id,
          _source_excludes: sourceExcludes ?? undefined,
          _source_includes: source_fields && source_fields.length > 0 ? source_fields : undefined,
        });
        doc = result._source as Record<string, unknown>;
        docId = result._id as string;
      } catch {
        // Not found by _id, try searching by document_id field
        const sourceExcludes = autoSourceExcludes(source_fields);
        const searchBody: Record<string, unknown> = {
          size: 1,
          query: { term: { document_id: id } },
        };
        if (source_fields && source_fields.length > 0) {
          searchBody._source = source_fields;
        } else if (sourceExcludes) {
          searchBody._source = { excludes: sourceExcludes };
        }

        const result = await esClient.search({ index, body: searchBody });
        const hits = result.hits.hits;
        if (hits && hits.length > 0) {
          doc = hits[0]._source as Record<string, unknown>;
          docId = hits[0]._id as string;
        }
      }

      if (!doc) {
        return { content: [{ type: "text", text: `Document '${id}' not found in ${index}.` }] };
      }

      const cleaned = excludeEmbeddingFields(doc);
      const lines: string[] = [];
      lines.push(`**Document: ${docId}**\n`);

      for (const [key, value] of Object.entries(cleaned)) {
        if (typeof value === "string" && value.length > 200 && key !== "text") {
          const { text: truncated } = truncateText(value, max_text_length);
          lines.push(`**${key}**: ${truncated}`);
        } else if (key === "text" && typeof value === "string") {
          // Handle text field last
          continue;
        } else {
          lines.push(`**${key}**: ${value}`);
        }
      }

      // Text field at the end
      if (cleaned.text && typeof cleaned.text === "string") {
        const { text: truncated, truncated: wasTruncated } = truncateText(
          cleaned.text as string,
          max_text_length,
        );
        lines.push(`\n**text** (${formatNumber((cleaned.text as string).length)} chars${wasTruncated ? ", truncated" : ""}):`);
        lines.push(truncated);
      }

      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  );
}
