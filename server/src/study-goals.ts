import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion } from "./db.ts";
import type { GoalPlan } from "./goal-provider.ts";
import { extractMaterial, sourceFile } from "./materials.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { GoalJobInput, GoalRequest, Ref, StudyNode, StudyRecord } from "./model.ts";
import { enqueueOperation } from "./operations.ts";
import type { RouteDecision } from "./route-proposals.ts";
import { loadGraph } from "./textbook.ts";
import type { Publication } from "./textbook.ts";

type Candidate = GoalPlan["candidates"][number] & {
  graph_id: string;
  status: "proposed" | "adopted" | "dismissed";
  node_id?: string;
};

interface Milestone {
  id: string;
  graph_id: string;
  revision: number;
  outcome: string;
  status: "active" | "achieved";
  evidence_refs: Ref[];
}

export async function createGoalInput(
  client: PoolClient, learner: string, graphId: string, refs: Ref[],
): Promise<GoalJobInput> {
  const graph = await loadGraph(client, learner, graphId, true);
  if (graph.mode !== "goal") throw new ApiError(422, "INVALID_INPUT", "请选择从目标建立的学习图");
  const keys = new Set<string>();
  for (const ref of refs) {
    const key = canonicalJson([ref.id, ref.revision]);
    if (ref.kind !== "source" || ref.locator || keys.has(key)) {
      throw new ApiError(422, "INVALID_INPUT", "请选择互不重复的上传资料版本");
    }
    keys.add(key);
    const result = await client.query(
      "SELECT 1 FROM source_files WHERE learner_id = $1 AND graph_id = $2 AND id = $3 AND revision = $4",
      [learner, graphId, ref.id, ref.revision],
    );
    if (!result.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "资料版本不可用或不属于该学习图");
  }
  return { request_id: randomUUID(), goal: graph.goal, source_refs: refs };
}

export async function prepareGoal(pool: Pool, learner: string, input: GoalJobInput): Promise<GoalRequest> {
  if (input.prepared) return input.prepared;
  const materials: GoalRequest["materials"] = [];
  for (const ref of input.source_refs) {
    const file = await sourceFile(pool, learner, ref.id, ref.revision);
    const sections = await extractMaterial(pool, learner, ref, file);
    for (const section of sections) {
      if (section.issue || !section.text_md.trim()) continue;
      const locator = section.page !== undefined
        ? { page: section.page, label: section.label }
        : { section: section.title, line_start: section.line_start, line_end: section.line_end };
      materials.push({
        source_ref: { ...ref, locator }, title: section.title, body_md: section.text_md.slice(0, 6_000),
      });
      if (materials.length === 24) break;
    }
    if (materials.length === 24) break;
  }
  return { request_id: input.request_id, goal: input.goal, materials };
}

export async function goalPlanJob(client: PoolClient, learner: string, graph: string): Promise<string | undefined> {
  const { rows } = await client.query<{ job_id: string }>(
    "SELECT job_id FROM goal_plans WHERE learner_id = $1 AND graph_id = $2", [learner, graph],
  );
  return rows[0]?.job_id;
}

export async function publishGoal(
  client: PoolClient, job: Publication, request: GoalRequest, plan: GoalPlan,
) {
  const graph = await loadGraph(client, job.learner_id, job.graph_id, true);
  if (graph.mode !== "goal" || graph.goal !== request.goal || await goalPlanJob(client, job.learner_id, graph.id)) {
    throw new ApiError(409, "REVISION_CONFLICT", "该学习目标已更新或已准备完成");
  }
  const sourceIds = new Map<string, string>();
  for (const entry of plan.source_catalog) {
    const id = randomUUID();
    sourceIds.set(entry.id, id);
    const document = { ...entry, id, revision: 1 };
    await putVersion(client, job.learner_id, graph.id, "source", document);
  }

  const candidateIds = new Map(plan.candidates.map(({ id }) => [id, randomUUID()]));
  const remap = (refs: GoalPlan["candidates"][number]["source_refs"]) => refs.map((ref) => {
    const id = sourceIds.get(ref.id);
    return id ? { ...ref, id, revision: 1 } : ref;
  });
  for (const [position, candidate] of plan.candidates.entries()) {
    const { preparation } = candidate;
    const document: Candidate = {
      ...candidate,
      id: candidateIds.get(candidate.id)!,
      graph_id: graph.id,
      status: "proposed",
      parent_candidate_id: candidate.parent_candidate_id ? candidateIds.get(candidate.parent_candidate_id) : undefined,
      source_refs: remap(candidate.source_refs),
      based_on_refs: remap(candidate.based_on_refs),
      preparation: {
        ...preparation,
        reading: { ...preparation.reading, source_refs: remap(preparation.reading.source_refs) },
        activities: preparation.activities.map((activity) => ({ ...activity, source_refs: remap(activity.source_refs) })),
      },
    };
    await checkRefs(client, job.learner_id, [
      ...document.source_refs, ...document.based_on_refs, ...document.preparation.reading.source_refs,
      ...document.preparation.activities.flatMap(({ source_refs }) => source_refs),
    ]);
    await client.query(
      "INSERT INTO goal_candidates (learner_id, graph_id, id, position, document) VALUES ($1, $2, $3, $4, $5)",
      [job.learner_id, graph.id, document.id, position, document],
    );
  }

  const milestone: Milestone = {
    id: randomUUID(), graph_id: graph.id, revision: 1, outcome: plan.milestone.outcome,
    status: "active", evidence_refs: [],
  };
  await saveMilestone(client, job.learner_id, milestone);
  await client.query("INSERT INTO goal_plans (learner_id, graph_id, job_id) VALUES ($1, $2, $3)", [
    job.learner_id, graph.id, job.id,
  ]);
  return { kind: "goal_prepared", graph_id: graph.id, milestone_id: milestone.id, candidate_ids: [...candidateIds.values()] };
}

function publicActivities(activities: Candidate["preparation"]["activities"]) {
  return activities.map(({ solution_md: _, ...activity }) => activity);
}

export async function readGoalState(client: PoolClient, learner: string, graph: string) {
  const { rows } = await client.query<{ document: Candidate }>(
    "SELECT document FROM goal_candidates WHERE learner_id = $1 AND graph_id = $2 ORDER BY position, id",
    [learner, graph],
  );
  const { rows: milestones } = await client.query<{ document: Milestone }>(
    `SELECT DISTINCT ON (id) document FROM goal_milestones WHERE learner_id = $1 AND graph_id = $2
     ORDER BY id, revision DESC`,
    [learner, graph],
  );
  return {
    candidates: rows.map(({ document: candidate }) => ({
      ...candidate,
      preparation: { ...candidate.preparation, activities: publicActivities(candidate.preparation.activities) },
    })),
    milestones: milestones.map(({ document }) => document),
  };
}

export async function decideCandidate(client: PoolClient, learner: string, id: string, decision: RouteDecision) {
  const { rows } = await client.query<{ document: Candidate }>(
    "SELECT document FROM goal_candidates WHERE learner_id = $1 AND id = $2 FOR UPDATE",
    [learner, id],
  );
  const candidate = rows[0]?.document;
  if (!candidate) return undefined;
  const status = decision === "adopt" ? "adopted" : "dismissed";
  if (candidate.status !== "proposed" && candidate.status !== status) {
    throw new ApiError(409, "REVISION_CONFLICT", "该候选已经处理");
  }

  let nodeId = candidate.node_id;
  if (candidate.status === "proposed") {
    if (decision === "adopt") {
      await checkRefs(client, learner, [
        ...candidate.source_refs, ...candidate.based_on_refs, ...candidate.preparation.reading.source_refs,
        ...candidate.preparation.activities.flatMap(({ source_refs }) => source_refs),
      ]);
      const { preparation } = candidate;
      nodeId = randomUUID();
      const node: StudyNode = {
        id: nodeId, revision: 1, graph_id: candidate.graph_id, kind: "predicted",
        ...preparation, activities: publicActivities(preparation.activities), source_refs: candidate.source_refs,
      };
      await putVersion(client, learner, candidate.graph_id, "node", node);
    }
    await client.query("UPDATE goal_candidates SET document = $3 WHERE learner_id = $1 AND id = $2", [
      learner, id, { ...candidate, status, node_id: nodeId },
    ]);
  }
  return { suggestion_id: id, candidate_id: id, graph_id: candidate.graph_id, decision, status, node_id: nodeId };
}

async function saveMilestone(client: PoolClient, learner: string, milestone: Milestone) {
  await client.query(
    "INSERT INTO goal_milestones (learner_id, graph_id, id, revision, document) VALUES ($1, $2, $3, $4, $5)",
    [learner, milestone.graph_id, milestone.id, milestone.revision, milestone],
  );
}

export async function updateMilestone(
  client: PoolClient, learner: string, id: string,
  patch: { base_revision: number } & Partial<Pick<Milestone, "outcome" | "status" | "evidence_refs">>,
) {
  // Lock the immutable first revision as the stable synchronization point for all edits.
  const initial = await client.query(
    "SELECT 1 FROM goal_milestones WHERE learner_id = $1 AND id = $2 AND revision = 1 FOR UPDATE",
    [learner, id],
  );
  if (!initial.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该里程碑");
  const { rows } = await client.query<{ document: Milestone }>(
    "SELECT document FROM goal_milestones WHERE learner_id = $1 AND id = $2 ORDER BY revision DESC LIMIT 1",
    [learner, id],
  );
  const current = rows[0].document;
  if (patch.base_revision !== current.revision) {
    throw new ApiError(409, "REVISION_CONFLICT", "里程碑已经更新", { revision: current.revision });
  }
  const evidence = patch.evidence_refs ?? current.evidence_refs;
  if (evidence.some(({ kind }) => kind !== "record")) {
    throw new ApiError(422, "INVALID_INPUT", "里程碑产出应引用已保存的学习记录");
  }
  const unique = [...new Map(evidence.map((ref) => [canonicalJson(ref), ref])).values()];
  await checkRefs(client, learner, unique);
  const milestone: Milestone = {
    ...current, revision: current.revision + 1, outcome: patch.outcome ?? current.outcome,
    status: patch.status ?? current.status, evidence_refs: unique,
  };
  await saveMilestone(client, learner, milestone);
  return { milestone, became_achieved: current.status !== "achieved" && milestone.status === "achieved" };
}

export async function enqueueMilestoneNext(
  client: PoolClient,
  learner: string,
  milestone: Milestone,
): Promise<string> {
  const graph = await loadGraph(client, learner, milestone.graph_id, true);
  const { rows: adopted } = await client.query<{ document: Candidate }>(
    "SELECT document FROM goal_candidates WHERE learner_id = $1 AND graph_id = $2 AND document->>'status' = 'adopted'",
    [learner, graph.id],
  );
  const { rows: records } = await client.query<{ id: string; revision: number; document: StudyRecord }>(
    `SELECT DISTINCT ON (id) id, revision, document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'record'
       AND document->>'state' IS DISTINCT FROM 'draft'
       AND document->>'visibility' IS DISTINCT FROM 'internal'
     ORDER BY id, revision DESC LIMIT 100`,
    [learner, graph.id],
  );
  const { rows: sources } = await client.query<{ id: string; revision: number }>(
    `SELECT DISTINCT ON (id) id, revision FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'source' ORDER BY id, revision DESC LIMIT 200`,
    [learner, graph.id],
  );
  const adoptedIds = adopted.flatMap(({ document }) => document.node_id ? [document.node_id] : []);
  const { rows: adoptedNodes } = await client.query<{ id: string; revision: number }>(
    `SELECT DISTINCT ON (id) id, revision FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node' AND id = ANY($3::text[])
     ORDER BY id, revision DESC`,
    [learner, graph.id, adoptedIds],
  );
  const nodeRefs = adoptedNodes.map(({ id, revision }) => ({ kind: "node" as const, id, revision }));
  const recordRefs = records.map(({ id, revision }) => ({ kind: "record" as const, id, revision }));
  const sourceRefs = sources.map(({ id, revision }) => ({ kind: "source" as const, id, revision }));
  const allowed = [...new Map([...milestone.evidence_refs, ...nodeRefs, ...recordRefs, ...sourceRefs]
    .map((ref) => [canonicalJson(ref), ref])).values()];
  return await enqueueOperation(client, learner, graph.id, null, {
    role: "teacher",
    operation: "milestone_next",
    allowed_refs: allowed,
    request: {
      goal: graph.goal,
      current_milestone: milestone,
      adopted_nodes: nodeRefs,
      completed_records: records.map(({ id, revision, document }) => ({
        record_ref: { kind: "record", id, revision }, kind: document.kind, excerpt_md: document.body_md.slice(0, 1_000),
      })),
      source_catalog: sourceRefs,
    },
  });
}
