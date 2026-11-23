import type { PoolClient } from "pg";
import { ApiError } from "./model.ts";
import type { TextbookJobInput, TextbookRequest } from "./model.ts";
import type { TextbookPlan } from "./plan-validation.ts";
import { applyPlan, verifyPlanGraph } from "./textbook.ts";
import type { Publication } from "./textbook.ts";

export async function completeTextbookPlan(
  client: PoolClient, job: Publication, input: TextbookJobInput, request: TextbookRequest, plan: TextbookPlan,
) {
  await client.query("INSERT INTO textbook_plans (job_id, request, response) VALUES ($1, $2, $3)", [
    job.id, request, plan,
  ]);
  if (input.intent === "full") return applyPlan(client, job, input, request, plan);

  await verifyPlanGraph(client, job, input, plan);
  await client.query(
    "INSERT INTO route_proposals (id, learner_id, graph_id) VALUES ($1, $2, $3)",
    [job.id, job.learner_id, job.graph_id],
  );
  const mappings = new Map(plan.reuse.map((entry) => [entry.temp_node_id, entry]));
  return {
    kind: "route_proposal",
    graph_id: job.graph_id,
    suggestion_id: job.id,
    base_route_ref: input.base_route_ref,
    preview: {
      nodes: plan.nodes.map((node) => {
        const mapping = mappings.get(node.temp_id);
        return {
          temp_node_id: node.temp_id, title: node.title, objectives: node.objectives,
          action: mapping ? (mapping.equivalent ? "reuse" : "extend") : "new",
          existing_node_ref: mapping?.existing_node_ref,
          reason_md: mapping?.reason_md,
          source_refs: node.source_refs,
          added_source_refs: mapping?.added_source_refs,
        };
      }),
      routes: plan.routes,
      coverage: plan.coverage,
      verification: plan.verification,
    },
  };
}

export type RouteDecision = "adopt" | "dismiss";

interface Proposal {
  graph_id: string;
  decision: RouteDecision | null;
  decision_result: object | null;
  input: TextbookJobInput;
  request: TextbookRequest;
  response: TextbookPlan;
}

export async function decideRouteProposal(
  client: PoolClient, learner: string, id: string, decision: RouteDecision, baseRevision?: number,
) {
  const { rows } = await client.query<Proposal>(
    `SELECT proposal.graph_id, proposal.decision, proposal.decision_result, job.input, plan.request, plan.response
     FROM route_proposals proposal JOIN textbook_plans plan ON plan.job_id = proposal.id
     JOIN jobs job ON job.id = proposal.id AND job.learner_id = proposal.learner_id
     WHERE proposal.learner_id = $1 AND proposal.id = $2
     FOR UPDATE OF proposal`,
    [learner, id],
  );
  const proposal = rows[0];
  if (!proposal) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该路线建议");
  if (proposal.decision) {
    if (proposal.decision !== decision) throw new ApiError(409, "REVISION_CONFLICT", "该建议已经处理");
    return proposal.decision_result;
  }

  const base = proposal.input.base_route_ref;
  if (decision === "adopt" && base && baseRevision !== base.revision) {
    throw new ApiError(409, "REVISION_CONFLICT", "确认时的基准路线版本不符", { base_route_ref: base });
  }
  const change = decision === "adopt" ? await applyPlan(
    client, { id, graph_id: proposal.graph_id, learner_id: learner },
    proposal.input, proposal.request, proposal.response,
  ) : {};
  const result = { ...change, suggestion_id: id, decision, graph_id: proposal.graph_id };
  await client.query(
    "UPDATE route_proposals SET decision = $2, decision_result = $3, decided_at = now() WHERE id = $1",
    [id, decision, result],
  );
  await client.query(
    "UPDATE jobs SET result = result || $2::jsonb, updated_at = now() WHERE id = $1",
    [id, { decision, decision_result: result }],
  );
  return result;
}
