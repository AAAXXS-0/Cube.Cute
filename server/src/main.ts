import { buildApp } from "./app.ts";
import { database } from "./db.ts";
import { configureWorkers, runServices } from "./worker-service.ts";

const host = process.env.HOST ?? "127.0.0.1";
if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
  throw new Error("The fixed demo learner requires a loopback HOST");
}
const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");

const providers = configureWorkers(process.env);
const pool = database();
const learner = process.env.DEV_LEARNER_ID ?? "demo";
const app = buildApp(pool, learner, true);
const stop = new AbortController();
let worker: Promise<unknown> | undefined;

app.addHook("onClose", async () => {
  stop.abort();
  await worker;
  await pool.end();
});

try {
  const { rows } = await pool.query("SELECT 1 FROM learners WHERE id = $1", [learner]);
  if (!rows.length) throw new Error("Run db:migrate and db:seed before starting the demo API");
  await app.listen({ host, port });
  app.log.info(providers.modes, "Study API ready");
  worker = runServices(pool, providers, stop.signal, (error, lane) => {
    if (lane === "exam") app.log.error(error, "Exam clock error");
    else app.log.error({ err: error, lane }, "Job worker error");
  });
  process.once("SIGINT", () => { void app.close(); });
  process.once("SIGTERM", () => { void app.close(); });
} catch (error) {
  await app.close();
  throw error;
}
