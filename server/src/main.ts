import { buildApp } from "./app.ts";
import { database } from "./db.ts";
import { createGoalProvider } from "./goal-provider.ts";
import { runWorker } from "./jobs.ts";
import { createTeacherProvider } from "./teacher-provider.ts";
import { createResumeProvider, createTextbookProvider } from "./workflows.ts";

const host = process.env.HOST ?? "127.0.0.1";
if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
  throw new Error("The fixed demo learner requires a loopback HOST");
}
const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");

const provider = createResumeProvider(process.env);
const textbookProvider = createTextbookProvider(process.env);
const goalProvider = createGoalProvider(process.env);
const teacherProvider = createTeacherProvider(process.env);
const pool = database();
const learner = process.env.DEV_LEARNER_ID ?? "demo";
const app = buildApp(pool, learner, true);
const stop = new AbortController();
let worker: Promise<void> | undefined;

app.addHook("onClose", async () => {
  stop.abort();
  await worker;
  await pool.end();
});

try {
  const { rows } = await pool.query("SELECT 1 FROM learners WHERE id = $1", [learner]);
  if (!rows.length) throw new Error("Run db:migrate and db:seed before starting the demo API");
  await app.listen({ host, port });
  const workflowMode = process.env.WORKFLOW_MODE ?? "mock";
  app.log.info({
    workflowMode, textbookMode: process.env.TEXTBOOK_WORKFLOW_MODE ?? workflowMode,
    goalMode: process.env.GOAL_PROVIDER_URL ? "configured" : "mock",
    teacherMode: process.env.TEACHER_PROVIDER_URL ? "configured" : "mock",
  }, "Study API ready");
  worker = runWorker(
    pool, provider, stop.signal, (error) => app.log.error(error, "Job worker error"),
    textbookProvider, goalProvider, teacherProvider,
  );
  process.once("SIGINT", () => { void app.close(); });
  process.once("SIGTERM", () => { void app.close(); });
} catch (error) {
  await app.close();
  throw error;
}
