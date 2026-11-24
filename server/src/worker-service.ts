import type { Pool } from "pg";
import { runExamClock } from "./exams.ts";
import { createGoalProvider } from "./goal-provider.ts";
import { runWorker } from "./jobs.ts";
import { createKeeperProvider } from "./keeper.ts";
import { createTeacherProvider } from "./teacher-provider.ts";
import { createResumeProvider, createTextbookProvider } from "./workflows.ts";

export function configureWorkers(env: NodeJS.ProcessEnv) {
  const workflowMode = env.WORKFLOW_MODE ?? "mock";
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
  };
}

export function runServices(
  pool: Pool, providers: ReturnType<typeof configureWorkers>, signal: AbortSignal,
  report: (error: unknown, lane: "learning" | "keeper" | "exam") => void,
) {
  const startWorker = (lane: "learning" | "keeper") => runWorker(
    pool, providers.resume, signal, (error) => report(error, lane),
    providers.textbook, providers.goal, providers.teacher, { lane, keeper: providers.keeper },
  );
  return Promise.all([
    startWorker("learning"), startWorker("keeper"),
    runExamClock(pool, signal, (error) => report(error, "exam")),
  ]);
}
