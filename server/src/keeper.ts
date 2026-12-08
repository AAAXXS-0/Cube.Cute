import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { checkRefs, requireNode } from "./db.ts";
import { fixture } from "./fixtures.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { KeeperInput, Ref, RelatedDraft, RelatedSuggestion } from "./model.ts";
import type { RouteDecision } from "./route-proposals.ts";
import { jsonTeachingProvider } from "./teaching-http.ts";

export type KeeperProvider = (request: KeeperInput) => Promise<unknown>;

export const mockKeeper: KeeperProvider = async (request) => {
  const match = request.matches[0];
  if (!match) return { related: [] };
  const sample = fixture.keeper_case;
  const known = match.body_md === sample.prior_record.body_md &&
    request.target_node.objectives.some(({ id }) => id === "obj_ttl_sources");
  return { related: [{
    target_node_ref: request.target_node_ref,
    source_ref: versionRef("record", match),
    relation_kind: known ? sample.related.relation_kind : "related",
    reason_md: known ? sample.related.reason_md : "（本地联调）这条旧记录含本次问题中的术语，可以打开原文对照。",
  }] };
};

export function createKeeperProvider(env: NodeJS.ProcessEnv): KeeperProvider {
  const endpoint = env.KEEPER_PROVIDER_URL;
  return endpoint ? jsonTeachingProvider<KeeperInput>(endpoint, env.KEEPER_PROVIDER_AUTH_VALUE, "Keeper") : mockKeeper;
}

export function parseKeeperSuggestions(input: KeeperInput, raw: unknown): RelatedDraft[] {
  if (!isObject(raw) || !Array.isArray(raw.related) || raw.related.length > 8) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Keeper 关联提示结构不合法");
  }
  const allowed = new Set(input.matches.map((record) => canonicalJson(versionRef("record", record))));
  const target = canonicalJson(input.target_node_ref);
  const related = new Map<string, RelatedDraft>();
  for (const entry of raw.related) {
    if (!isObject(entry) || canonicalJson(entry.target_node_ref) !== target ||
      !allowed.has(canonicalJson(entry.source_ref)) || !hasText(entry.reason_md) || entry.reason_md.length > 4_000 ||
      !["prerequisite", "shared_concept", "analogy", "related"].includes(String(entry.relation_kind))) {
      throw new ApiError(502, "WORKFLOW_INVALID", "Keeper 提示没有对应本次焦点或已登记的记录版本");
    }
    const source = entry.source_ref as Ref;
    const relationKind = entry.relation_kind as RelatedDraft["relation_kind"];
    const key = canonicalJson([source, entry.relation_kind]);
    related.set(key, {
      target_node_ref: input.target_node_ref, source_ref: source,
      relation_kind: relationKind, reason_md: entry.reason_md,
    });
  }
  return [...related.values()];
}

export async function saveRelated(client: PoolClient, learner: string, input: KeeperInput, drafts: RelatedDraft[]) {
  const ids: string[] = [];
  for (const draft of drafts) {
    await checkRefs(client, learner, [draft.target_node_ref, draft.source_ref]);
    const document: RelatedSuggestion = { ...draft, id: randomUUID(), status: "suggested" };
    await client.query(
      `INSERT INTO keeper_suggestions (
         learner_id, graph_id, node_id, id, teacher_job_id, document, focus_at_creation, task_snapshot
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [learner, input.target_node.graph_id, input.target_node.id, document.id, input.teacher_job_id, document,
        input.focus, {
          target_node_ref: input.target_node_ref,
          question_ref: versionRef("record", input.question),
          teacher_job_id: input.teacher_job_id,
          match_refs: input.matches.map((record) => versionRef("record", record)),
        }],
    );
    ids.push(document.id);
  }
  return { suggestion_ids: ids };
}

export async function readRelated(client: PoolClient, learner: string, nodeId: string, after?: string) {
  await requireNode(client, learner, nodeId);
  if (after && !Number.isFinite(Date.parse(after))) throw new ApiError(422, "INVALID_INPUT", "无效的关联提示时间");
  const { rows } = await client.query<{ document: RelatedSuggestion; updated_at: string }>(
    `SELECT suggestion.document,
       to_char(suggestion.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM keeper_suggestions suggestion
     JOIN jobs teacher ON teacher.id = suggestion.teacher_job_id AND teacher.learner_id = suggestion.learner_id
     WHERE suggestion.learner_id = $1 AND suggestion.node_id = $2
       AND ($3::timestamptz IS NULL OR suggestion.updated_at > $3)
       AND (suggestion.document->>'status' <> 'suggested' OR
         NOT COALESCE(teacher.result->'used_refs' @> jsonb_build_array(suggestion.document->'source_ref'), false))
     ORDER BY suggestion.updated_at DESC, suggestion.id DESC LIMIT 100`,
    [learner, nodeId, after ?? null],
  );
  const seen = new Set<string>();
  const related = rows.flatMap(({ document, updated_at }) => {
    const key = canonicalJson([document.target_node_ref, document.source_ref, document.relation_kind]);
    if (document.status === "suggested" && seen.has(key)) return [];
    if (document.status === "suggested") seen.add(key);
    return [{
      ...document,
      hint_id: document.id,
      source_refs: [document.source_ref],
      updated_at,
    }];
  });
  return { hints: related, related };
}

export async function relatedForReview(client: PoolClient, learner: string, id: string): Promise<RelatedSuggestion> {
  const { rows } = await client.query<{ document: RelatedSuggestion }>(
    "SELECT document FROM keeper_suggestions WHERE learner_id = $1 AND id = $2",
    [learner, id],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到关联提示");
  if (rows[0].document.status !== "suggested") throw new ApiError(409, "REVISION_CONFLICT", "该关联提示已经处理");
  return rows[0].document;
}

export async function retractRelated(
  client: PoolClient, learner: string, expected: RelatedSuggestion, message: string, answer: Ref,
): Promise<boolean> {
  const retired = { ...expected, status: "retracted", correction_md: message, review_record_ref: answer };
  const result = await client.query(
    `UPDATE keeper_suggestions SET document = $4, updated_at = now()
     WHERE learner_id = $1 AND id = $2 AND document = $3::jsonb AND document->>'status' = 'suggested'`,
    [learner, expected.id, expected, retired],
  );
  return Boolean(result.rowCount);
}

export async function decideRelated(client: PoolClient, learner: string, id: string, decision: RouteDecision) {
  const { rows } = await client.query<{ document: RelatedSuggestion }>(
    "SELECT document FROM keeper_suggestions WHERE learner_id = $1 AND id = $2 FOR UPDATE",
    [learner, id],
  );
  const current = rows[0]?.document;
  if (!current) return undefined;
  if (decision !== "dismiss" || current.status === "retracted") {
    throw new ApiError(409, "REVISION_CONFLICT", "该提示不能执行此操作");
  }
  if (current.status !== "dismissed") {
    await client.query("UPDATE keeper_suggestions SET document = $3, updated_at = now() WHERE learner_id = $1 AND id = $2", [
      learner, id, { ...current, status: "dismissed" },
    ]);
  }
  return { suggestion_id: id, decision, status: "dismissed" };
}
