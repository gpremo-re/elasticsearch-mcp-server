export interface Filter {
  field: string;
  op: "eq" | "gt" | "gte" | "lt" | "lte" | "exists" | "not";
  value?: string | number | boolean;
}

export type QueryMode = "match" | "match_phrase" | "multi_match" | "query_string";

function buildFilterClause(f: Filter): object {
  switch (f.op) {
    case "eq":
      return { term: { [f.field]: f.value } };
    case "gt":
      return { range: { [f.field]: { gt: f.value } } };
    case "gte":
      return { range: { [f.field]: { gte: f.value } } };
    case "lt":
      return { range: { [f.field]: { lt: f.value } } };
    case "lte":
      return { range: { [f.field]: { lte: f.value } } };
    case "exists":
      return { exists: { field: f.field } };
    case "not":
      return { bool: { must_not: [{ term: { [f.field]: f.value } }] } };
    default:
      throw new Error(`Unknown filter op: ${f.op}`);
  }
}

export function buildFilters(filters: Filter[]): object[] {
  return filters.map(buildFilterClause);
}

function buildMatchClause(query: string, queryMode: QueryMode, field: string): object {
  switch (queryMode) {
    case "match":
      return { match: { [field]: query } };
    case "match_phrase":
      return { match_phrase: { [field]: query } };
    case "multi_match": {
      const fields = field.split(",").map((f) => f.trim());
      return { multi_match: { query, fields } };
    }
    case "query_string":
      return {
        query_string: {
          query,
          default_field: field,
          default_operator: "AND",
        },
      };
    default:
      throw new Error(`Unknown query mode: ${queryMode}`);
  }
}

export function buildQuery(
  query: string | undefined,
  queryMode: QueryMode,
  field: string,
  filters: Filter[],
  mustNot?: string,
  mustNotField?: string,
): object | undefined {
  const filterClauses = buildFilters(filters);
  const mustClauses: object[] = [];
  const mustNotClauses: object[] = [];

  if (query) {
    mustClauses.push(buildMatchClause(query, queryMode, field));
  }

  if (mustNot) {
    mustNotClauses.push({ match: { [mustNotField || field]: mustNot } });
  }

  if (mustClauses.length === 0 && filterClauses.length === 0 && mustNotClauses.length === 0) {
    return undefined;
  }

  if (mustClauses.length === 0 && filterClauses.length === 0 && mustNotClauses.length > 0) {
    return { bool: { must_not: mustNotClauses } };
  }

  const bool: Record<string, object[]> = {};
  if (mustClauses.length > 0) bool.must = mustClauses;
  if (filterClauses.length > 0) bool.filter = filterClauses;
  if (mustNotClauses.length > 0) bool.must_not = mustNotClauses;

  return { bool };
}
