"""AgentArts transport for calling a published workflow."""

from datetime import datetime, timezone
import math
import os
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

from .workflow import dump, load_object, validate_response

def make_body(request):
    return {"inputs": {"payload_json": dump(request)}}


def read_sse(data):
    terminal = None
    parts = []
    for raw_line in [*data.split("\n"), ""]:
        line = raw_line.rstrip("\r")
        if line.startswith("data:"):
            parts.append(line.removeprefix("data:").lstrip(" "))
        elif not line and parts:
            event = "\n".join(parts)
            if event != "[DONE]":
                record = load_object(event, "SSE data")
                if record.get("event") == "workflow_finished":
                    terminal = record
            parts.clear()
    if terminal is None:
        raise ValueError("SSE 响应缺少 workflow_finished 终态事件。")
    return terminal


def decode_result(body, result_path=None):
    if body.lstrip().startswith("{"):
        wrapper = load_object(body, "response")
    else:
        wrapper = read_sse(body)
    runtime = wrapper.get("data", wrapper)
    if not isinstance(runtime, dict):
        runtime = {}
    if wrapper.get("event") == "workflow_finished":
        status = runtime.get("status", {})
        if not isinstance(status, dict) or status.get("desc") != "succeeded":
            raise ValueError("AgentArts 终态执行未成功，请按控制台执行 ID 查看运行日志。")

    if result_path:
        value = wrapper
        for part in result_path.split("."):
            if not isinstance(value, dict) or part not in value:
                raise ValueError("指定的响应路径缺少字段，请检查本部署的真实响应。")
            value = value[part]
    elif "schema_version" in wrapper:
        return wrapper, None
    elif "result_json" in wrapper:
        value = wrapper["result_json"]
    else:
        outputs = runtime.get("outputs", {})
        fields = outputs.get("user_fields", {}) if isinstance(outputs, dict) else {}
        value = fields.get("result_json") if isinstance(fields, dict) else None
        if value is None:
            raise ValueError("没有找到 result_json，请按部署回执指定 --result-path。")
    return load_object(value, "result_json"), runtime.get("execution_id")


def invoke(request, timeout, result_path, receipt_path):
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("请求超时须为大于 0 的秒数。")
    prefix = "AGENTARTS_" + request["workflow"].upper()
    url = os.environ.get(f"{prefix}_URL", "")
    secret = os.environ.get(f"{prefix}_API_KEY")
    extra_headers = os.environ.get(f"{prefix}_HEADERS_JSON")
    deployment = os.environ.get(f"{prefix}_DEPLOYMENT")
    if urlsplit(url).scheme != "https" or not urlsplit(url).netloc:
        raise ValueError(f"请在 {prefix}_URL 填写控制台的 HTTPS 调用端点。")
    if not secret and not extra_headers:
        raise ValueError(f"请通过团队密钥渠道配置 {prefix}_API_KEY 或 {prefix}_HEADERS_JSON。")
    if receipt_path and not deployment:
        raise ValueError(f"生成真实回执前请配置 {prefix}_DEPLOYMENT。")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "X-Invoke-Mode": "published",
        "X-Request-Id": request["request_id"],
        "x-hw-agentarts-session-id": uuid4().hex,
    }
    if secret:
        headers["Authorization"] = f"Bearer {secret}"
    if extra_headers:
        overrides = load_object(extra_headers, "deployment headers")
        if not all(isinstance(value, str) for value in overrides.values()):
            raise ValueError("部署 header 的值须为字符串。")
        headers.update(overrides)
    call = Request(url, data=dump(make_body(request)).encode("utf-8"), headers=headers, method="POST")
    started = time.perf_counter()
    try:
        with urlopen(call, timeout=timeout) as reply:
            body = reply.read().decode("utf-8-sig")
    except HTTPError as exc:
        raise ValueError(f"AgentArts HTTP {exc.code}，请核对部署、鉴权和控制台日志。") from exc
    except (URLError, TimeoutError) as exc:
        raise ValueError("AgentArts 请求无法完成，请核对网络与超时后用同一输入重试。") from exc
    duration_ms = round((time.perf_counter() - started) * 1000)
    response, execution_id = decode_result(body, result_path or os.environ.get(f"{prefix}_RESULT_PATH"))
    validate_response(request, response)
    if receipt_path:
        receipt = {
            "mode": "agentarts", "deployment": deployment, "execution_id": execution_id,
            "observed_at": datetime.now(timezone.utc).isoformat(), "duration_ms": duration_ms,
            "request": request, "response": response,
        }
        Path(receipt_path).write_text(dump(receipt) + "\n", encoding="utf-8")
    return response
