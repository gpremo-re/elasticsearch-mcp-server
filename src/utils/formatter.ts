const EMBEDDING_PATTERN = /(_embedding|_vector)$/;

export function excludeEmbeddingFields(source: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!EMBEDDING_PATTERN.test(key)) {
      result[key] = value;
    }
  }
  return result;
}

export function autoSourceExcludes(fields?: string[]): string[] | undefined {
  if (fields && fields.length > 0) return undefined;
  return ["*_embedding", "*_vector"];
}

export function stripHighlightTags(text: string): string {
  return text.replace(/<\/?em>/g, "**");
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function truncateText(text: string, maxLength: number): { text: string; truncated: boolean } {
  if (maxLength <= 0 || text.length <= maxLength) {
    return { text, truncated: false };
  }
  return {
    text: text.slice(0, maxLength) + `\n[...truncated at ${formatNumber(maxLength)} chars, total ${formatNumber(text.length)}]`,
    truncated: true,
  };
}

interface SearchHit {
  _id: string;
  _score: number | null;
  _source?: Record<string, unknown>;
  highlight?: Record<string, string[]>;
}

export function formatSearchResults(
  hits: SearchHit[],
  total: number | { value: number; relation: string },
  took: number,
): string {
  const totalCount = typeof total === "number" ? total : total.value;
  const relation = typeof total === "object" ? total.relation : "eq";
  const prefix = relation === "gte" ? "≥" : "";

  const lines: string[] = [];
  lines.push(`**${prefix}${formatNumber(totalCount)} results** (${took}ms)\n`);

  if (hits.length === 0) {
    lines.push("No results found.");
    return lines.join("\n");
  }

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const source = hit._source ? excludeEmbeddingFields(hit._source) : {};
    const filename = source.filename || source.document_id || hit._id;
    const score = hit._score !== null ? ` (score: ${hit._score.toFixed(2)})` : "";

    lines.push(`---\n### ${i + 1}. ${filename}${score}`);
    lines.push(`**ID**: ${hit._id}`);

    for (const [key, value] of Object.entries(source)) {
      if (key === "text" || key === "filename" || key === "document_id") continue;
      if (typeof value === "string" && value.length > 200) continue;
      lines.push(`**${key}**: ${value}`);
    }

    if (hit.highlight) {
      lines.push("");
      for (const [field, fragments] of Object.entries(hit.highlight)) {
        lines.push(`**${field} highlights**:`);
        for (const frag of fragments) {
          lines.push(`> ...${stripHighlightTags(frag)}...`);
        }
      }
    }

    const text = source.text;
    if (text && typeof text === "string" && !hit.highlight) {
      const preview = text.slice(0, 300);
      lines.push(`\n> ${preview}${text.length > 300 ? "..." : ""}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

export function formatTable(headers: string[], rows: (string | number)[][]): string {
  const colWidths = headers.map((h, i) => {
    const maxDataWidth = rows.reduce((max, row) => Math.max(max, String(row[i] ?? "").length), 0);
    return Math.max(h.length, maxDataWidth);
  });

  const headerLine = headers.map((h, i) => h.padEnd(colWidths[i])).join(" | ");
  const separator = colWidths.map((w) => "-".repeat(w)).join("-|-");
  const dataLines = rows.map((row) =>
    row.map((cell, i) => {
      const s = String(cell ?? "");
      return typeof cell === "number" ? s.padStart(colWidths[i]) : s.padEnd(colWidths[i]);
    }).join(" | "),
  );

  return [headerLine, separator, ...dataLines].join("\n");
}

export function formatAggResults(
  aggName: string,
  aggResult: Record<string, unknown>,
  aggType: string,
): string {
  const lines: string[] = [];

  if (aggType === "terms") {
    const buckets = (aggResult.buckets || []) as Array<{
      key: string;
      doc_count: number;
      [k: string]: unknown;
    }>;

    const headers = ["Value", "Count"];
    const hasSubAgg = buckets.length > 0 && Object.keys(buckets[0]).some(
      (k) => k !== "key" && k !== "doc_count" && k !== "key_as_string",
    );

    if (hasSubAgg) {
      const subKey = Object.keys(buckets[0]).find(
        (k) => k !== "key" && k !== "doc_count" && k !== "key_as_string",
      )!;
      const subResult = buckets[0][subKey] as Record<string, unknown>;
      const subHeaders = Object.keys(subResult).filter((k) => typeof subResult[k] === "number");
      headers.push(...subHeaders.map((h) => `${subKey}.${h}`));

      const rows = buckets.map((b) => {
        const sub = b[subKey] as Record<string, unknown>;
        return [
          b.key_as_string || String(b.key),
          b.doc_count,
          ...subHeaders.map((h) => {
            const val = sub[h] as number;
            return typeof val === "number" ? Math.round(val * 100) / 100 : val;
          }),
        ] as (string | number)[];
      });
      lines.push(formatTable(headers, rows));
    } else {
      const rows = buckets.map((b) => [b.key_as_string || String(b.key), b.doc_count] as (string | number)[]);
      lines.push(formatTable(headers, rows));
    }

    const sumOther = (aggResult as { sum_other_doc_count?: number }).sum_other_doc_count;
    if (sumOther && sumOther > 0) {
      lines.push(`\n(${formatNumber(sumOther)} more in other buckets)`);
    }
  } else if (aggType === "stats") {
    const stats = aggResult as Record<string, number>;
    lines.push(formatTable(
      ["Metric", "Value"],
      Object.entries(stats).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 100) / 100 : v]),
    ));
  } else if (aggType === "date_histogram") {
    const buckets = (aggResult.buckets || []) as Array<{
      key_as_string: string;
      doc_count: number;
    }>;
    const rows = buckets
      .filter((b) => b.doc_count > 0)
      .map((b) => [b.key_as_string, b.doc_count] as (string | number)[]);
    lines.push(formatTable(["Date", "Count"], rows));
  } else if (aggType === "cardinality") {
    const value = (aggResult as { value: number }).value;
    lines.push(`Cardinality of ${aggName}: **${formatNumber(value)}**`);
  } else if (aggType === "top_hits") {
    const topHits = ((aggResult as { hits?: { hits?: unknown[] } }).hits?.hits || []) as SearchHit[];
    lines.push(formatSearchResults(topHits, topHits.length, 0));
  } else if (aggType === "filter") {
    const docCount = (aggResult as { doc_count: number }).doc_count;
    lines.push(`Filter match count: **${formatNumber(docCount)}**`);
  } else {
    lines.push(JSON.stringify(aggResult, null, 2));
  }

  return lines.join("\n");
}
