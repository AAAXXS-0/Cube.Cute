"""Configurable chat transport for the team's local teaching executor."""

import math
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from .workflow import dump, load_object


class ModelError(Exception):
    def __init__(self, code, message, retryable=False):
        super().__init__(message)
        self.issue = {"code": code, "message": message, "retryable": retryable}


class ChatModel:
    def __init__(self, base_url, name, *, api_key=None, timeout=120, json_mode=True):
        parsed = urlsplit(base_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.query or parsed.fragment:
            raise ValueError("TEACHING_MODEL_BASE_URL 需要模型服务的 HTTP(S) 基础地址，例如 http://127.0.0.1:11434/v1。")
        if not name.strip():
            raise ValueError("请在 TEACHING_MODEL 配置模型名称。")
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("TEACHING_MODEL_TIMEOUT_SECONDS 须为大于 0 的秒数。")
        self.endpoint = base_url.rstrip("/") + "/chat/completions"
        self.name = name.strip()
        self.api_key = api_key
        self.timeout = timeout
        self.json_mode = json_mode

    @classmethod
    def from_env(cls):
        json_mode = os.environ.get("TEACHING_MODEL_JSON_MODE", "1")
        if json_mode not in ("0", "1"):
            raise ValueError("TEACHING_MODEL_JSON_MODE 可设为 1 或 0。")
        return cls(
            os.environ.get("TEACHING_MODEL_BASE_URL", ""),
            os.environ.get("TEACHING_MODEL", ""),
            api_key=os.environ.get("TEACHING_MODEL_API_KEY"),
            timeout=float(os.environ.get("TEACHING_MODEL_TIMEOUT_SECONDS", "120")),
            json_mode=json_mode == "1",
        )

    def chat(self, messages):
        payload = {"model": self.name, "messages": messages, "stream": False}
        if self.json_mode:
            payload["response_format"] = {"type": "json_object"}
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = Request(self.endpoint, data=dump(payload).encode("utf-8"), headers=headers, method="POST")
        try:
            with urlopen(request, timeout=self.timeout) as reply:
                raw = reply.read()
        except HTTPError as exc:
            retryable = exc.code in (408, 429) or 500 <= exc.code < 600
            raise ModelError("MODEL_HTTP_ERROR", f"模型接口返回 HTTP {exc.code}。请检查模型配置或服务状态。", retryable) from exc
        except (URLError, TimeoutError, OSError) as exc:
            cause = exc.reason if isinstance(exc, URLError) else exc
            if isinstance(cause, TimeoutError):
                raise ModelError("MODEL_TIMEOUT", "模型调用超时，可以基于同一任务快照重试。", True) from exc
            raise ModelError("MODEL_UNAVAILABLE", "无法连接模型服务，请检查服务地址和运行状态。", True) from exc

        try:
            response = load_object(raw.decode("utf-8-sig"), "model response")
            choice = response["choices"][0]
            message = choice["message"]
            if not isinstance(message, dict):
                raise ValueError("message is not an object")
        except (ValueError, TypeError, KeyError, IndexError) as exc:
            raise ModelError("INVALID_MODEL_RESPONSE", "模型服务没有返回可用的 Chat Completions 消息。") from exc
        if choice.get("finish_reason") == "length":
            raise ModelError("MODEL_OUTPUT_TRUNCATED", "模型的输出被截断，请缩小任务或调整模型输出上限。")
        return {"model": response.get("model") or self.name, "message": message}


def model_text(reply):
    content = reply["message"].get("content")
    if not isinstance(content, str) or not content.strip():
        raise ModelError("EMPTY_MODEL_OUTPUT", "模型没有返回教学结果。")
    return content
