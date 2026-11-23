import { ApiError } from "./model.ts";

export function jsonTeachingProvider<Input>(
  endpoint: string, auth: string | undefined, operation: string, invalidCode = "WORKFLOW_INVALID",
) {
  if (new URL(endpoint).protocol !== "https:") throw new Error("Teaching provider URL must use HTTPS");
  return async (request: Input): Promise<unknown> => {
    const signal = AbortSignal.timeout(30_000);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        signal,
        redirect: "error",
        headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new ApiError(502, "WORKFLOW_UNAVAILABLE", `${operation}服务不可用`);
      return await response.json();
    } catch (error) {
      if (signal.aborted) throw new ApiError(504, "WORKFLOW_TIMEOUT", `${operation}超时，可以重试`);
      if (error instanceof ApiError) throw error;
      if (error instanceof SyntaxError) throw new ApiError(502, invalidCode, `${operation}响应不是有效 JSON`);
      throw new ApiError(502, "WORKFLOW_UNAVAILABLE", `无法连接${operation}服务`);
    }
  };
}
