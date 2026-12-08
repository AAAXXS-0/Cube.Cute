import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import type { Pool } from "pg";
import { executeWorkflow } from "../src/executor.ts";
import type { ChatModelClient, TeachingService } from "../src/executor.ts";
import { extractMaterial, htmlToMarkdown, identifyFile, textSections, chatSections } from "../src/materials.ts";
import type { StoredFile } from "../src/materials.ts";
import { calculateNodeMastery, calculateObjective, calculateRouteMastery } from "../src/mastery.ts";
import type { MasteryDifficulty, MasteryEvidence } from "../src/mastery.ts";
import { mockOperation } from "../src/operations.ts";
import { evaluateScanGate } from "../src/preferences.ts";
import { rankSemantically } from "../src/semantic.ts";
import { runTool } from "../src/tools.ts";
import type { ToolContext } from "../src/tools.ts";
import type { Ref, ResumeRequest, StudyNode, StudyRecord, StudyRoute } from "../src/model.ts";

const node: StudyNode = {
  id: "node_a", revision: 1, graph_id: "graph_a", kind: "mainline", title: "缓存与 TTL",
  objectives: [{ id: "obj_a", text: "能判断缓存是否到期" }, { id: "obj_b", text: "能解释旧缓存" }],
  reading: { intro_md: "阅读" }, activities: [], source_refs: [],
};

function evidence(overrides: Partial<MasteryEvidence> = {}): MasteryEvidence {
  return {
    id: "evidence_a", target_node_ref: { kind: "node", id: node.id, revision: 1 },
    objective_id: "obj_a", record_ref: { kind: "record", id: "record_a", revision: 1 },
    independence: "unaided", demonstrated: "explain", assessment_md: "独立解释正确",
    record_node_id: "node_b", created_at: "2026-12-01T00:00:00.000Z", ...overrides,
  };
}

test("mastery is deterministic and keeps with_hint at zero", () => {
  const hinted = calculateObjective(node.objectives[0], [evidence({ independence: "with_hint" })], []);
  assert.equal(hinted.score, 0);
  assert.equal(hinted.label, "unassessed");
  assert.equal(hinted.assessed, false);

  const first = calculateObjective(node.objectives[0], [evidence()], []);
  assert.equal(first.score, 0.9);
  assert.equal(first.label, "mastered");
  const repeated = calculateObjective(node.objectives[0], [
    evidence(), evidence({ id: "evidence_b", record_ref: { kind: "record", id: "record_b", revision: 1 },
      record_node_id: "node_c", created_at: "2026-12-02T00:00:00.000Z" }),
  ], []);
  assert.equal(repeated.score, 0.95);

  const gap: MasteryDifficulty = {
    feedback_ref: { kind: "record", id: "feedback_a", revision: 1 },
    target_record_ref: { kind: "record", id: "record_a", revision: 1 },
    node_id: node.id, objective_ids: ["obj_a"], category: "misunderstanding", severity: "high", resolved: false,
  };
  const capped = calculateObjective(node.objectives[0], [evidence()], [gap]);
  assert.equal(capped.score, 0.4);
  assert.equal(capped.has_unresolved_gap, true);
  assert.equal(capped.label, "emerging");
});

test("node and route mastery always use the full objective denominator", () => {
  const nodeMastery = calculateNodeMastery(node, [evidence()], []);
  assert.equal(nodeMastery.score, 0.45);
  assert.equal(nodeMastery.assessed_count, 1);
  assert.equal(nodeMastery.total_count, 2);
  const route: StudyRoute = {
    id: "route_a", revision: 1, graph_id: node.graph_id, kind: "full", title: "全书",
    node_ids: [node.id], counted_node_ids: [node.id], edges: [],
  };
  assert.deepEqual(calculateRouteMastery(route, [nodeMastery]), {
    route_id: route.id, mastery_score: 0.45, assessed_count: 1, total_objective_count: 2,
  });
});

test("workspace scan gate enforces quiet, debounce, edit size and cooldown", () => {
  const now = new Date("2026-12-09T00:00:00.000Z");
  const base = {
    body_md: "这是一段足够长的新增理解内容，用来通过本地门控并触发一次轻量扫描。缓存从取得记录的时刻开始计算有效期，权威数据更新并不会立即让所有解析器都读到新值。",
    previous_body_md: "", now,
  };
  assert.equal(evaluateScanGate({ ...base, proactive_level: "quiet", last_saved_at: null, last_scan_at: null }).reason, "quiet");
  assert.equal(evaluateScanGate({ ...base, proactive_level: "balanced", last_saved_at: new Date(now.getTime() - 30_000),
    last_scan_at: null }).reason, "idle");
  assert.equal(evaluateScanGate({ ...base, body_md: "短改", proactive_level: "balanced",
    last_saved_at: new Date(now.getTime() - 61_000), last_scan_at: null }).reason, "small_edit");
  assert.equal(evaluateScanGate({ ...base, proactive_level: "balanced",
    last_saved_at: new Date(now.getTime() - 61_000), last_scan_at: new Date(now.getTime() - 120_000) }).reason, "cooldown");
  assert.equal(evaluateScanGate({ ...base, proactive_level: "balanced",
    last_saved_at: new Date(now.getTime() - 61_000), last_scan_at: null }).reason, "passed");
  assert.equal(evaluateScanGate({ ...base, proactive_level: "active",
    last_saved_at: new Date(now.getTime() - 61_000), last_scan_at: new Date(now.getTime() - 100_000) }).reason, "passed");
});

test("semantic fallback retrieves a paraphrase ahead of unrelated text", async () => {
  const ranked = await rankSemantically("缓存记录什么时候失效", [
    { id: "related", text: "TTL 到期前，解析器可以继续使用旧的缓存记录。" },
    { id: "unrelated", text: "路由协议根据链路成本选择下一跳。" },
  ], {});
  assert.equal(ranked[0].id, "related");
  assert.ok(ranked[0].score > ranked[1].score);
});

test("text, chat and HTML extraction preserve useful locators", () => {
  const sections = textSections("# 标题\n\n前言\n\n## 第一节\n\n正文一\n\n## 第二节\n\n正文二", true);
  assert.deepEqual(sections.map(({ title }) => title), ["第一节", "第二节"]);
  assert.equal(sections[0].line_start, 1);
  assert.match(sections[0].text_md, /前言/);
  const chat = chatSections("学生：缓存会过期吗？\n老师：会，到期后重新查询。\n学生：旧记录呢？");
  assert.equal(chat.length, 3);
  assert.equal(chat[1].line_start, 2);
  assert.match(htmlToMarkdown("<html><title>缓存</title><h1>TTL</h1><p>到期 &amp; 更新</p></html>"), /到期 & 更新/);
});

test("DOCX and EPUB extraction produce source sections", async () => {
  const docx = Buffer.from(zipSync({
    "word/document.xml": strToU8(
      '<w:document><w:body><w:p><w:pStyle w:val="Heading1"/><w:t>缓存</w:t></w:p>' +
      '<w:p><w:t>TTL 到期后重新查询。</w:t></w:p></w:body></w:document>',
    ),
  }));
  const epub = Buffer.from(zipSync({
    "META-INF/container.xml": strToU8('<container><rootfile full-path="OEBPS/book.opf"/></container>'),
    "OEBPS/book.opf": strToU8(
      '<package><manifest><item id="c1" href="chapter.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>',
    ),
    "OEBPS/chapter.xhtml": strToU8("<html><head><title>章节</title></head><body><h1>DNS</h1><p>正文</p></body></html>"),
  }));
  const queries: unknown[][] = [];
  const pool = { query: async (...args: unknown[]) => { queries.push(args); return { rows: [] }; } } as unknown as Pool;
  const file = (mediaType: StoredFile["media_type"], original: Buffer): StoredFile => ({
    graph_id: "graph_a", filename: "material", media_type: mediaType, purpose: "textbook", source_kind: "file",
    sha256: null, source_url: null, accessed_at: null, original, sections: null,
  });
  const docxSections = await extractMaterial(pool, "learner", { kind: "source", id: "docx", revision: 1 },
    file("application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx));
  assert.equal(docxSections[0].title, "缓存");
  assert.match(docxSections[0].text_md, /TTL/);
  const epubSections = await extractMaterial(pool, "learner", { kind: "source", id: "epub", revision: 1 },
    file("application/epub+zip", epub));
  assert.equal(epubSections[0].title, "DNS");
  assert.equal(queries.length, 2);
  assert.equal(identifyFile("book.epub", "application/epub+zip", epub), "application/epub+zip");
});

test("operation mocks cover normalization, limited threshold and exam checks", () => {
  const sourceRef: Ref = { kind: "source", id: "source_a", revision: 1 };
  const normalized = mockOperation({
    role: "keeper", operation: "normalize_records", allowed_refs: [sourceRef], source_refs: [sourceRef],
    request: { extracted_sections: [{ title: "缓存", text_md: "TTL 到期后重新查询。", source_refs: [sourceRef] }] },
  }) as { records: object[]; knowledge_points: object[] };
  assert.equal(normalized.records.length, 1);
  assert.equal(normalized.knowledge_points.length, 1);

  const checklist = mockOperation({
    role: "teacher", operation: "limited", allowed_refs: [sourceRef], request: { days_available: 3 },
  }) as { study_checklist?: object };
  assert.ok(checklist.study_checklist);
  const milestone = mockOperation({
    role: "teacher", operation: "limited", allowed_refs: [sourceRef], request: { days_available: 7 },
  }) as { milestone?: object };
  assert.ok(milestone.milestone);

  const checked = mockOperation({
    role: "teacher", operation: "exam_check", allowed_refs: [], exam_item_id: "item_a", exam_item_revision: 1,
    request: {},
  }) as { item_id: string; disposition: string };
  assert.equal(checked.item_id, "item_a");
  assert.equal(checked.disposition, "keep");
});

test("exam rule conversations are tool-locked while background checks can inspect sources", async () => {
  const pool = {} as Pool;
  const context = (operation: string): ToolContext => ({
    pool,
    learner: "learner",
    graphId: "graph_a",
    focus: null,
    role: "teacher",
    operation,
    citableRefs: new Set<string>(),
    publicCandidateIds: new Set<string>(),
  });

  const locked = await runTool(pool, context("exam_rules"), "unknown_tool", {});
  assert.deepEqual(locked, {
    error: { code: "EXAM_LOCKED", message: "计时作答的规则对话未开放教学检索", details: {} },
  });
  const background = await runTool(pool, context("exam_check"), "unknown_tool", {});
  assert.deepEqual(background, {
    error: { code: "UNKNOWN_TOOL", message: "未知的教学工具", details: {} },
  });
});

test("workflow executor follows teaching next_step and next_input", async () => {
  const record: StudyRecord = {
    id: "record_a", revision: 1, graph_id: "graph_a", node_id: "node_a", kind: "question",
    body_md: "为什么旧缓存还能返回？", refs: [], created_at: "2026-12-09T00:00:00.000Z",
  };
  const allowed: Ref = { kind: "record", id: record.id, revision: 1 };
  const request: ResumeRequest = {
    schema_version: "1.0", workflow: "resume_branch", request_id: "request_a",
    input: {
      focus: { graph_id: "graph_a", node_id: "node_a", revision: 2, checkpoint: {}, lock: null },
      focus_node: node, origin_question: record, branch_records: [], allowed_refs: [allowed],
    },
  };
  const steps: string[] = [];
  const teaching: TeachingService = {
    health: async () => ({ mode: "declarations", teaching_version: "test" }),
    config: async () => ({ system_prompt: "", tools: [] }),
    step: async (body) => {
      const step = String((body as { step: string }).step);
      steps.push(step);
      if (step === "prepare_resume") {
        return { action: "generate", prompt: "prompt", context_json: {}, tools: [],
          next_step: "finish_resume", next_input: "model_output" };
      }
      const output = {
        schema_version: "1.0", workflow: "resume_branch", request_id: request.request_id, outcome: "ok",
        result: {
          reply_md: "先区分取得记录和权威更新。", used_refs: [allowed], next_step_md: "回到原问题",
          branch_summary: { resolved_points: ["已区分时刻"], open_questions: [], verified_refs: [allowed] },
        }, issues: [],
      };
      return { action: "done", result_json: JSON.stringify(output) };
    },
    validate: async () => ({ outcome: "ok", issues: [] }),
  };
  const model = {
    generate: async () => ({
      content: JSON.stringify({ reply_md: "unused" }), model: "fake-model", usage: {}, calls: [{ round: 0 }],
      toolCalls: [],
    }),
  } as unknown as ChatModelClient;
  const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
  const execution = await executeWorkflow(pool, "learner", request, teaching, model, {
    jobId: "job_a", graphId: "graph_a", focus: request.input.focus, env: {},
  });
  assert.deepEqual(steps, ["prepare_resume", "finish_resume"]);
  assert.equal((execution.output as { outcome: string }).outcome, "ok");
  assert.equal(execution.receipt.model, "fake-model");
  assert.equal(execution.receipt.events[0].event, "started");
});
