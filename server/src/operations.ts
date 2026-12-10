import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { checkRefs, putVersion, readRef, requireNode } from "./db.ts";
import { logKeeperActivity, updateKeeperActivityByJob } from "./keeper-activity.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type {
  BoardCard, Focus, OperationJobInput, Ref, StudyNode, StudyRecord,
} from "./model.ts";

function outputObject(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new ApiError(502, "TEACHING_RESULT_INVALID", "教学操作结果必须是对象");
  return value;
}

function refsFrom(value: unknown): Ref[] {
  return Array.isArray(value) ? value.filter((item): item is Ref =>
    isObject(item) && typeof item.kind === "string" && typeof item.id === "string" && Number.isInteger(item.revision)) : [];
}

export async function enqueueOperation(
  client: PoolClient,
  learner: string,
  graphId: string,
  nodeId: string | null,
  input: OperationJobInput,
  runAfter = new Date(),
) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO jobs (id, learner_id, graph_id, node_id, kind, input, run_after, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), clock_timestamp())`,
    [id, learner, graphId, nodeId, input.operation === "workspace_scan" ? "workspace_scan"
      : input.operation === "plan_intake" ? "plan_intake"
      : input.operation === "normalize_records" ? "normalize_records"
      : input.operation === "milestone_next" ? "milestone_next"
      : input.operation === "generate_exam" ? "generate_exam"
      : input.operation === "exam_check" ? "exam_check"
      : input.operation === "exam_review" ? "exam_review"
      : input.operation === "limited" ? "goal_limited"
      : input.operation === "distill_board" ? "distill_board"
      : input.operation === "keeper_delegation" ? "keeper_delegation"
      : "keeper_memory", input, runAfter],
  );
  return id;
}

export function mockOperation(input: OperationJobInput): object {
  const request = input.request as Record<string, unknown>;
  switch (input.operation) {
    case "workspace_scan":
      return {
        decision: "invite_practice", target_record_ref: input.target ? versionRef("record", input.target) : undefined,
        reason_md: "（本地联调）本次保存包含足够的新增理解，适合邀请一次短练习。",
        prompt_md: "要不要顺手试一道一分钟过关题，检查能否独立应用？",
      };
    case "plan_intake":
      return {
        questions: [
          { id: "q_scope", question_md: "这次希望覆盖教材的哪些部分？", reason_md: "范围决定路线和自测题组。" },
          { id: "q_goal", question_md: "最想先解决哪类问题？", reason_md: "优先目标会影响节点顺序。" },
        ],
        options: [
          { id: "opt_full", title_md: "先学全书", reason_md: "资料完整时建立稳定主线。", focus_md: "按章节顺序学习。", defer_md: "暂缓偏门扩展。" },
          { id: "opt_exam", title_md: "先备考查范围", reason_md: "已有明确考核时更省时间。", focus_md: "优先高频目标。", defer_md: "暂缓未列入范围的细节。" },
        ],
        summary_md: "（本地联调）可跳过、改写或自行填写，问项只影响本次编排。",
      };
    case "normalize_records": {
      const sections = Array.isArray(request.extracted_sections) ? request.extracted_sections : [];
      const normalized = sections.slice(0, 20).map((section) => {
        const value = isObject(section) ? section : {};
        const sourceRefs = refsFrom(value.source_refs);
        const pointId = `kp_${randomUUID()}`;
        return {
          title: String(value.title ?? "导入记录"), body_md: String(value.text_md ?? "").slice(0, 20_000),
          source_refs: sourceRefs, knowledge_point_ids: [pointId], visibility: "public", kind: "imported",
          point: { id: pointId, title: String(value.title ?? "导入知识点"), source_refs: sourceRefs, aliases: [] },
        };
      }).filter((record) => record.body_md.trim() && record.source_refs.length);
      return {
        records: normalized.map(({ point: _, ...record }) => record),
        knowledge_points: normalized.map(({ point }) => point),
        relations: [], issues: [],
      };
    }
    case "milestone_next":
      return {
        next_milestone: { outcome: `在现有成果基础上完成下一阶段可观察产出，继续推进「${String(request.goal ?? "当前目标").slice(0, 120)}」。` },
        candidates: [{
          id: `candidate_${randomUUID()}`, title: "下一阶段综合练习", reason_md: "沿用上一阶段的记录和来源。",
          source_refs: input.allowed_refs.filter((ref) => ref.kind === "source").slice(0, 1), recommended: true,
        }].filter((candidate) => candidate.source_refs.length),
        source_catalog: [],
      };
    case "limited": {
      const days = Number(request.days_available);
      const sourceRefs = input.allowed_refs.filter((ref) => ref.kind === "source");
      if (days < 7) {
        return {
          study_checklist: {
            items: [{
              title: "优先掌握当前目标的核心概念",
              reason_md: "可用时间不足一周，先建立可独立完成的基础。",
              source_refs: sourceRefs.slice(0, 1),
            }].filter((item) => item.source_refs.length),
            note_md: "（本地联调）时间不足一周，按优先清单学习并保留问答。",
          },
          source_catalog: [],
        };
      }
      return {
        milestone: { outcome: `在 ${days} 天内完成一个可观察的阶段产出。` },
        candidates: [{
          id: `candidate_${randomUUID()}`, title: "限时核心练习",
          reason_md: "按可用时间聚焦最关键目标。", source_refs: sourceRefs.slice(0, 1), recommended: true,
        }].filter((candidate) => candidate.source_refs.length),
        source_catalog: [],
      };
    }
    case "generate_exam": {
      const objectives = Array.isArray(request.objectives) ? request.objectives.filter(isObject) : [];
      const sourceRefs = input.allowed_refs.filter((ref) => ref.kind === "source");
      return {
        title: String(request.title ?? "综合自测"), duration_seconds: 600, allowed_materials: [],
        rules_md: "闭卷，限时 10 分钟。开闭卷与时长由客观目标确定。", objectives,
        exam_items: objectives.map((objective, index) => ({
          id: `item_${index + 1}`, prompt_md: `请独立说明：${String(objective.text ?? "本目标")}`,
          objective_ids: [String(objective.id)], source_refs: sourceRefs.slice(0, 1), solution_md: "依据已学来源独立作答。",
        })).filter((item) => item.source_refs.length),
      };
    }
    case "exam_check":
      return {
        item_id: input.exam_item_id, checked_revision: input.exam_item_revision,
        disposition: "keep", reason_md: "（本地联调）题面与当前来源版本一致。",
      };
    case "exam_review":
      return {
        reply_md: "（本地联调）先对照正式答卷，再回到对应目标解释关键步骤。",
        used_refs: input.allowed_refs.slice(0, 3), evidence: [],
      };
    case "visualize":
      return {
        format: "mermaid", title: "学习关系图", content: "flowchart LR\n  A[当前概念] --> B[关键步骤]",
        caption_md: "（本地联调）图示用于帮助建立当前概念的结构。", fallback_md: "当前概念 → 关键步骤",
        used_refs: input.allowed_refs.slice(0, 1),
      };
    case "find_recurring_misconception":
      return { concept_md: "（本地联调）未发现可确认的重复误解。", occurrences: [] };
    case "find_conflict":
      return { concept_md: "（本地联调）未发现跨分支冲突。", statements: [] };
    case "trace_impact":
      return { misconception_ref: input.allowed_refs[0], affected: [] };
    case "distill_board": {
      const cards = Array.isArray(request.cards) ? request.cards.filter(isObject) : [];
      const boardRef = isObject(request.board_ref) ? request.board_ref : input.allowed_refs.find((r) => r.kind === "board");
      const lines = cards
        .map((card) => String(card.content_md ?? "").trim())
        .filter(Boolean);
      const scratchpad = isObject(request.floating_scratchpad) ? String(request.floating_scratchpad.content_md ?? "").trim() : "";
      if (scratchpad) lines.push(`演算草稿：\n${scratchpad}`);
      const bodyMd = lines.length ? lines.join("\n\n") : "（黑板手写与图形推导整理）";
      return {
        records: [{
          kind: "note",
          body_md: bodyMd,
          source_refs: boardRef ? [boardRef] : [],
          knowledge_point_ids: [],
          visibility: "public",
        }],
        knowledge_points: [],
        relations: [],
        summary_note_md: `已从黑板提炼 ${lines.length || 1} 处推导与记录为干净笔记。`,
        issues: [],
      };
    }
    case "keeper_delegation":
      return {
        status: "done",
        summary_md: `已按转达指令执行：${String(request.instruction_md ?? request.action ?? "整理任务").slice(0, 120)}`,
      };
    default:
      throw new ApiError(502, "TEACHING_RESULT_INVALID", `没有 ${input.operation} 的本地联调结果`);
  }
}

async function publishNormalization(
  client: PoolClient,
  learner: string,
  graphId: string,
  output: Record<string, unknown>,
) {
  const records = Array.isArray(output.records) ? output.records.filter(isObject) : [];
  const points = Array.isArray(output.knowledge_points) ? output.knowledge_points.filter(isObject) : [];
  const relations = Array.isArray(output.relations) ? output.relations.filter(isObject) : [];
  const issues = Array.isArray(output.issues) ? output.issues.filter(isObject) : [];
  const pointIds = new Set<string>();
  for (const point of points) {
    if (!hasText(point.id) || !hasText(point.title)) throw new ApiError(502, "TEACHING_RESULT_INVALID", "知识点结构无效");
    const sourceRefs = refsFrom(point.source_refs);
    await checkRefs(client, learner, sourceRefs);
    const previous = await client.query<{ title: string; aliases: string[] }>(
      "SELECT title, aliases FROM knowledge_points WHERE learner_id = $1 AND id = $2",
      [learner, point.id],
    );
    const aliases = [...new Set([
      ...(previous.rows[0]?.aliases ?? []),
      ...(previous.rows[0] && previous.rows[0].title !== point.title ? [previous.rows[0].title] : []),
      ...(Array.isArray(point.aliases) ? point.aliases.filter((alias): alias is string => typeof alias === "string") : []),
    ])];
    await client.query(
      `INSERT INTO knowledge_points (learner_id, graph_id, id, title, source_refs, aliases)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (learner_id, id) DO UPDATE SET title = excluded.title, aliases = excluded.aliases,
         source_refs = excluded.source_refs, updated_at = now()`,
      [learner, graphId, point.id, point.title, sourceRefs, aliases],
    );
    pointIds.add(point.id);
  }
  const recordRefs: Ref[] = [];
  for (const item of records) {
    const sourceRefs = refsFrom(item.source_refs);
    if (!hasText(item.body_md) || !sourceRefs.length) throw new ApiError(502, "TEACHING_RESULT_INVALID", "导入记录缺少正文或来源");
    await checkRefs(client, learner, sourceRefs);
    const record: StudyRecord = {
      id: randomUUID(), revision: 1, graph_id: graphId, node_id: null, kind: "imported",
      visibility: item.visibility === "internal" ? "internal" : "public", body_md: item.body_md,
      refs: sourceRefs, knowledge_point_ids: Array.isArray(item.knowledge_point_ids)
        ? item.knowledge_point_ids.filter((id): id is string => typeof id === "string") : [],
      created_at: new Date().toISOString(),
    };
    await putVersion(client, learner, graphId, "record", record, null);
    recordRefs.push(versionRef("record", record));
  }
  const relationIds: string[] = [];
  for (const relation of relations) {
    const sourceRefs = refsFrom(relation.source_refs);
    await checkRefs(client, learner, sourceRefs);
    if (!["prerequisite", "shared_concept", "analogy", "related"].includes(String(relation.relation_kind)) ||
      !hasText(relation.reason_md)) {
      throw new ApiError(502, "TEACHING_RESULT_INVALID", "资料关系结构无效");
    }
    const nodeRefs = [relation.from_node_ref, relation.to_node_ref].filter(isObject) as unknown as Ref[];
    await checkRefs(client, learner, nodeRefs.filter((ref) => ref.kind === "node"));
    const id = randomUUID();
    await client.query(
      `INSERT INTO graph_relations (
         learner_id, graph_id, id, relation_kind, from_node_ref, from_knowledge_point_id,
         to_node_ref, to_knowledge_point_id, reason_md, source_refs
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [learner, graphId, id, relation.relation_kind, relation.from_node_ref ?? null,
        typeof relation.from === "string" ? relation.from : relation.from_knowledge_point_id ?? null,
        relation.to_node_ref ?? (isObject(relation.to) ? relation.to : null),
        typeof relation.to === "string" ? relation.to : relation.to_knowledge_point_id ?? null,
        relation.reason_md, sourceRefs],
    );
    relationIds.push(id);
  }
  const issueIds: string[] = [];
  for (const issue of issues) {
    if (!hasText(issue.code) || !hasText(issue.message)) {
      throw new ApiError(502, "TEACHING_RESULT_INVALID", "资料整理问题结构无效");
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO normalization_issues
         (learner_id, graph_id, id, source_ref, record_ref, code, severity, message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [learner, graphId, id, issue.source_ref ?? null, issue.record_ref ?? null, issue.code,
        issue.severity === "blocking" ? "blocking" : "note", issue.message],
    );
    issueIds.push(id);
  }
  return { record_refs: recordRefs, knowledge_point_ids: [...pointIds], relation_ids: relationIds, issue_ids: issueIds };
}

async function publishExam(
  client: PoolClient,
  learner: string,
  graphId: string,
  input: OperationJobInput,
  output: Record<string, unknown>,
) {
  const objectives = Array.isArray(output.objectives) ? output.objectives.filter(isObject)
    .map(({ id, text }) => ({ id: String(id), text: String(text) })) : [];
  const items = Array.isArray(output.exam_items) ? output.exam_items.filter(isObject) : [];
  if (!objectives.length || !items.length) throw new ApiError(502, "TEACHING_RESULT_INVALID", "自测缺少目标或题目");
  const duration = Number(output.duration_seconds);
  if (!Number.isInteger(duration) || duration < 60 || duration > 14_400 || !hasText(output.rules_md) ||
    !hasText(output.title)) {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "自测规则或时长无效");
  }
  const objectiveIds = new Set(objectives.map(({ id }) => id));
  const itemIds = new Set<string>();
  const allowedMaterials = refsFrom(output.allowed_materials);
  if (allowedMaterials.some((ref) => ref.kind !== "source")) {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "自测资料只能授权来源版本");
  }
  await checkRefs(client, learner, allowedMaterials);
  for (const item of items) {
    const sourceRefs = refsFrom(item.source_refs);
    if (!hasText(item.id) || itemIds.has(String(item.id)) || !hasText(item.prompt_md) ||
      !hasText(item.solution_md) || !sourceRefs.length ||
      !Array.isArray(item.objective_ids) || !item.objective_ids.length ||
      item.objective_ids.some((id) => !objectiveIds.has(String(id)))) {
      throw new ApiError(502, "TEACHING_RESULT_INVALID", "自测题目结构或目标映射无效");
    }
    itemIds.add(String(item.id));
    await checkRefs(client, learner, sourceRefs);
  }
  const node: StudyNode = {
    id: randomUUID(), revision: 1, graph_id: graphId, kind: "exam", title: String(output.title),
    objectives, knowledge_points: [], reading: { intro_md: String(output.rules_md), steps: [], source_refs: [] },
    activities: [], source_refs: [...new Map(items.flatMap((item) => refsFrom(item.source_refs))
      .map((ref) => [canonicalJson(ref), ref])).values()],
  };
  await putVersion(client, learner, graphId, "node", node);
  const normalizedItems = items.map((item) => ({
    id: String(item.id), revision: 1, prompt_md: String(item.prompt_md),
    objective_ids: Array.isArray(item.objective_ids) ? item.objective_ids.map(String) : [],
    source_refs: refsFrom(item.source_refs), solution_md: String(item.solution_md),
  }));
  const preview = {
    duration_seconds: duration, allowed_materials: allowedMaterials,
    objectives, rules_md: String(output.rules_md),
  };
  await client.query(
    `INSERT INTO exam_definitions
       (learner_id, graph_id, node_id, preview_revision, question_set_revision, preview, items)
     VALUES ($1, $2, $3, 1, 1, $4, $5)`,
    [learner, graphId, node.id, preview, normalizedItems],
  );
  return { kind: "exam_generated", graph_id: graphId, exam_node_id: node.id, node_ref: versionRef("node", node) };
}

async function publishExamCheck(
  client: PoolClient,
  learner: string,
  input: OperationJobInput,
  output: Record<string, unknown>,
) {
  const attemptId = input.exam_attempt_id;
  if (!attemptId || !input.exam_item_id || !input.exam_item_revision) {
    throw new ApiError(422, "INVALID_INPUT", "验题任务缺少场次或题目版本");
  }
  const disposition = output.disposition;
  if (disposition !== "keep" && disposition !== "erratum" && disposition !== "void") {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "验题处理状态无效");
  }
  if (output.item_id !== input.exam_item_id || Number(output.checked_revision) !== input.exam_item_revision ||
    !hasText(output.reason_md) || (disposition === "erratum" && !hasText(output.corrected_prompt_md))) {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "验题结果与当场题目版本不一致");
  }
  const { rows } = await client.query<{ deadline_at: Date; status: string; now: Date; queue_job_id: string | null }>(
    `SELECT attempt.deadline_at, attempt.status, clock_timestamp() AS now,
       (SELECT job_id FROM exam_check_queue
        WHERE attempt_id = attempt.id AND item_id = $3 AND item_revision = $4 LIMIT 1) AS queue_job_id
     FROM exam_attempts attempt WHERE attempt.learner_id = $1 AND attempt.id = $2 FOR UPDATE`,
    [learner, attemptId, input.exam_item_id, input.exam_item_revision],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到自测场次");
  if (rows[0].queue_job_id !== input.job_id) {
    return {
      attempt_id: attemptId, item_id: input.exam_item_id, item_revision: input.exam_item_revision,
      disposition: "superseded", reason_md: "该题已有更新的验题任务",
    };
  }
  const remaining = rows[0].deadline_at.getTime() - rows[0].now.getTime();
  const finalDisposition = disposition === "erratum" && remaining < 60_000 ? "void" : disposition;
  await client.query(
    `INSERT INTO exam_item_states
       (attempt_id, item_id, item_revision, disposition, reason_md, prompt_md)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (attempt_id, item_id, item_revision) DO UPDATE SET disposition = excluded.disposition,
       reason_md = excluded.reason_md, prompt_md = excluded.prompt_md, published_at = now()`,
    [attemptId, input.exam_item_id, input.exam_item_revision, finalDisposition, output.reason_md,
      finalDisposition === "erratum" ? output.corrected_prompt_md ?? null : null],
  );
  await client.query("UPDATE exam_check_queue SET status = 'done', updated_at = now() WHERE job_id = $1", [input.job_id]);
  return {
    attempt_id: attemptId, item_id: input.exam_item_id, item_revision: input.exam_item_revision,
    disposition: finalDisposition, reason_md: output.reason_md,
  };
}

async function publishLimitedGoal(
  client: PoolClient,
  learner: string,
  graphId: string,
  input: OperationJobInput,
  output: Record<string, unknown>,
) {
  const days = Number((input.request as Record<string, unknown>).days_available);
  if (!Number.isInteger(days) || days < 1) throw new ApiError(422, "INVALID_INPUT", "限时规划缺少可用天数");
  if (days < 7) {
    const checklist = output.study_checklist;
    if (!isObject(checklist) || !Array.isArray(checklist.items) || !hasText(checklist.note_md)) {
      throw new ApiError(502, "TEACHING_RESULT_INVALID", "限时学习清单结构无效");
    }
    const items = checklist.items.filter(isObject).map((item) => ({
      title: String(item.title ?? ""), reason_md: String(item.reason_md ?? ""),
      source_refs: refsFrom(item.source_refs),
    }));
    if (!items.length || items.some((item) => !hasText(item.title) || !hasText(item.reason_md))) {
      throw new ApiError(502, "TEACHING_RESULT_INVALID", "限时学习清单缺少项目或理由");
    }
    await checkRefs(client, learner, items.flatMap((item) => item.source_refs));
    return { kind: "study_checklist", graph_id: graphId, items, note_md: checklist.note_md };
  }
  const milestoneOutput = output.milestone;
  if (!isObject(milestoneOutput) || !hasText(milestoneOutput.outcome)) {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "限时里程碑无效");
  }
  const { rows: graphRows } = await client.query<{ document: { status: string } }>(
    "SELECT document FROM graphs WHERE learner_id = $1 AND id = $2 FOR UPDATE",
    [learner, graphId],
  );
  if (!graphRows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const milestone = {
    id: randomUUID(), graph_id: graphId, revision: 1, outcome: milestoneOutput.outcome,
    status: "active" as const, evidence_refs: [],
  };
  await client.query(
    "INSERT INTO goal_milestones (learner_id, graph_id, id, revision, document) VALUES ($1, $2, $3, 1, $4)",
    [learner, graphId, milestone.id, milestone],
  );
  const candidateIds: string[] = [];
  const candidates = Array.isArray(output.candidates) ? output.candidates.filter(isObject) : [];
  for (const [position, candidate] of candidates.entries()) {
    if (!hasText(candidate.title)) throw new ApiError(502, "TEACHING_RESULT_INVALID", "限时候选缺少标题");
    const sourceRefs = refsFrom(candidate.source_refs);
    await checkRefs(client, learner, sourceRefs);
    const id = randomUUID();
    const objectiveId = randomUUID();
    const document = {
      id, graph_id: graphId, status: "proposed", recommended: Boolean(candidate.recommended),
      reason_md: candidate.reason_md ?? "", source_refs: sourceRefs, based_on_refs: sourceRefs,
      preparation: {
        title: candidate.title,
        objectives: [{ id: objectiveId, text: `能完成「${String(candidate.title)}」对应的可观察任务。` }],
        knowledge_points: [],
        reading: { intro_md: String(candidate.reason_md ?? "先阅读来源。"), steps: ["阅读来源并完成练习。"], source_refs: sourceRefs },
        activities: [{ id: randomUUID(), kind: "checkpoint", objective_ids: [objectiveId],
          prompt_md: `围绕「${String(candidate.title)}」独立完成一次练习。`, solution_md: "依据来源核对。", source_refs: sourceRefs }],
      },
    };
    await client.query(
      "INSERT INTO goal_candidates (learner_id, graph_id, id, position, document) VALUES ($1, $2, $3, $4, $5)",
      [learner, graphId, id, position, document],
    );
    candidateIds.push(id);
  }
  await client.query("UPDATE graphs SET document = $3 WHERE learner_id = $1 AND id = $2", [
    learner, graphId, { ...graphRows[0].document, status: "ready" },
  ]);
  return { kind: "goal_limited", graph_id: graphId, milestone_id: milestone.id, candidate_ids: candidateIds };
}

export async function publishOperation(
  client: PoolClient,
  learner: string,
  graphId: string,
  input: OperationJobInput,
  rawOutput: unknown,
): Promise<object> {
  const output = outputObject(rawOutput);
  switch (input.operation) {
    case "plan_intake":
      return { kind: "intake_questions", questions: output.questions, options: output.options, summary_md: output.summary_md };
    case "workspace_scan":
      await client.query(
        `UPDATE expression_scan_state SET last_scan_at = now(),
           last_scanned_record_id = $3, last_scanned_revision = $4, baseline_body = $5
         WHERE learner_id = $1 AND node_id = $2`,
        [learner, input.node_id ?? "", input.target?.id ?? null, input.target?.revision ?? null, input.target?.body_md ?? ""],
      );
      return { kind: "workspace_scan", decision: output.decision, target_record_ref: output.target_record_ref,
        reason_md: output.reason_md, prompt_md: output.prompt_md };
    case "normalize_records": {
      const normalized = await publishNormalization(client, learner, graphId, output);
      if (input.job_id) {
        await updateKeeperActivityByJob(
          client, input.job_id, "succeeded",
          `已整理 ${normalized.record_refs.length} 条资料记录与 ${normalized.knowledge_point_ids.length} 个知识点。`,
          normalized.record_refs,
        );
      }
      return { kind: "records_normalized", ...normalized };
    }
    case "distill_board": {
      if (!input.node_id) throw new ApiError(422, "INVALID_INPUT", "收黑板任务缺少学习节点");
      const req = isObject(input.request) ? input.request : {};
      const boardRef = refsFrom([req.board_ref])[0] ?? input.allowed_refs.find((r) => r.kind === "board");
      if (!boardRef) throw new ApiError(422, "INVALID_INPUT", "收黑板任务缺少黑板快照引用");
      await checkRefs(client, learner, [boardRef]);
      const normalized = await publishNormalization(client, learner, graphId, {
        ...output,
        records: [],
      });
      const rawRecords = Array.isArray(output.records) ? output.records.filter(isObject) : [];
      const recordRefs: Ref[] = [];
      for (const item of rawRecords) {
        if (!hasText(item.body_md)) continue;
        const itemRefs = refsFrom(item.source_refs);
        const combinedRefs = [...new Map([boardRef, ...itemRefs].map((r) => [canonicalJson(r), r])).values()];
        await checkRefs(client, learner, combinedRefs);
        const kind = item.kind === "explanation" ? "explanation" : "note";
        const record: StudyRecord = {
          id: randomUUID(), revision: 1, graph_id: graphId, node_id: input.node_id, kind,
          visibility: item.visibility === "internal" ? "internal" : "public",
          body_md: item.body_md, refs: combinedRefs,
          knowledge_point_ids: Array.isArray(item.knowledge_point_ids)
            ? item.knowledge_point_ids.filter((id): id is string => typeof id === "string") : [],
          created_at: new Date().toISOString(),
        };
        await putVersion(client, learner, graphId, "record", record, input.node_id);
        recordRefs.push(versionRef("record", record));
      }
      const cardsRev = Number(req.cards_revision);
      const strokesRev = Number(req.strokes_revision);
      if (Number.isInteger(cardsRev) && Number.isInteger(strokesRev)) {
        await client.query(
          `UPDATE node_boards
           SET last_distilled_at = now(),
               last_distilled_revisions = $3::jsonb
           WHERE learner_id = $1 AND node_id = $2`,
          [learner, input.node_id, JSON.stringify({ cards_revision: cardsRev, strokes_revision: strokesRev })],
        );
      }
      const summaryNote = hasText(output.summary_note_md)
        ? output.summary_note_md
        : `已将黑板内容整理为 ${recordRefs.length} 条笔记（黑板保持原样）。`;
      if (input.job_id) {
        await updateKeeperActivityByJob(client, input.job_id, "succeeded", summaryNote, [boardRef, ...recordRefs]);
      } else {
        await logKeeperActivity(client, {
          learnerId: learner, graphId, nodeId: input.node_id, operation: "distill_board",
          status: "succeeded", summaryMd: summaryNote, refs: [boardRef, ...recordRefs],
        });
      }
      return {
        kind: "board_distilled",
        board_ref: boardRef,
        record_refs: recordRefs,
        knowledge_point_ids: normalized.knowledge_point_ids,
        relation_ids: normalized.relation_ids,
        issue_ids: normalized.issue_ids,
        summary_note_md: summaryNote,
      };
    }
    case "milestone_next": {
      const { rows } = await client.query<{ document: { id: string; revision: number; outcome: string; status: string; evidence_refs: Ref[] } }>(
        `SELECT DISTINCT ON (id) document FROM goal_milestones
         WHERE learner_id = $1 AND graph_id = $2 ORDER BY id, revision DESC LIMIT 1`,
        [learner, graphId],
      );
      const current = rows[0]?.document;
      if (!current) throw new ApiError(409, "REVISION_CONFLICT", "当前图没有可推进的里程碑");
      const next = output.next_milestone;
      if (!isObject(next) || !hasText(next.outcome)) throw new ApiError(502, "TEACHING_RESULT_INVALID", "下一里程碑无效");
      const milestone = { ...current, revision: current.revision + 1, outcome: next.outcome, status: "active" as const };
      await client.query(
        "INSERT INTO goal_milestones (learner_id, graph_id, id, revision, document) VALUES ($1, $2, $3, $4, $5)",
        [learner, graphId, milestone.id, milestone.revision, milestone],
      );
      const candidateIds: string[] = [];
      const candidates = Array.isArray(output.candidates) ? output.candidates.filter(isObject) : [];
      for (const [position, candidate] of candidates.entries()) {
        const sourceRefs = refsFrom(candidate.source_refs);
        await checkRefs(client, learner, sourceRefs);
        const id = randomUUID();
        const objectiveId = randomUUID();
        const document = {
          id, graph_id: graphId, status: "proposed", recommended: Boolean(candidate.recommended),
          reason_md: candidate.reason_md ?? "", source_refs: sourceRefs, based_on_refs: sourceRefs,
          preparation: {
            title: candidate.title, objectives: [{ id: objectiveId, text: `能完成「${String(candidate.title)}」对应的可观察任务。` }],
            knowledge_points: [], reading: { intro_md: String(candidate.reason_md ?? "先阅读来源。"), steps: ["阅读来源并完成练习。"], source_refs: sourceRefs },
            activities: [{ id: randomUUID(), kind: "checkpoint", objective_ids: [objectiveId],
              prompt_md: `围绕「${String(candidate.title)}」独立完成一次练习。`, solution_md: "依据来源核对。", source_refs: sourceRefs }],
          },
        };
        await client.query(
          "INSERT INTO goal_candidates (learner_id, graph_id, id, position, document) VALUES ($1, $2, $3, $4, $5)",
          [learner, graphId, id, position, document],
        );
        candidateIds.push(id);
      }
      return { kind: "milestone_next", milestone_id: milestone.id, candidate_ids: candidateIds };
    }
    case "limited":
      return await publishLimitedGoal(client, learner, graphId, input, output);
    case "generate_exam":
      return await publishExam(client, learner, graphId, input, output);
    case "exam_check":
      return await publishExamCheck(client, learner, input, output);
    case "exam_review": {
      if (!input.exam_attempt_id) throw new ApiError(422, "INVALID_INPUT", "复盘任务缺少自测场次");
      const nodeId = input.node_id;
      if (!nodeId) throw new ApiError(422, "INVALID_INPUT", "复盘任务缺少自测节点");
      const usedRefs = refsFrom(output.used_refs);
      await checkRefs(client, learner, usedRefs);
      const record: StudyRecord = {
        id: randomUUID(), revision: 1, graph_id: graphId, node_id: nodeId, kind: "exam_review",
        visibility: "public", body_md: String(output.reply_md), refs: usedRefs, created_at: new Date().toISOString(),
      };
      await putVersion(client, learner, graphId, "record", record, nodeId);
      await client.query(
        "INSERT INTO exam_reviews (id, attempt_id, record_id, record_revision) VALUES ($1, $2, $3, 1)",
        [randomUUID(), input.exam_attempt_id, record.id],
      );
      return { kind: "exam_review", record_ref: versionRef("record", record), used_refs: usedRefs };
    }
    case "visualize": {
      if (!input.node_id) throw new ApiError(422, "INVALID_INPUT", "图示任务缺少学习节点");
      const usedRefs = refsFrom(output.used_refs);
      await checkRefs(client, learner, usedRefs);
      const format = output.format === "svg" || output.format === "html_sandbox" ? output.format : "mermaid";
      const content = String(output.content);
      if (format === "html_sandbox" && /https?:\/\/|fetch\(|XMLHttpRequest|WebSocket|import\s*\(/i.test(content)) {
        throw new ApiError(502, "TEACHING_RESULT_INVALID", "沙箱动画引用了外部资源");
      }
      const body = format === "mermaid" ? "```mermaid\n" + content + "\n```" : content;
      const record: StudyRecord = {
        id: randomUUID(), revision: 1, graph_id: graphId, node_id: input.node_id, kind: "visual_aid",
        visibility: "public", body_md: body, refs: usedRefs, created_at: new Date().toISOString(),
        visual: { format, title: String(output.title), content, caption_md: String(output.caption_md), fallback_md: String(output.fallback_md) },
      };
      await putVersion(client, learner, graphId, "record", record, input.node_id);
      return { kind: "visual_aid", record_ref: versionRef("record", record), used_refs: usedRefs };
    }
    case "find_recurring_misconception":
    case "find_conflict":
    case "trace_impact": {
      const kind = input.operation === "find_recurring_misconception" ? "misconception"
        : input.operation === "find_conflict" ? "conflict" : "impact";
      const memoryRefs: Ref[] = [];
      if (kind === "misconception") {
        for (const occurrence of Array.isArray(output.occurrences) ? output.occurrences.filter(isObject) : []) {
          memoryRefs.push(...refsFrom([occurrence.record_ref, occurrence.node_ref, occurrence.feedback_ref,
            occurrence.corrected_by_ref].filter(Boolean)));
        }
      } else if (kind === "conflict") {
        for (const statement of Array.isArray(output.statements) ? output.statements.filter(isObject) : []) {
          memoryRefs.push(...refsFrom([statement.record_ref, statement.node_ref, statement.branch_origin_ref]
            .filter(Boolean)));
        }
      } else {
        memoryRefs.push(...refsFrom([output.misconception_ref]));
        for (const affected of Array.isArray(output.affected) ? output.affected.filter(isObject) : []) {
          memoryRefs.push(...refsFrom([affected.node_ref, ...(Array.isArray(affected.record_refs) ? affected.record_refs : [])]));
        }
      }
      await checkRefs(client, learner, memoryRefs);
      const id = randomUUID();
      await client.query(
        `INSERT INTO memory_entries (learner_id, graph_id, node_id, id, kind, document, task_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [learner, graphId, input.node_id ?? null, id, kind, output, input.request],
      );
      if (input.job_id) {
        const label = kind === "misconception" ? "重复误解排查" : kind === "conflict" ? "跨分支冲突检查" : "误解影响面追溯";
        await updateKeeperActivityByJob(client, input.job_id, "succeeded", `已完成${label}。`, memoryRefs.slice(0, 5));
      }
      return { kind, memory_id: id, document: output };
    }
    case "keeper_delegation": {
      const req = isObject(input.request) ? input.request : {};
      const summary = hasText(output.summary_md)
        ? output.summary_md
        : `已完成转达任务：${String(req.instruction_md ?? req.action ?? "").slice(0, 120)}`;
      if (input.job_id) {
        await updateKeeperActivityByJob(client, input.job_id, "succeeded", summary, input.allowed_refs);
      }
      return { kind: "keeper_delegation", action: req.action, summary_md: summary };
    }
    default:
      throw new ApiError(502, "TEACHING_RESULT_INVALID", `未知的教学操作 ${input.operation}`);
  }
}

export function operationAllowedRefs(input: OperationJobInput): Ref[] {
  return [...new Map(input.allowed_refs.map((ref) => [canonicalJson(ref), ref])).values()];
}

export async function operationTarget(
  client: PoolClient,
  learner: string,
  input: OperationJobInput,
): Promise<StudyRecord | undefined> {
  const ref = input.target ? versionRef("record", input.target) : undefined;
  return ref ? await readRef(client, learner, ref) as StudyRecord : undefined;
}

export async function operationNode(client: PoolClient, learner: string, focus?: Focus): Promise<StudyNode | undefined> {
  return focus ? await requireNode(client, learner, focus.node_id) : undefined;
}
