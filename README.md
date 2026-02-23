# Elasticsearch MCP Server

An MCP (Model Context Protocol) server that gives AI assistants like Claude direct access to Elasticsearch. It supports keyword search (BM25), semantic search (kNN vectors), hybrid search (Reciprocal Rank Fusion), aggregations, document retrieval, and index introspection — all exposed as MCP tools over a Streamable HTTP transport.

Semantic and hybrid search use a local [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) embedding model (384 dimensions) that runs inside the server process — no external embedding API needed.

## Quickstart

### With Docker (recommended)

```bash
docker build -t elasticsearch-mcp .
docker run -e ES_URL=http://host.docker.internal:9200 -p 3100:3100 elasticsearch-mcp
```

The Docker image pre-downloads the embedding model at build time so startup is fast.

### Without Docker

Requires Node.js 22+.

```bash
npm install
npm run build
ES_URL=http://localhost:9200 npm start
```

The embedding model is downloaded on first use and cached locally.

### Connect to Claude Code

Add to your `.mcp.json`:

```json
{
  "mcpServers": {
    "elasticsearch": {
      "type": "streamable-http",
      "url": "http://localhost:3100/mcp"
    }
  }
}
```

## Tools

### `list_indices`
List all Elasticsearch indices with doc counts, storage size, health, and status. Accepts an optional glob pattern to filter index names.

### `get_mapping`
Get field names and types for an index, including dense_vector dimensions.

### `search`
Unified search with three modes:
- **keyword** — BM25 full-text search with query modes: `match`, `match_phrase`, `multi_match`, `query_string`
- **semantic** — kNN vector search on dense_vector fields using the built-in embedding model
- **hybrid** — Runs keyword + semantic in parallel and fuses results with Reciprocal Rank Fusion (k=60)

Supports filters, sorting, pagination, highlighting, field selection, and minimum score thresholds.

### `count`
Count documents matching a query with optional filters.

### `multi_count`
Count multiple phrases in one call using msearch. Useful for co-occurrence analysis — can require an additional term to co-occur with each phrase.

### `get_document`
Retrieve a single document by `_id` or `document_id` field value. Long text fields are truncated by default. Embedding fields are automatically excluded.

### `aggregate`
Run aggregations on an index:
- **terms** — Top values by frequency
- **stats** — min/max/avg/sum/count for numeric fields
- **date_histogram** — Monthly bucketing for date fields
- **top_hits** — Sample documents per bucket
- **cardinality** — Distinct value count
- **filter** — Filtered document count

Supports sub-aggregations for nested analysis (e.g., terms + stats).

## Configuration

| Variable | Default | Description |
|---|---|---|
| `ES_URL` | `http://localhost:9200` | Elasticsearch URL |
| `ES_API_KEY` | — | API key for Elasticsearch authentication (optional) |
| `PORT` | `3100` | HTTP port the server listens on |
| `TRANSFORMERS_CACHE` | (system default) | Directory to cache the embedding model |

## Endpoints

| Path | Method | Description |
|---|---|---|
| `/mcp` | `POST` | MCP protocol (Streamable HTTP transport) |
| `/health` | `GET` | Health check (returns `ok`) |
