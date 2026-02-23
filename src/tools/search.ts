import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { esClient } from "../client.ts";
import {
  buildQuery,
  buildFilters,
  type Filter,
  type QueryMode,
} from "../utils/query-builder.ts";
import { formatSearchResults, autoSourceExcludes } from "../utils/formatter.ts";
import { embed } from "../embedding.ts";

const RRF_K = 60;

const filterSchema = z.object({
  field: z.string(),
  op: z.enum(["eq", "gt", "gte", "lt", "lte", "exists", "not"]),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export function registerSearchTool(server: McpServer) {
  server.tool(
    "search",
    "Search Elasticsearch with keyword, semantic (vector), or hybrid mode",
    {
      index: z.string().describe("Index to search"),
      query: z.string().describe("Search text"),
      search_mode: z
        .enum(["keyword", "semantic", "hybrid"])
        .default("keyword")
        .describe(
          "Search mode: keyword (BM25), semantic (kNN vectors), or hybrid (RRF fusion of both)",
        ),
      query_mode: z
        .enum(["match", "match_phrase", "multi_match", "query_string"])
        .default("match")
        .describe("Query mode for keyword search"),
      field: z
        .string()
        .default("text")
        .describe("Field to search (comma-separated for multi_match)"),
      embedding_field: z
        .string()
        .default("text_embedding")
        .describe("Dense vector field for semantic search"),
      filters: z
        .array(filterSchema)
        .default([])
        .describe("Array of {field, op, value} filters"),
      must_not: z
        .string()
        .optional()
        .describe("Text to exclude via must_not match"),
      size: z
        .number()
        .min(1)
        .max(50)
        .default(5)
        .describe("Results per page (max 50)"),
      from: z.number().min(0).default(0).describe("Pagination offset"),
      sort: z.string().optional().describe("Sort field (prefix - for desc)"),
      highlight: z.boolean().default(true).describe("Enable highlighting"),
      highlight_size: z
        .number()
        .default(300)
        .describe("Highlight fragment size in chars"),
      highlight_count: z
        .number()
        .default(2)
        .describe("Number of highlight fragments"),
      source_fields: z
        .array(z.string())
        .optional()
        .describe("Fields to return"),
      min_score: z.number().optional().describe("Minimum relevance score"),
    },
    async (params) => {
      const {
        index,
        query,
        search_mode,
        query_mode,
        field,
        embedding_field,
        filters,
        must_not,
        size,
        from: offset,
        sort,
        highlight,
        highlight_size,
        highlight_count,
        source_fields,
        min_score,
      } = params;

      if (search_mode === "keyword") {
        return keywordSearch(params);
      }

      if (search_mode === "semantic") {
        return semanticSearch(
          index,
          query,
          embedding_field,
          filters as Filter[],
          size,
          offset,
          source_fields,
        );
      }

      // hybrid: run keyword + semantic, fuse with RRF
      return hybridSearch(
        index,
        query,
        query_mode as QueryMode,
        field,
        embedding_field,
        filters as Filter[],
        must_not,
        size,
        offset,
        source_fields,
        highlight,
        highlight_size,
        highlight_count,
      );
    },
  );
}

async function keywordSearch(params: Record<string, unknown>) {
  const {
    index,
    query,
    query_mode,
    field,
    filters,
    must_not,
    size,
    from: offset,
    sort,
    highlight,
    highlight_size,
    highlight_count,
    source_fields,
    min_score,
  } = params as {
    index: string;
    query: string;
    query_mode: string;
    field: string;
    filters: Filter[];
    must_not?: string;
    size: number;
    from: number;
    sort?: string;
    highlight: boolean;
    highlight_size: number;
    highlight_count: number;
    source_fields?: string[];
    min_score?: number;
  };

  const esQuery = buildQuery(
    query,
    query_mode as QueryMode,
    field,
    filters,
    must_not,
    field,
  );

  const searchBody: Record<string, unknown> = {
    size,
    from: offset,
    track_total_hits: true,
  };

  if (esQuery) searchBody.query = esQuery;
  if (min_score !== undefined) searchBody.min_score = min_score;

  if (sort) {
    const desc = sort.startsWith("-");
    const sortField = desc ? sort.slice(1) : sort;
    searchBody.sort = [{ [sortField]: { order: desc ? "desc" : "asc" } }];
  }

  if (highlight) {
    const highlightFields: Record<string, object> = {};
    const searchFields = field.split(",").map((f) => f.trim());
    for (const f of searchFields) {
      highlightFields[f] = {};
    }
    searchBody.highlight = {
      fields: highlightFields,
      fragment_size: highlight_size,
      number_of_fragments: highlight_count,
      pre_tags: ["<em>"],
      post_tags: ["</em>"],
    };
  }

  const sourceExcludes = autoSourceExcludes(source_fields);
  if (source_fields && source_fields.length > 0) {
    searchBody._source = source_fields;
  } else if (sourceExcludes) {
    searchBody._source = { excludes: sourceExcludes };
  }

  const result = await esClient.search({
    index: index as string,
    body: searchBody,
  });

  const hits = (result.hits.hits || []) as Array<{
    _id: string;
    _score: number | null;
    _source?: Record<string, unknown>;
    highlight?: Record<string, string[]>;
  }>;
  const total = result.hits.total as
    | { value: number; relation: string }
    | number;

  return {
    content: [
      {
        type: "text" as const,
        text: formatSearchResults(hits, total, result.took),
      },
    ],
  };
}

async function semanticSearch(
  index: string,
  query: string,
  embeddingField: string,
  filters: Filter[],
  size: number,
  offset: number,
  sourceFields?: string[],
) {
  const queryVec = await embed(query);
  const filterClauses = buildFilters(filters);

  const knn: Record<string, unknown> = {
    field: embeddingField,
    query_vector: queryVec,
    k: size + offset,
    num_candidates: Math.max((size + offset) * 10, 100),
  };

  if (filterClauses.length > 0) {
    knn.filter = { bool: { must: filterClauses } };
  }

  const searchBody: Record<string, unknown> = {
    knn,
    size: size + offset,
  };

  const sourceExcludes = autoSourceExcludes(sourceFields);
  if (sourceFields && sourceFields.length > 0) {
    searchBody._source = sourceFields;
  } else if (sourceExcludes) {
    searchBody._source = { excludes: sourceExcludes };
  }

  const result = await esClient.search({ index, body: searchBody });

  // Manually handle pagination for kNN (no native `from` support)
  const allHits = (result.hits.hits || []) as Array<{
    _id: string;
    _score: number | null;
    _source?: Record<string, unknown>;
    highlight?: Record<string, string[]>;
  }>;
  const hits = allHits.slice(offset, offset + size);
  const total = result.hits.total as
    | { value: number; relation: string }
    | number;

  return {
    content: [
      {
        type: "text" as const,
        text: `[semantic] ${formatSearchResults(hits, total, result.took)}`,
      },
    ],
  };
}

async function hybridSearch(
  index: string,
  query: string,
  queryMode: QueryMode,
  field: string,
  embeddingField: string,
  filters: Filter[],
  mustNot: string | undefined,
  size: number,
  offset: number,
  sourceFields?: string[],
  highlight?: boolean,
  highlightSize?: number,
  highlightCount?: number,
) {
  const fetchSize = Math.max(size * 3, 60);

  // Run keyword + semantic in parallel
  const [kwResult, semResult] = await Promise.all([
    (async () => {
      const esQuery = buildQuery(
        query,
        queryMode,
        field,
        filters,
        mustNot,
        field,
      );
      const searchBody: Record<string, unknown> = {
        size: fetchSize,
        track_total_hits: true,
      };
      if (esQuery) searchBody.query = esQuery;
      const sourceExcludes = autoSourceExcludes(sourceFields);
      if (sourceFields && sourceFields.length > 0) {
        searchBody._source = sourceFields;
      } else if (sourceExcludes) {
        searchBody._source = { excludes: sourceExcludes };
      }
      if (highlight) {
        const highlightFields: Record<string, object> = {};
        for (const f of field.split(",").map((s) => s.trim()))
          highlightFields[f] = {};
        searchBody.highlight = {
          fields: highlightFields,
          fragment_size: highlightSize || 300,
          number_of_fragments: highlightCount || 2,
          pre_tags: ["<em>"],
          post_tags: ["</em>"],
        };
      }
      return esClient.search({ index, body: searchBody });
    })(),
    (async () => {
      const queryVec = await embed(query);
      const filterClauses = buildFilters(filters);
      const knn: Record<string, unknown> = {
        field: embeddingField,
        query_vector: queryVec,
        k: fetchSize,
        num_candidates: Math.max(fetchSize * 10, 100),
      };
      if (filterClauses.length > 0) {
        knn.filter = { bool: { must: filterClauses } };
      }
      const searchBody: Record<string, unknown> = {
        knn,
        size: fetchSize,
      };
      const sourceExcludes = autoSourceExcludes(sourceFields);
      if (sourceFields && sourceFields.length > 0) {
        searchBody._source = sourceFields;
      } else if (sourceExcludes) {
        searchBody._source = { excludes: sourceExcludes };
      }
      return esClient.search({ index, body: searchBody });
    })(),
  ]);

  // RRF fusion
  type Hit = {
    _id: string;
    _score: number | null;
    _source?: Record<string, unknown>;
    highlight?: Record<string, string[]>;
  };
  const scores = new Map<string, number>();
  const docs = new Map<string, Hit>();

  for (const [resp, label] of [
    [kwResult, "kw"],
    [semResult, "sem"],
  ] as const) {
    const hits = (resp.hits.hits || []) as Hit[];
    for (let rank = 0; rank < hits.length; rank++) {
      const hit = hits[rank];
      const id = hit._id;
      scores.set(id, (scores.get(id) || 0) + 1.0 / (RRF_K + rank + 1));
      // Prefer keyword hit for highlights
      if (!docs.has(id) || label === "kw") {
        docs.set(id, hit);
      }
    }
  }

  // Sort by RRF score, paginate
  const ranked = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(offset, offset + size);

  const hits: Hit[] = ranked.map(([id, score]) => {
    const doc = docs.get(id)!;
    return { ...doc, _score: score };
  });

  const kwTotal = kwResult.hits.total as
    | { value: number; relation: string }
    | number;
  const totalCount = typeof kwTotal === "number" ? kwTotal : kwTotal.value;
  const took = kwResult.took + semResult.took;

  return {
    content: [
      {
        type: "text" as const,
        text: `[hybrid] ${formatSearchResults(hits, totalCount, took)}`,
      },
    ],
  };
}
