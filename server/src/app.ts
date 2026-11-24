import { createHash } from "node:crypto";
import multipart from "@fastify/multipart";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { checkedFocus, getFocus, readRef, transaction } from "./db.ts";
import {
  activeExam, catchUpExam, examRulesReply, examView, examWorkspace, previewExam, reportExamItem,
  requireExamAccess, saveAnswer, startExam, submitExam,
} from "./exams.ts";
import type { ExamAccess } from "./exams.ts";
import { enqueueGoal, enqueueMerge, enqueueTextbook, getJob, retryJob } from "./jobs.ts";
import { decideRelated, readRelated } from "./keeper.ts";
import {
  askTeacher, learnerRecordKinds, nodeHistory, openBranch, returnFromBranch,
  saveCheckpoint, saveRecord, setCompletion, startFocus, workspace,
} from "./learning.ts";
import type { RecordInput } from "./learning.ts";
import { identifyFile, maxSourceBytes, sourceFile, storeMaterial } from "./materials.ts";
import type { Purpose, Upload } from "./materials.ts";
import { ApiError, canonicalJson } from "./model.ts";
import type { Checkpoint, Focus, Locator, Ref, RefKind, StudyGraph } from "./model.ts";
import { decideRouteProposal } from "./route-proposals.ts";
import type { RouteDecision } from "./route-proposals.ts";
import { decideCandidate, updateMilestone } from "./study-goals.ts";
import { independenceLevels } from "./study-feedback.ts";
import type { MergeInput } from "./study-merge.ts";
import { exportMarkdown } from "./study-records.ts";
import { createGraph } from "./textbook.ts";
import type { PlanInput } from "./textbook.ts";

const prefix = "/api/v1";
const id = { type: "string", minLength: 1, maxLength: 200 };
const revision = { type: "integer", minimum: 1, maximum: 2147483647 };
const offset = { type: "integer", minimum: 0, maximum: 2147483647 };
const markdown = { type: "string", maxLength: 100_000 };
const nonEmptyMarkdown = { ...markdown, pattern: "\\S" };
const recordKind = { type: "string", enum: learnerRecordKinds };
const refKind = { type: "string", enum: ["node", "record", "route", "source", "exam_item"] };

function object(properties: Record<string, unknown>, required: string[] = Object.keys(properties)) {
  return { type: "object", additionalProperties: false, properties, required };
}

const locatorFields = {
  section: id, page: revision, label: id, line_start: revision, line_end: revision,
  quote: nonEmptyMarkdown, start: offset, end: offset, activity_id: id,
};
const ref = object({ kind: refKind, id, revision, locator: object(locatorFields, []) }, ["kind", "id", "revision"]);
const refs = { type: "array", maxItems: 50, items: ref };
const checkpoint = {
  ...object({ section_id: id, record_ref: ref }, []),
  additionalProperties: true,
};
const focusRevision = { expected_focus_revision: revision };
const recordFields = {
  ...focusRevision, kind: recordKind, body_md: markdown, refs,
  action: { type: "string", enum: ["save_draft", "save", "finish_expression"] },
};
const independence = { type: "string", enum: independenceLevels };

const textRevision = { type: "string", pattern: "^[1-9][0-9]{0,9}$" };
const textOffset = { type: "string", pattern: "^(0|[1-9][0-9]{0,9})$" };
const queryLocatorFields = {
  ...locatorFields, page: textRevision, line_start: textRevision, line_end: textRevision,
  start: textOffset, end: textOffset,
};
const refQuery = object(
  { ...queryLocatorFields, kind: refKind, id, revision: textRevision }, ["kind", "id", "revision"],
);
const retryBody = z.strictObject({
  source_refs: z.array(z.strictObject({
    kind: z.literal("source"),
    id: z.string().min(1).max(200),
    revision: z.number().int().min(1).max(revision.maximum),
  })).min(1).max(12).optional(),
}).optional();

interface FocusInput {
  expected_focus_revision: number;
}

interface RefQuery {
  kind: RefKind;
  id: string;
  revision: string;
  section?: string;
  page?: string;
  label?: string;
  line_start?: string;
  line_end?: string;
  quote?: string;
  start?: string;
  end?: string;
  activity_id?: string;
}

function integer(text: string): number {
  const value = Number(text);
  if (value > revision.maximum) throw new ApiError(422, "INVALID_INPUT", "整数超出允许范围");
  return value;
}

function queryRef(query: RefQuery): Ref {
  const { kind, id: refId, revision: version, page, line_start, line_end, start, end, ...textLocator } = query;
  const locator: Locator = { ...textLocator };
  if (page !== undefined) locator.page = integer(page);
  if (line_start !== undefined) locator.line_start = integer(line_start);
  if (line_end !== undefined) locator.line_end = integer(line_end);
  if (start !== undefined) locator.start = integer(start);
  if (end !== undefined) locator.end = integer(end);
  return { kind, id: refId, revision: integer(version), locator };
}

async function idempotent<T>(
  pool: Pool, learner: string, request: FastifyRequest,
  run: (client: PoolClient, active?: ExamAccess) => Promise<T>,
  body: unknown = request.body,
): Promise<T> {
  const key = request.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[!-~]{1,200}$/.test(key) || key.includes(",")) {
    throw new ApiError(422, "INVALID_INPUT", "写操作需要有效的 Idempotency-Key");
  }
  const route = request.routeOptions.url ?? "";
  const fingerprint = createHash("sha256")
    .update(canonicalJson({ params: request.params, body })).digest("hex");
  return transaction(pool, async (client) => {
    // Serialize exam start, expiry and writes before serving any cached response.
    await getFocus(client, learner, true);
    const exam = await activeExam(client, learner);
    requireExamAccess(exam, request.method, route, request.params, request.query);
    const rulesSession = exam && route === prefix + "/teacher/messages" ? "#" + exam.id : "";
    const operation = request.method + " " + route + rulesSession;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      canonicalJson([learner, operation, key]),
    ]);
    const { rows } = await client.query<{ fingerprint: string; response: T }>(
      "SELECT fingerprint, response FROM idempotent_requests WHERE learner_id = $1 AND operation = $2 AND request_key = $3",
      [learner, operation, key],
    );
    if (rows[0]) {
      if (rows[0].fingerprint !== fingerprint) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "该请求键已用于不同的请求");
      }
      return rows[0].response;
    }
    const response = await run(client, exam);
    await client.query(
      "INSERT INTO idempotent_requests (learner_id, operation, request_key, fingerprint, response) VALUES ($1, $2, $3, $4, $5)",
      [learner, operation, key, fingerprint, response],
    );
    // Normalize timestamps consistently for first responses and JSONB replays.
    return JSON.parse(JSON.stringify(response)) as T;
  });
}

async function readUpload(request: FastifyRequest): Promise<Upload> {
  if (!request.isMultipart()) throw new ApiError(422, "INVALID_INPUT", "请使用 multipart/form-data 上传教材");
  let upload: Omit<Upload, "purpose"> | undefined;
  let purpose: Purpose = "textbook";
  for await (const part of request.parts()) {
    if (part.type === "file") {
      const bytes = await part.toBuffer();
      const filename = part.filename.split(/[\\/]/).at(-1) ?? "";
      if (part.fieldname !== "file" || !filename || filename.length > 200) {
        throw new ApiError(422, "INVALID_INPUT", "教材应放在 file 字段中，文件名最多 200 字符");
      }
      upload = { filename, mediaType: identifyFile(filename, part.mimetype, bytes), bytes };
    } else if (part.fieldname === "purpose" &&
      (part.value === "textbook" || part.value === "assessment" || part.value === "supplement")) {
      purpose = part.value;
    } else {
      throw new ApiError(422, "INVALID_INPUT", "教材用途无效");
    }
  }
  if (!upload) throw new ApiError(422, "INVALID_INPUT", "缺少教材文件");
  return { ...upload, purpose };
}

export function buildApp(pool: Pool, learner: string, logger = false) {
  const app = Fastify({ logger, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
  void app.register(multipart, { limits: { files: 1, fields: 1, parts: 3, fileSize: maxSourceBytes } });
  app.addHook("preHandler", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    await catchUpExam(pool, learner);
  });
  const read = <T>(request: FastifyRequest, handler: (client: PoolClient, exam?: ExamAccess) => Promise<T>) =>
    transaction(pool, async (client) => {
      const exam = await activeExam(client, learner);
      requireExamAccess(exam, request.method, request.routeOptions.url ?? "", request.params, request.query);
      return handler(client, exam);
    }, true);
  const write = <T>(request: FastifyRequest, handler: (client: PoolClient, exam?: ExamAccess) => Promise<T>) =>
    idempotent(pool, learner, request, handler);
  const writeAtFocus = <T>(
    request: FastifyRequest & { body: { expected_focus_revision: number | null } },
    handler: (client: PoolClient, focus: Focus | null) => Promise<T>,
  ) => write(request, async (client) => {
    const focus = await checkedFocus(client, learner, request.body.expected_focus_revision);
    return handler(client, focus);
  });
  const nodeParam = { params: object({ id }) };

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      void reply.code(error.status).send({ error: { code: error.code, message: error.message, details: error.details } });
    } else if (typeof error === "object" && error && "statusCode" in error &&
      typeof error.statusCode === "number" && error.statusCode < 500) {
      const validation = "validation" in error;
      void reply.code(validation ? 422 : error.statusCode).send({
        error: { code: "INVALID_INPUT", message: "请求格式不符合接口要求", details: {} },
      });
    } else {
      request.log.error(error);
      void reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "服务暂时无法处理请求", details: {} } });
    }
  });
  app.setNotFoundHandler((_request, reply) => {
    void reply.code(404).send({ error: { code: "NOT_FOUND", message: "接口不存在", details: {} } });
  });

  app.get<{ Querystring: { graph_id?: string; node_id?: string } }>(prefix + "/workspace", {
    schema: { querystring: object({ graph_id: id, node_id: id }, []) },
  }, async (request) => ({
    data: await read(request, async (client, exam) => exam ? examWorkspace(client, learner, exam) :
      workspace(client, learner, request.query.graph_id, request.query.node_id)),
  }));

  app.get<{ Querystring: RefQuery }>(prefix + "/refs", {
    schema: { querystring: refQuery },
  }, async (request) => ({
    data: await read(request, (client) => readRef(client, learner, queryRef(request.query))),
  }));

  app.get<{ Querystring: { id: string; revision: string } }>(prefix + "/refs/file", {
    schema: { querystring: object({ id, revision: textRevision }) },
  }, async (request, reply) => {
    const file = await read(request, (client) =>
      sourceFile(client, learner, request.query.id, integer(request.query.revision)));
    const filename = encodeURIComponent(file.filename).replace(/[!'()*]/g, (character) =>
      "%" + character.charCodeAt(0).toString(16));
    return reply.type(file.media_type)
      .header("content-disposition", `attachment; filename*=UTF-8''${filename}`)
      .header("x-content-type-options", "nosniff")
      .send(file.original);
  });

  app.get<{ Querystring: { graph_id: string; node_id?: string } }>(prefix + "/exports/markdown", {
    schema: { querystring: object({ graph_id: id, node_id: id }, ["graph_id"]) },
  }, async (request, reply) => {
    const { graph_id, node_id } = request.query;
    const markdown = await read(request, (client) => exportMarkdown(client, learner, graph_id, node_id));
    return reply.type("text/markdown; charset=utf-8")
      .header("content-disposition", 'attachment; filename="cube-cute-notes.md"')
      .header("x-content-type-options", "nosniff")
      .send(markdown);
  });

  app.get<{ Params: { id: string } }>(prefix + "/exams/:id/preview", { schema: nodeParam }, async (request) => ({
    data: await read(request, (client) => previewExam(client, learner, request.params.id)),
  }));

  app.post<{ Params: { id: string }; Body: {
    confirmed: true; preview_revision: number; expected_focus_revision: number | null;
  } }>(prefix + "/exams/:id/start", {
    schema: { ...nodeParam, body: object({
      confirmed: { const: true }, preview_revision: revision, expected_focus_revision: { anyOf: [revision, { type: "null" }] },
    }) },
  }, async (request, reply) => {
    const { preview_revision, expected_focus_revision } = request.body;
    const { id: attemptId } = await write(request, (client) => startExam(
      client, learner, request.params.id, preview_revision, expected_focus_revision,
    ));
    // Cache only the attempt ID; every display observes the current access and exam state.
    const data = await read(request, (client) => examView(client, learner, attemptId));
    return reply.code(201).send({ data });
  });

  app.get<{ Params: { id: string } }>(prefix + "/attempts/:id", { schema: nodeParam }, async (request) => ({
    data: await read(request, (client) => examView(client, learner, request.params.id)),
  }));

  app.put<{ Params: { id: string; item_id: string }; Body: { body_md: string; base_revision: number | null } }>(
    prefix + "/attempts/:id/answers/:item_id", {
      schema: { params: object({ id, item_id: id }),
        body: object({ body_md: markdown, base_revision: { anyOf: [revision, { type: "null" }] } }) },
    }, async (request) => ({
      data: await write(request, (client) => saveAnswer(client, learner, request.params.id,
        request.params.item_id, request.body.body_md, request.body.base_revision)),
    }),
  );

  app.post<{ Params: { id: string }; Body: { item_id: string; concern_md: string } }>(
    prefix + "/attempts/:id/reports", {
      schema: { ...nodeParam, body: object({ item_id: id, concern_md: nonEmptyMarkdown }) },
    }, async (request, reply) => {
      const data = await write(request, (client) => reportExamItem(
        client, learner, request.params.id, request.body.item_id, request.body.concern_md,
      ));
      return reply.code(202).send({ data });
    },
  );

  app.post<{ Params: { id: string }; Body: { confirmed: true } }>(prefix + "/attempts/:id/submit", {
    schema: { ...nodeParam, body: object({ confirmed: { const: true } }) },
  }, async (request) => {
    const { id: attemptId } = await write(request, (client) => submitExam(client, learner, request.params.id));
    return { data: await read(request, (client) => examView(client, learner, attemptId)) };
  });

  app.post<{ Body: Pick<StudyGraph, "mode" | "title" | "goal" | "origin_ref"> }>(prefix + "/graphs", {
    schema: { body: object({
      mode: { enum: ["textbook", "goal"] }, title: { ...id, pattern: "\\S" },
      goal: nonEmptyMarkdown, origin_ref: ref,
    }, ["mode", "title", "goal"]) },
  }, async (request, reply) => {
    const data = await write(request, (client) => createGraph(client, learner, request.body));
    return reply.code(201).send({ data });
  });

  app.post<{ Params: { id: string } }>(prefix + "/graphs/:id/sources", { schema: nodeParam }, async (request, reply) => {
    const upload = await readUpload(request);
    const fingerprint = {
      filename: upload.filename, mediaType: upload.mediaType, purpose: upload.purpose,
      sha256: createHash("sha256").update(upload.bytes).digest("hex"),
    };
    const data = await idempotent(pool, learner, request,
      (client) => storeMaterial(client, learner, request.params.id, upload), fingerprint);
    return reply.code(201).send({ data });
  });

  app.post<{ Params: { id: string }; Body: PlanInput | { intent: "goal"; source_refs: Ref[] } }>(prefix + "/graphs/:id/plans", {
    schema: { ...nodeParam, body: { anyOf: [object({
      intent: { const: "goal" }, source_refs: { ...refs, maxItems: 12 },
    }, ["intent", "source_refs"]), object({
      intent: { enum: ["full", "add_textbook", "revise", "limited"] },
      source_refs: { ...refs, maxItems: 12 },
      scope: object({
        kind: { enum: ["all", "selected"] },
        section_ids: { type: "array", minItems: 1, maxItems: 240, items: id },
      }, ["kind"]),
      assessment_md: markdown,
      days_available: revision,
      base_route_ref: ref,
    }, ["intent", "source_refs"])] } },
  }, async (request, reply) => {
    const input = request.body;
    const graphId = request.params.id;
    const data = await write(request, (client) => input.intent === "goal"
      ? enqueueGoal(client, learner, graphId, input.source_refs)
      : enqueueTextbook(client, learner, graphId, input));
    return reply.code(202).send({ data });
  });

  app.post<{ Params: { id: string }; Body: MergeInput }>(prefix + "/graphs/:id/merges", {
    schema: { ...nodeParam, body: object({
      record_refs: { ...refs, minItems: 1, maxItems: 25 },
      target_node_id: id, new_title: { ...id, pattern: "\\S" },
    }, ["record_refs"]) },
  }, async (request, reply) => {
    const data = await write(request, (client) => enqueueMerge(client, learner, request.params.id, request.body));
    return reply.code(202).send({ data });
  });

  app.post<{ Params: { id: string }; Body: { decision: RouteDecision; base_revision?: number } }>(
    prefix + "/suggestions/:id/decisions", {
      schema: { ...nodeParam, body: object({
        decision: { enum: ["adopt", "dismiss"] }, base_revision: revision,
      }, ["decision"]) },
    }, async (request) => ({
      data: await write(request, async (client) => {
        const { decision, base_revision } = request.body;
        const suggestion = request.params.id;
        return await decideCandidate(client, learner, suggestion, decision) ??
          await decideRelated(client, learner, suggestion, decision) ??
          decideRouteProposal(client, learner, suggestion, decision, base_revision);
      }),
    }),
  );

  app.patch<{ Params: { id: string }; Body: {
    base_revision: number; outcome?: string; status?: "active" | "achieved"; evidence_refs?: Ref[];
  } }>(prefix + "/milestones/:id", {
    schema: { ...nodeParam, body: object({
      base_revision: revision, outcome: nonEmptyMarkdown, status: { enum: ["active", "achieved"] },
      evidence_refs: refs,
    }, ["base_revision"]) },
  }, async (request) => ({
    data: await write(request, (client) => updateMilestone(client, learner, request.params.id, request.body)),
  }));

  app.post<{ Body: { node_id: string; expected_focus_revision: number | null; checkpoint?: Checkpoint } }>(
    prefix + "/focus/start", {
      schema: { body: object({
        node_id: id, expected_focus_revision: { anyOf: [revision, { type: "null" }] }, checkpoint,
      }, ["node_id", "expected_focus_revision"]) },
    }, async (request) => ({
      data: await writeAtFocus(request, (client, current) =>
        startFocus(client, learner, current, request.body.node_id, request.body.checkpoint)),
    }),
  );

  app.patch<{ Body: FocusInput & { checkpoint: Checkpoint } }>(prefix + "/focus/checkpoint", {
    schema: { body: object({ ...focusRevision, checkpoint }) },
  }, async (request) => ({
    data: await writeAtFocus(request, (client, current) =>
      saveCheckpoint(client, learner, current, request.body.checkpoint)),
  }));

  app.post<{ Body: FocusInput & { message_md: string; refs: Ref[]; intent?: string; related_suggestion_id?: string } }>(
    prefix + "/teacher/messages", {
    schema: { body: object({
      ...focusRevision, message_md: nonEmptyMarkdown, refs,
      intent: { type: "string", enum: ["ask", "check", "practice", "suggest_next"] },
      related_suggestion_id: id,
    }, ["expected_focus_revision", "message_md", "refs"]) },
  }, async (request, reply) => {
    const { message_md, refs: requestRefs, intent = "ask", related_suggestion_id } = request.body;
    const data = await write(request, async (client, exam) => {
      const expected = request.body.expected_focus_revision;
      if (exam) return examRulesReply(client, learner, exam, expected);
      const current = await checkedFocus(client, learner, expected);
      return askTeacher(client, learner, current, message_md, requestRefs, intent, related_suggestion_id);
    });
    return reply.code("mode" in data ? 200 : 202).send({ data });
  });

  app.post<{ Body: FocusInput & { title: string; question_md: string; origin_refs: Ref[]; checkpoint: Checkpoint } }>(
    prefix + "/branches", { schema: { body: object({
      ...focusRevision, title: { ...id, pattern: "\\S" }, question_md: nonEmptyMarkdown, origin_refs: refs, checkpoint,
    }) } }, async (request, reply) => {
      const data = await writeAtFocus(request, (client, current) =>
        openBranch(client, learner, current, request.body));
      return reply.code(201).send({ data });
    },
  );

  app.post<{ Params: { id: string }; Body: FocusInput }>(prefix + "/branches/:id/return", {
    schema: { ...nodeParam, body: object(focusRevision) },
  }, async (request, reply) => {
    const data = await writeAtFocus(request, (client, current) =>
      returnFromBranch(client, learner, current, request.params.id));
    return reply.code(202).send({ data });
  });

  app.post<{ Params: { id: string }; Body: RecordInput }>(prefix + "/nodes/:id/records", {
    schema: { ...nodeParam, body: object({ ...recordFields, independence }, Object.keys(recordFields)) },
  }, async (request, reply) => {
    const data = await writeAtFocus(request, (client, current) =>
      saveRecord(client, learner, current, request.body, { nodeId: request.params.id }));
    return reply.code(201).send({ data });
  });

  app.patch<{ Params: { id: string }; Body: RecordInput & { base_revision: number } }>(prefix + "/records/:id", {
    schema: { ...nodeParam, body: object(
      { ...recordFields, base_revision: revision, independence }, [...Object.keys(recordFields), "base_revision"],
    ) },
  }, async (request) => ({
    data: await writeAtFocus(request, (client, current) =>
      saveRecord(client, learner, current, request.body, {
        recordId: request.params.id, baseRevision: request.body.base_revision,
      })),
  }));

  app.get<{ Params: { id: string }; Querystring: { cursor?: string } }>(prefix + "/nodes/:id/records", {
    schema: { ...nodeParam, querystring: object({ cursor: id }, []) },
  }, async (request) => ({
    data: await read(request, (client) => nodeHistory(client, learner, request.params.id, request.query.cursor)),
  }));

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>(prefix + "/nodes/:id/related", {
    schema: { ...nodeParam, querystring: object({ after: id }, []) },
  }, async (request) => ({
    data: await read(request, (client) => readRelated(client, learner, request.params.id, request.query.after)),
  }));

  app.put<{ Params: { id: string }; Body: { completed: boolean } }>(prefix + "/nodes/:id/completion", {
    schema: { ...nodeParam, body: object({ completed: { type: "boolean" } }) },
  }, async (request) => ({
    data: await write(request, (client) => setCompletion(client, learner, request.params.id, request.body.completed)),
  }));

  app.get<{ Params: { id: string } }>(prefix + "/jobs/:id", { schema: nodeParam }, async (request) => ({
    data: await read(request, (client) => getJob(client, learner, request.params.id)),
  }));

  app.post<{ Params: { id: string } }>(prefix + "/jobs/:id/retry", { schema: nodeParam }, async (request, reply) => {
    const parsed = retryBody.safeParse(request.body);
    if (!parsed.success) throw new ApiError(422, "INVALID_INPUT", "重试参数不符合接口要求");
    const data = await write(request, (client) => retryJob(client, learner, request.params.id, parsed.data?.source_refs));
    return reply.code(202).send({ data });
  });

  return app;
}
