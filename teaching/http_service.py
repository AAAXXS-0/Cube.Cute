"""Loopback transport for application workers that call the teaching package over HTTP."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .local_runner import LOCAL_WORKFLOW_VERSION
from .workflow import array_at, dump, error_issue, load_object, object_at


def error_body(code, message, **details):
    return {"error": {"code": code, "message": message, "details": details}}


def contract_failure(error):
    issue = error_issue(error)
    return error_body(issue["code"], issue["message"], path=issue["path"])


def create_server(host, port, execute, *, mode):
    info = {"mode": mode, "workflow_version": LOCAL_WORKFLOW_VERSION}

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
            if self.path not in ("/workflows", "/workflows/events"):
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

            if self.path == "/workflows/events":
                try:
                    request = object_at(body.get("request"), "request")
                    saved = array_at(body.get("section_analyses", []), "section_analyses")
                except ValueError as exc:
                    self.send_json(422, contract_failure(exc))
                    return
                self.send_events(request, saved)
                return

            try:
                result = execute(body)
            except ValueError as exc:
                self.send_json(422, contract_failure(exc))
                return
            self.send_json(200, result)

        def send_events(self, request, saved):
            def emit(event, data):
                self.wfile.write((dump({"event": event, "data": data}) + "\n").encode("utf-8"))
                self.wfile.flush()

            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                self.send_header("Connection", "close")
                self.end_headers()
                emit("started", info)
                try:
                    result = execute(request, analysis_json=dump(saved),
                                     on_section=lambda row: emit("section", row),
                                     on_model_call=lambda call: emit("model_call", call))
                except ValueError as exc:
                    emit("error", contract_failure(exc)["error"])
                else:
                    emit("result", result)
            except (BrokenPipeError, ConnectionResetError):
                return

    return ThreadingHTTPServer((host, port), Handler)
