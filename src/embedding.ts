import { pipeline, type FeatureExtractionPipeline, env } from "@huggingface/transformers";

const MODEL_ID = "Xenova/all-MiniLM-L6-v2";

// Use local cache dir if set (for Docker pre-download), otherwise default
if (process.env.TRANSFORMERS_CACHE) {
  env.cacheDir = process.env.TRANSFORMERS_CACHE;
}

let extractor: FeatureExtractionPipeline | null = null;

async function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractor) {
    extractor = await pipeline("feature-extraction", MODEL_ID, {
      dtype: "fp32",
    }) as FeatureExtractionPipeline;
  }
  return extractor;
}

export async function embed(text: string): Promise<number[]> {
  const ext = await getExtractor();
  const output = await ext(text, { pooling: "mean", normalize: false, truncation: true });
  return Array.from(output.data as Float32Array);
}

/**
 * Pre-load the model (call at startup to warm the cache).
 */
export async function warmup(): Promise<void> {
  await getExtractor();
}
