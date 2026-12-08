import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { checkRefs, putVersion, readRef, requireNode } from "./db.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { EvidenceDraft, FeedbackDraft, Independence, Ref, ReviewSnapshot, StudyNode, StudyRecord, TeacherInput } from "./model.ts";
import type { TeacherAnswer } from "./teacher-provider.ts";

export const independenceLevels = ["unaided", "with_reference", "with_hint"] as const;

type FeedbackRecord = StudyRecord & FeedbackDraft;

export function isExpression(record: StudyRecord): boolean {
  return record.state !== "draft" && ["note", "explanation", "exercise"].includes(record.kind);
}

export async function reviewContext(client: PoolClient, learner: string, target: StudyRecord): Promise<{
  review: ReviewSnapshot;
  reference_materials: NonNullable<TeacherInput["reference_materials"]>;
}> {
  if (!isExpression(target)) throw new ApiError(422, "INVALID_INPUT", "核查目标必须是已保存的学习表达");
  if (!target.node_id) throw new ApiError(422, "INVALID_INPUT", "图级记录不能作为核查目标");
  const node = await requireNode(client, learner, target.node_id);
  const { rows } = await client.query<{ document: FeedbackRecord }>(
    `SELECT object.document FROM learning_feedback item
     JOIN object_revisions object ON object.learner_id = item.learner_id AND object.kind = 'record'
       AND object.id = item.id AND object.revision = 1
     JOIN object_revisions original ON original.learner_id = item.learner_id AND original.kind = 'record'
       AND original.id = item.target_record_id AND original.revision = item.target_record_revision
     WHERE item.learner_id = $1 AND item.target_record_id = $2 AND item.target_record_revision < $3
       AND item.resolution IS NULL AND original.document->>'body_md' <> $4
     ORDER BY item.created_at DESC, item.id LIMIT 30`,
    [learner, target.id, target.revision, target.body_md],
  );
  const prior_feedback = rows.map(({ document: item }) => ({
    feedback_ref: versionRef("record", item),
    target_record_ref: item.target_record_ref,
    category: item.category, severity: item.severity, anchor_quote: item.anchor_quote,
    hint_md: item.hint_md, explanation_md: item.explanation_md, refs: item.refs,
  }));
  const sources = new Map([
    ...target.refs, ...node.source_refs,
  ].map((ref) => [canonicalJson(ref), ref]));
  const reference_materials: NonNullable<TeacherInput["reference_materials"]> = [];
  const assessment_targets: ReviewSnapshot["assessment_targets"] = [];
  let assistance = independenceLevels.indexOf(target.independence ?? "unaided");
  const earlier = target.kind === "exercise" ? await client.query<{ checked: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM expression_checks
         WHERE learner_id = $1 AND record_id = $2 AND record_revision < $3)
       OR EXISTS (SELECT 1 FROM learning_feedback
         WHERE learner_id = $1 AND target_record_id = $2 AND target_record_revision < $3)
       OR EXISTS (SELECT 1 FROM learning_evidence
         WHERE learner_id = $1 AND record_id = $2 AND record_revision < $3) AS checked`,
    [learner, target.id, target.revision],
  ) : undefined;
  for (const [key, ref] of sources) {
    const document = await readRef(client, learner, ref);
    reference_materials.push({ ref, document });
    if (target.kind !== "exercise" || !target.refs.some((entry) => canonicalJson(entry) === key)) continue;
    if (ref.kind === "node" && ref.locator?.activity_id) {
      const activityNode = document as StudyNode;
      const activity = activityNode.activities.find(({ id }) => id === ref.locator?.activity_id);
      const objectiveIds = activity?.objective_ids?.filter((id) => activityNode.objectives.some((entry) => entry.id === id));
      if (objectiveIds?.length && target.body_md.trim() && !earlier?.rows[0]?.checked) {
        assessment_targets.push({ target_node_ref: versionRef("node", activityNode), objective_ids: objectiveIds });
      }
    } else {
      const hint = ref.kind === "record" && ["feedback", "answer"].includes((document as StudyRecord).kind);
      assistance = Math.max(assistance, hint ? 2 : 1);
    }
  }
  return {
    review: { target, node, prior_feedback, assessment_targets, independence: independenceLevels[assistance] },
    reference_materials,
  };
}

async function saveEvidence(client: PoolClient, learner: string, target: StudyRecord, item: EvidenceDraft) {
  const forNode = await readRef(client, learner, item.target_node_ref) as StudyNode;
  const id = randomUUID();
  const document = { id, ...item };
  const values = [
    learner, forNode.id, forNode.revision, item.objective_id, target.id, target.revision,
  ];
  const result = await client.query(
    `INSERT INTO learning_evidence (
       learner_id, target_node_id, target_node_revision, objective_id, record_id, record_revision,
       id, graph_id, record_node_id, document
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (learner_id, target_node_id, target_node_revision, objective_id, record_id, record_revision) DO NOTHING`,
    [...values, id, forNode.graph_id, target.node_id, document],
  );
  if (result.rowCount) return id;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM learning_evidence WHERE learner_id = $1 AND target_node_id = $2 AND target_node_revision = $3
       AND objective_id = $4 AND record_id = $5 AND record_revision = $6`,
    values,
  );
  return rows[0].id;
}

export async function publishFeedback(
  client: PoolClient, learner: string, input: TeacherInput, output: TeacherAnswer,
) {
  const feedback_refs: Ref[] = [];
  const evidence_ids: string[] = [];
  const resolved_feedback_refs: Ref[] = [];
  const target = input.review?.target;
  if (!target) return { feedback_refs, evidence_ids, resolved_feedback_refs };
  const targetRef = versionRef("record", target);
  await checkRefs(client, learner, [targetRef]);
  for (const item of output.feedback) {
    const feedback: FeedbackRecord = {
      ...item, id: randomUUID(), revision: 1, graph_id: target.graph_id, node_id: target.node_id, kind: "feedback",
      body_md: [item.hint_md, item.explanation_md].filter(Boolean).join("\n\n"),
      refs: [...new Map([targetRef, ...item.refs].map((ref) => [canonicalJson(ref), ref])).values()],
      created_at: new Date().toISOString(),
    };
    await checkRefs(client, learner, item.refs);
    await putVersion(client, learner, feedback.graph_id, "record", feedback, feedback.node_id);
    await client.query(
      `INSERT INTO learning_feedback (learner_id, graph_id, node_id, id, target_record_id, target_record_revision)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [learner, feedback.graph_id, feedback.node_id, feedback.id, target.id, target.revision],
    );
    feedback_refs.push(versionRef("record", feedback));
  }

  // Conditionally write a separate resolution; the feedback and original expression stay immutable.
  for (const ref of [...output.resolved_feedback_refs].sort((left, right) => left.id.localeCompare(right.id))) {
    const resolution = { feedback_ref: ref, corrected_record_ref: targetRef, status: "resolved", resolved_at: new Date().toISOString() };
    const updated = await client.query(
      `UPDATE learning_feedback SET resolution = $3
       WHERE learner_id = $1 AND id = $2 AND target_record_id = $4 AND target_record_revision < $5 AND resolution IS NULL`,
      [learner, ref.id, resolution, target.id, target.revision],
    );
    if (updated.rowCount) resolved_feedback_refs.push(ref);
  }
  const evidenceKey = (item: EvidenceDraft) => canonicalJson([item.target_node_ref, item.objective_id]);
  for (const item of [...output.evidence].sort((left, right) => evidenceKey(left).localeCompare(evidenceKey(right)))) {
    const id = await saveEvidence(client, learner, target, item);
    if (!evidence_ids.includes(id)) evidence_ids.push(id);
  }
  return { feedback_refs, evidence_ids, resolved_feedback_refs };
}

export async function readFeedbackState(client: PoolClient, learner: string, nodeId: string) {
  const { rows: resolutions } = await client.query<{ resolution: object }>(
    `SELECT resolution FROM learning_feedback
     WHERE learner_id = $1 AND node_id = $2 AND resolution IS NOT NULL
     ORDER BY created_at DESC, id`,
    [learner, nodeId],
  );
  const { rows: evidence } = await client.query<{ document: object }>(
    `SELECT document FROM learning_evidence
     WHERE learner_id = $1 AND (target_node_id = $2 OR record_node_id = $2)
     ORDER BY created_at DESC, id`,
    [learner, nodeId],
  );
  return { feedback_resolutions: resolutions.map(({ resolution }) => resolution), evidence: evidence.map(({ document }) => document) };
}
