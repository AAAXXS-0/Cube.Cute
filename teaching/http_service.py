"""Loopback transport for the application executor: declarations, pure steps and result checks."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .protocol import TEACHING_VERSION, protocol_step, protocol_validate
from .teaching_tools import teaching_config
from .workflow import dump, error_issue, load_object, require, text_at


PATHS = ("/config", "/steps", "/validate")


def error_body(code, message, **details):
    return {"error": {"code": code, "message": message, "details": details}}


def contract_failure(error):
    issue = error_issue(error)
    return error_body(issue["code"], issue["message"], path=issue["path"])


def config_data(body, config):
    """The system prompt and the tool declarations for one teaching task."""
    role = text_at(body.get("role"), "role")
    operation = text_at(body.get("operation"), "operation")
    return config(role, operation)


def validate_data(body, validate):
    kind = text_at(body.get("kind"), "kind")
    return validate(kind, body.get("request"), body.get("output"))


def create_server(host, port, *, mode, steps=protocol_step, config=teaching_config, validate=protocol_validate):
    """Serve /health, /config, /steps and /validate on the loopback interface."""
    require(mode in ("mock", "declarations"), "INVALID_MODE", "mode", "mode 须为 mock 或 declarations。")
    info = {"mode": mode, "teaching_version": TEACHING_VERSION}

    class Handler(BaseHTTPRequestHandler):
        def send_json(self, status, value):
            body = dump(value).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def not_found(self):
            self.send_json(404, error_body("NOT_FOUND", "没有此教学服务路径。"))

        def do_GET(self):
            if self.path == "/health":
                self.send_json(200, {"data": info})
            else:
                self.not_found()

        def do_POST(self):
            if self.path not in PATHS:
                self.not_found()
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0:
                    raise ValueError("missing body")
                body = load_object(self.rfile.read(length).decode("utf-8-sig"), "request body")
            except ValueError:
                self.send_json(400, error_body("INVALID_JSON", "请求体需要 JSON 对象。"))
                return

            try:
                if self.path == "/config":
                    data = config_data(body, config)
                elif self.path == "/steps":
                    data = steps(body)
                else:
                    data = validate_data(body, validate)
            except ValueError as exc:
                self.send_json(422, contract_failure(exc))
                return
            self.send_json(200, {"data": data})

    return ThreadingHTTPServer((host, port), Handler)
