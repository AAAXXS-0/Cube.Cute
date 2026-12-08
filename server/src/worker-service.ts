import type { Pool } from "pg";
import { runExamClock } from "./exams.ts";
import { ChatModelClient, HttpTeachingService } from "./executor.ts";
import { createGoalProvider } from "./goal-provider.ts";
import { runWorker } from "./jobs.ts";
import { createKeeperProvider } from "./keeper.ts";
import { createTeacherProvider } from "./teacher-provider.ts";
import { createResumeProvider, createTextbookProvider } from "./workflows.ts";

export function configureWorkers(env: NodeJS.ProcessEnv) {
  const workflowMode = env.WORKFLOW_MODE ?? "mock";
  const executorMode = env.TEACHING_EXECUTOR_MODE === "declarations" ? "declarations" : "mock";
  const teaching = executorMode === "declarations"
    ? new HttpTeachingService(env.TEACHING_SERVICE_URL ?? "http://127.0.0.1:8787/",
      Number(env.TEACHING_SERVICE_TIMEOUT_SECONDS ?? "30"))
    : undefined;
  const model = executorMode === "declarations" ? new ChatModelClient(env) : undefined;
  return {
    modes: {
      workflowMode, textbookMode: env.TEXTBOOK_WORKFLOW_MODE ?? workflowMode,
      goalMode: env.GOAL_PROVIDER_URL ? "configured" : "mock",
      teacherMode: env.TEACHER_PROVIDER_URL ? "configured" : "mock",
      keeperMode: env.KEEPER_PROVIDER_URL ? "configured" : "mock",
    },
    resume: createResumeProvider(env),
    textbook: createTextbookProvider(env),
    goal: createGoalProvider(env),
    teacher: createTeacherProvider(env),
    keeper: createKeeperProvider(env),
    executor: { mode: executorMode as "mock" | "declarations", teaching, model, env },
  };
}

export function runServices(
  pool: Pool, providers: ReturnType<typeof configureWorkers>, signal: AbortSignal,
  report: (error: unknown, lane: "learning" | "keeper" | "exam") => void,
) {
  const checkTeaching = async () => {
    if (providers.executor.mode !== "declarations" || !providers.executor.teaching) return;
    const health = await providers.executor.teaching.health();
    if (!["mock", "declarations"].includes(health.mode)) {
      throw new Error(`Unsupported teaching service mode: ${health.mode}`);
    }
  };
  const startWorker = (lane: "learning" | "keeper") => runWorker(
    pool, providers.resume, signal, (error) => report(error, lane),
    providers.textbook, providers.goal, providers.teacher,
    { lane, keeper: providers.keeper, executor: providers.executor },
  );
  return checkTeaching().then(() => Promise.all([
    startWorker("learning"), startWorker("keeper"),
    runExamClock(pool, signal, (error) => report(error, "exam")),
  ]));
}
