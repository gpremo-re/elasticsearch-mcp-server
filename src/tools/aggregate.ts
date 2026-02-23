import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { esClient } from "../client.ts";
import { buildQuery, type Filter, type QueryMode } from "../utils/query-builder.ts";
import { formatAggResults, autoSourceExcludes } from "../utils/formatter.ts";

const filterSchema = z.object({
  field: z.string(),
  op: z.enum(["eq", "gt", "gte", "lt", "lte", "exists", "not"]),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export function registerAggregateTool(server: McpServer) {
  server.tool(
    "aggregate",
    "Run aggregations (terms, stats, date_histogram, top_hits, cardinality, filter) on an index",
    {
      index: z.string().describe("Index to search"),
      agg_type: z.enum(["terms", "stats", "date_histogram", "top_hits", "cardinality", "filter"]).describe("Aggregation type"),
      agg_field: z.string().describe("Field to aggregate on"),
      query: z.string().optional().describe("Optional filter query"),
      query_mode: z.enum(["match", "match_phrase", "multi_match", "query_string"]).default("match").describe("Query mode for filter"),
      field: z.string().default("text").describe("Field for query"),
      filters: z.array(filterSchema).default([]).describe("Array of {field, op, value} filters"),
      size: z.number().default(10).describe("Number of buckets (terms) or hits (top_hits)"),
      sort: z.string().optional().describe("Sort field for top_hits (prefix - for desc)"),
      source_fields: z.array(z.string()).optional().describe("Fields for top_hits results"),
      sub_agg_type: z.enum(["terms", "stats", "date_histogram", "top_hits", "cardinality"]).optional().describe("Sub-aggregation type"),
      sub_agg_field: z.string().optional().describe("Field for sub-aggregation"),
    },
    async (params) => {
      const {
        index, agg_type, agg_field, query, query_mode, field,
        filters, size, sort, source_fields, sub_agg_type, sub_agg_field,
      } = params;

      const esQuery = buildQuery(query, query_mode as QueryMode, field, filters as Filter[]);

      const aggName = "result";
      let aggDef: Record<string, unknown>;

      switch (agg_type) {
        case "terms":
          aggDef = { terms: { field: agg_field, size } };
          break;
        case "stats":
          aggDef = { stats: { field: agg_field } };
          break;
        case "date_histogram":
          aggDef = {
            date_histogram: {
              field: agg_field,
              calendar_interval: "month",
            },
          };
          break;
        case "top_hits": {
          const topHitsConfig: Record<string, unknown> = { size };
          if (sort) {
            const desc = sort.startsWith("-");
            const sortField = desc ? sort.slice(1) : sort;
            topHitsConfig.sort = [{ [sortField]: { order: desc ? "desc" : "asc" } }];
          }
          const sourceExcludes = autoSourceExcludes(source_fields);
          if (source_fields && source_fields.length > 0) {
            topHitsConfig._source = source_fields;
          } else if (sourceExcludes) {
            topHitsConfig._source = { excludes: sourceExcludes };
          }
          aggDef = { top_hits: topHitsConfig };
          break;
        }
        case "cardinality":
          aggDef = { cardinality: { field: agg_field } };
          break;
        case "filter":
          aggDef = { filter: { match: { [agg_field]: query || "" } } };
          break;
        default:
          return { content: [{ type: "text", text: `Unknown aggregation type: ${agg_type}` }] };
      }

      // Add sub-aggregation
      if (sub_agg_type && sub_agg_field) {
        let subAggDef: Record<string, unknown>;
        switch (sub_agg_type) {
          case "terms":
            subAggDef = { terms: { field: sub_agg_field, size: 10 } };
            break;
          case "stats":
            subAggDef = { stats: { field: sub_agg_field } };
            break;
          case "date_histogram":
            subAggDef = { date_histogram: { field: sub_agg_field, calendar_interval: "month" } };
            break;
          case "top_hits":
            subAggDef = { top_hits: { size: 3 } };
            break;
          case "cardinality":
            subAggDef = { cardinality: { field: sub_agg_field } };
            break;
          default:
            subAggDef = {};
        }
        (aggDef as Record<string, unknown>).aggs = { sub_result: subAggDef };
      }

      const searchBody: Record<string, unknown> = {
        size: 0,
        aggs: { [aggName]: aggDef },
      };

      if (esQuery) searchBody.query = esQuery;

      const result = await esClient.search({ index, body: searchBody });

      const aggResult = (result.aggregations as Record<string, Record<string, unknown>>)?.[aggName];
      if (!aggResult) {
        return { content: [{ type: "text", text: "No aggregation results." }] };
      }

      const text = formatAggResults(aggName, aggResult, agg_type);

      return { content: [{ type: "text", text }] };
    },
  );
}
