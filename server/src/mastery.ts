import type { PoolClient } from "pg";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { Ref, StudyNode, StudyRecord, StudyRoute } from "./model.ts";

export const independenceWeights = {
  unaided: 1,
  with_reference: 0.75,
  with_hint: 0,
} as const;

export const demonstratedWeights = {
  recall: 0.6,
  execute: 0.75,
  explain: 0.9,
  transfer: 1,
} as const;

export type MasteryLabel = "unassessed" | "emerging" | "proficient" | "mastered";

export interface MasteryEvidence {
  id: string;
  target_node_ref: Ref;
  objective_id: string;
  record_ref: Ref;
  independence: keyof typeof independenceWeights;
  demonstrated: keyof typeof demonstratedWeights;
  assessment_md: string;
  record_node_id?: string | null;
  created_at?: string;
}

export interface MasteryDifficulty {
  feedback_ref: Ref;
  target_record_ref: Ref;
  node_id: string;
  objective_ids: string[];
  category: string;
  severity: string;
  resolved: boolean;
}

export interface ObjectiveMastery {
  objective_id: string;
  text: string;
  score: number;
  label: MasteryLabel;
  assessed: boolean;
  has_unresolved_gap: boolean;
  evidence: MasteryEvidence[];
}

export interface NodeMastery {
  node_ref: Ref;
  node_id: string;
  title: string;
  score: number;
  assessed_count: number;
  total_count: number;
  objectives: ObjectiveMastery[];
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function evidenceScore(item: MasteryEvidence): number {
  return independenceWeights[item.independence] * demonstratedWeights[item.demonstrated];
}

function verificationKey(item: MasteryEvidence): string {
  const day = item.created_at?.slice(0, 10) ?? item.record_ref.id;
  return canonicalJson([item.record_node_id ?? item.target_node_ref.id, day]);
}

export function calculateObjective(
  objective: { id: string; text: string },
  evidence: MasteryEvidence[],
  difficulties: MasteryDifficulty[],
): ObjectiveMastery {
  const valid = evidence.filter((item) => evidenceScore(item) > 0);
  const unresolved = difficulties.some((item) => !item.resolved && item.objective_ids.includes(objective.id) &&
    (item.category === "error" || item.category === "misunderstanding") &&
    (item.severity === "medium" || item.severity === "high"));
  if (!valid.length) {
    return {
      objective_id: objective.id, text: objective.text, score: 0, label: "unassessed", assessed: false,
      has_unresolved_gap: unresolved, evidence,
    };
  }
  const distinct = new Set(valid.map(verificationKey)).size;
  const raw = Math.min(1, Math.max(...valid.map(evidenceScore)) + 0.05 * Math.min(2, Math.max(0, distinct - 1)));
  const score = unresolved ? Math.min(raw, 0.4) : raw;
  const label: MasteryLabel = unresolved || score < 0.6 ? "emerging" : score < 0.85 ? "proficient" : "mastered";
  return {
    objective_id: objective.id, text: objective.text, score: round(score), label, assessed: true,
    has_unresolved_gap: unresolved, evidence,
  };
}

export function calculateNodeMastery(
  node: StudyNode,
  evidence: MasteryEvidence[],
  difficulties: MasteryDifficulty[],
): NodeMastery {
  const objectives = node.objectives.map((objective) => calculateObjective(
    objective,
    evidence.filter((item) => item.target_node_ref.id === node.id && item.target_node_ref.revision === node.revision &&
      item.objective_id === objective.id),
    difficulties.filter((item) => item.node_id === node.id),
  ));
  const total = objectives.length;
  return {
    node_ref: versionRef("node", node),
    node_id: node.id,
    title: node.title,
    score: total ? round(objectives.reduce((sum, item) => sum + item.score, 0) / total) : 0,
    assessed_count: objectives.filter(({ assessed }) => assessed).length,
    total_count: total,
    objectives,
  };
}

export function calculateRouteMastery(route: StudyRoute, nodes: NodeMastery[]) {
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const counted = route.counted_node_ids.flatMap((id) => byId.get(id) ?? []);
  const objectives = counted.flatMap(({ objectives }) => objectives);
  const total = objectives.length;
  return {
    route_id: route.id,
    mastery_score: total ? round(objectives.reduce((sum, item) => sum + item.score, 0) / total) : 0,
    assessed_count: objectives.filter(({ assessed }) => assessed).length,
    total_objective_count: total,
  };
}

function feedbackObjectives(target: StudyRecord, node: StudyNode): string[] {
  const activityIds = target.refs.flatMap((ref) =>
    ref.kind === "node" && ref.id === node.id ? [ref.locator?.activity_id] : []);
  const fromActivities = node.activities.flatMap((activity) =>
    activityIds.includes(activity.id) ? activity.objective_ids ?? [] : []);
  return fromActivities.length ? [...new Set(fromActivities)] : node.objectives.map(({ id }) => id);
}

export async function readMastery(
  client: PoolClient,
  learner: string,
  graphId: string,
  nodeId?: string,
) {
  const { rows: graphRows } = await client.query<{ document: { id: string } }>(
    "SELECT document FROM graphs WHERE learner_id = $1 AND id = $2",
    [learner, graphId],
  );
  if (!graphRows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const { rows: nodeRows } = await client.query<{ document: StudyNode }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node' AND ($3::text IS NULL OR id = $3)
     ORDER BY id, revision DESC`,
    [learner, graphId, nodeId ?? null],
  );
  if (nodeId && !nodeRows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习节点");
  const nodes = nodeRows.map(({ document }) => document);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const { rows: evidenceRows } = await client.query<{
    document: MasteryEvidence; record_node_id: string; created_at: Date;
  }>(
    `SELECT evidence.document, evidence.record_node_id, evidence.created_at
     FROM learning_evidence evidence
     WHERE evidence.learner_id = $1 AND evidence.graph_id = $2`,
    [learner, graphId],
  );
  const evidence = evidenceRows.map(({ document, record_node_id, created_at }) => ({
    ...document, record_node_id, created_at: created_at.toISOString(),
  }));
  const { rows: feedbackRows } = await client.query<{
    id: string; resolution: object | null; target: StudyRecord; feedback: StudyRecord;
  }>(
    `SELECT item.id, item.resolution, target.document AS target, feedback.document AS feedback
     FROM learning_feedback item
     JOIN object_revisions feedback ON feedback.learner_id = item.learner_id AND feedback.kind = 'record'
       AND feedback.id = item.id AND feedback.revision = 1
     JOIN object_revisions target ON target.learner_id = item.learner_id AND target.kind = 'record'
       AND target.id = item.target_record_id AND target.revision = item.target_record_revision
     WHERE item.learner_id = $1 AND item.graph_id = $2`,
    [learner, graphId],
  );
  const difficulties: MasteryDifficulty[] = feedbackRows.flatMap(({ id, resolution, target, feedback }) => {
    if (!target.node_id) return [];
    const node = nodeById.get(target.node_id);
    if (!node) return [];
    return [{
      feedback_ref: { kind: "record" as const, id, revision: 1 },
      target_record_ref: { kind: "record" as const, id: target.id, revision: target.revision },
      node_id: target.node_id,
      objective_ids: feedbackObjectives(target, node),
      category: String((feedback as StudyRecord & { category?: string }).category ?? ""),
      severity: String((feedback as StudyRecord & { severity?: string }).severity ?? ""),
      resolved: resolution !== null,
    }];
  });
  const mastery = nodes.map((node) => calculateNodeMastery(node, evidence, difficulties));
  const objectives = mastery.flatMap(({ objectives: entries }) => entries);
  return {
    graph_id: graphId,
    mastery_score: objectives.length
      ? round(objectives.reduce((sum, item) => sum + item.score, 0) / objectives.length) : 0,
    assessed_count: objectives.filter(({ assessed }) => assessed).length,
    total_objective_count: objectives.length,
    nodes: mastery.map((node) => ({
      ...node,
      mastery_score: node.score,
      total_objective_count: node.total_count,
      objectives: node.objectives.map((objective) => ({
        ...objective,
        evidence_ids: objective.evidence.map(({ id }) => id),
      })),
    })),
  };
}
