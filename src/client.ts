import { Client } from "@elastic/elasticsearch";

const esUrl = process.env.ES_URL || "http://localhost:9200";
const esApiKey = process.env.ES_API_KEY;

const clientOptions: ConstructorParameters<typeof Client>[0] = {
  node: esUrl,
};

if (esApiKey) {
  clientOptions.auth = { apiKey: esApiKey };
}

export const esClient = new Client(clientOptions);
