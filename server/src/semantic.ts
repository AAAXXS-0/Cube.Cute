import { createHash } from "node:crypto";

const dimensions = 384;

function tokens(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const words = normalized.match(/[\p{L}\p{N}_-]{2,}/gu) ?? [];
  const compact = normalized.replace(/\s+/g, "");
  const grams: string[] = [];
  for (let index = 0; index + 1 < compact.length; index++) grams.push(compact.slice(index, index + 2));
  for (let index = 0; index + 2 < compact.length; index++) grams.push(compact.slice(index, index + 3));
  return [...words, ...grams];
}

export function embed(text: string): number[] {
  const vector = Array.from({ length: dimensions }, () => 0);
  for (const token of tokens(text.slice(0, 20_000))) {
    const digest = createHash("sha1").update(token).digest();
    const index = digest.readUInt16BE(0) % dimensions;
    const sign = digest[2] % 2 === 0 ? 1 : -1;
    vector[index] += sign * (token.length > 2 ? 1.25 : 1);
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm ? vector.map((value) => value / norm) : vector;
}

export function cosine(left: number[], right: number[]): number {
  let value = 0;
  for (let index = 0; index < Math.min(left.length, right.length); index++) value += left[index] * right[index];
  return value;
}

export interface SemanticCandidate {
  id: string;
  text: string;
}

export async function rankSemantically(
  query: string,
  candidates: SemanticCandidate[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ id: string; score: number }[]> {
  if (!candidates.length) return [];
  const endpoint = env.SEMANTIC_SEARCH_URL;
  if (endpoint) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, candidates }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("semantic search provider failed");
    const body = await response.json() as { scores?: unknown[] };
    const scores = body.scores;
    if (!Array.isArray(scores) || scores.length !== candidates.length) {
      throw new Error("semantic search provider returned an invalid score list");
    }
    return candidates.map(({ id }, index) => ({ id, score: Number(scores[index]) || 0 }));
  }
  const queryVector = embed(query);
  return candidates.map(({ id, text }) => ({ id, score: cosine(queryVector, embed(text)) }));
}
