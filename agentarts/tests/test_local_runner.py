from contextlib import contextmanager
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from agentarts.http_service import create_server
from agentarts.local_runner import execute_workflow
from agentarts.model_client import ChatModel
from agentarts.run import cases
from agentarts.workflow import dump, load_object


def analyze(messages):
    section = load_object(messages[-1]["content"], "context")["section"]
    return {"section_id": section["section_id"], "summary_md": section["text_md"]}


def plan_replies(sample):
    draft = deepcopy(sample["expected"]["result"])
    review = draft.pop("verification")
    answers = {"answers": [
        {"node_id": node["temp_id"], "activity_id": activity["id"], "solution_md": activity["solution_md"]}
        for node in draft["nodes"] for activity in node["activities"]
    ], "issues": []}
    return draft, answers, review


class ScriptedModel:
    name = "scripted-model"

    def __init__(self, replies):
        self.replies = iter(replies)
        self.messages = []

    def chat(self, messages):
        self.messages.append(messages)
        value = next(self.replies)
        if callable(value):
            value = value(messages)
        return {"model": self.name, "message": {"content": dump(value)}}


@contextmanager
def running(server):
    with server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


@contextmanager
def provider(replies):
    pending = iter(replies)
    calls = []

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            body = load_object(raw.decode("utf-8"), "body")
            calls.append((self.path, self.headers.get("Authorization"), body))
            reply = next(pending)
            if isinstance(reply, int):
                self.send_error(reply)
                return
            if callable(reply):
                reply = reply(body["messages"])
            result = {"choices": [{"message": {"content": dump(reply)}, "finish_reason": "stop"}],
                      "model": "provider-model-version"}
            encoded = dump(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

    with running(ThreadingHTTPServer(("127.0.0.1", 0), Provider)) as address:
        yield ChatModel(address + "/v1", "requested-model", api_key="local-test-key", timeout=3), calls


def post(address, path, body):
    raw = body if isinstance(body, bytes) else dump(body).encode("utf-8")
    return urlopen(Request(address + path, data=raw, headers={"Content-Type": "application/json"}), timeout=5)


def post_json(address, path, body):
    with post(address, path, body) as reply:
        return load_object(reply.read().decode("utf-8"), "HTTP response")


class LocalWorkflows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.samples = cases()

    def test_resume_uses_each_snapshot_and_rejects_other_snapshot_citations(self):
        for name in ("resume", "resume-alt", "resume-stale"):
            with self.subTest(name=name):
                sample = self.samples[name]
                model = ScriptedModel([sample["expected"]["result"]])
                observed = execute_workflow(sample["request"], model)
                self.assertEqual(observed, sample["expected"])
                self.assertEqual(len(model.messages), 1)

        sample = self.samples["resume"]
        model = ScriptedModel([self.samples["resume-alt"]["expected"]["result"]])
        observed = execute_workflow(sample["request"], model)
        self.assertEqual(observed["request_id"], sample["request"]["request_id"])
        self.assertEqual(observed["outcome"], "failed")
        self.assertEqual(observed["issues"][0]["code"], "REF_OUTSIDE_SNAPSHOT")

    def test_missing_material_never_reaches_model(self):
        sample = self.samples["textbook-missing"]
        model = ScriptedModel([])
        observed = execute_workflow(sample["request"], model)
        self.assertEqual(observed["outcome"], "needs_source")
        self.assertEqual(observed["issues"][0]["section_id"], "sec_2")
        self.assertEqual(model.messages, [])

    def test_textbook_rechecks_repair_independently(self):
        sample = self.samples["textbook"]
        draft, answers, review = plan_replies(sample)
        incomplete = {**answers, "answers": answers["answers"][:-1]}
        model = ScriptedModel([analyze, analyze, analyze, draft, incomplete, draft, answers, review])
        calls = []
        observed = execute_workflow(sample["request"], model, on_model_call=calls.append)
        self.assertEqual(observed, sample["expected"])
        self.assertEqual([item["stage"] for item in calls], [
            "section-analysis", "section-analysis", "section-analysis", "textbook-draft",
            "textbook-independent", "textbook-repair", "textbook-independent", "textbook-review",
        ])
        self.assertEqual([item["section_id"] for item in calls[:3]], ["sec_1", "sec_2", "sec_3"])
        for index in (4, 6):
            self.assertNotIn('"solution_md"', model.messages[index][1]["content"])
        repair = load_object(model.messages[5][1]["content"], "repair context")
        self.assertEqual(repair["issues"][0]["code"], "INCOMPLETE_INDEPENDENT_CHECK")

        model = ScriptedModel([analyze, analyze, analyze, draft, incomplete, draft, incomplete])
        observed = execute_workflow(sample["request"], model)
        self.assertEqual(observed["outcome"], "failed")
        self.assertEqual(observed["issues"][0]["code"], "INCOMPLETE_INDEPENDENT_CHECK")

    def test_revised_material_reruns_one_section(self):
        sample = deepcopy(self.samples["textbook"])
        draft, answers, review = plan_replies(sample)
        checkpoints = []
        model = ScriptedModel([analyze, analyze, analyze, draft, answers, review])
        execute_workflow(sample["request"], model, on_section=checkpoints.append)

        revised = sample["request"]["input"]["sections"][1]
        original_ref = dump(revised["source_ref"])
        revised["source_ref"]["revision"] += 1
        revised["text_md"] = "新版本示例。"
        draft = load_object(dump(draft).replace(original_ref, dump(revised["source_ref"])), "revised draft")
        refreshed = []
        model = ScriptedModel([analyze, draft, answers, review])
        observed = execute_workflow(sample["request"], model, analysis_json=dump(checkpoints), on_section=refreshed.append)
        self.assertEqual(observed["outcome"], "ok")
        self.assertEqual(len(refreshed), 1)
        self.assertEqual(refreshed[0]["section_id"], "sec_2")
        self.assertEqual(refreshed[0]["snapshot"]["source_ref"], revised["source_ref"])
        self.assertEqual(refreshed[0]["analysis"]["summary_md"], revised["text_md"])


class LocalHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.samples = cases()

    def test_business_envelope_passes_between_application_and_model_http(self):
        sample = self.samples["resume-alt"]
        with provider([sample["expected"]["result"]]) as (model, calls):
            def execute(request, **options):
                return execute_workflow(request, model, **options)

            with running(create_server("127.0.0.1", 0, execute, mode="local_model")) as address:
                with urlopen(address + "/health", timeout=5) as reply:
                    self.assertEqual(load_object(reply.read().decode("utf-8"), "health")["data"]["mode"], "local_model")
                self.assertEqual(post_json(address, "/workflows", sample["request"]), sample["expected"])
                for value, status in ((b"{", 400), ({"workflow": "unknown"}, 422)):
                    with self.assertRaises(HTTPError) as failure:
                        post(address, "/workflows", value)
                    with failure.exception as reply:
                        self.assertEqual(reply.code, status)

        self.assertEqual(len(calls), 1)
        path, authentication, body = calls[0]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertEqual(authentication, "Bearer local-test-key")
        self.assertEqual(body["model"], "requested-model")
        self.assertEqual(body["response_format"], {"type": "json_object"})
        self.assertFalse(body["stream"])

    def test_application_can_save_events_and_restart_from_checkpoint(self):
        sample = self.samples["textbook"]
        draft, answers, review = plan_replies(sample)
        with provider([analyze, 503, analyze, analyze, draft, answers, review]) as (model, calls):
            def execute(request, **options):
                return execute_workflow(request, model, **options)

            with running(create_server("127.0.0.1", 0, execute, mode="local_model")) as address:
                body = {"request": sample["request"]}
                with post(address, "/workflows/events", body) as reply:
                    self.assertEqual(reply.headers.get_content_type(), "application/x-ndjson")
                    events = [load_object(line.decode("utf-8"), "event") for line in reply]
                self.assertEqual([event["event"] for event in events], ["started", "model_call", "section", "model_call", "result"])
                self.assertEqual(events[1]["data"]["model"], "provider-model-version")
                self.assertEqual(events[-1]["data"]["outcome"], "failed")
                issue = events[-1]["data"]["issues"][0]
                self.assertEqual((issue["code"], issue["stage"], issue["section_id"]), ("MODEL_HTTP_ERROR", "section-analysis", "sec_2"))
                self.assertTrue(issue["retryable"])
                body["section_analyses"] = [events[2]["data"]]

                with post(address, "/workflows/events", body) as reply:
                    retry = [load_object(line.decode("utf-8"), "event") for line in reply]

        self.assertEqual([item["data"]["section_id"] for item in retry if item["event"] == "section"], ["sec_2", "sec_3"])
        self.assertEqual(retry[-1], {"event": "result", "data": sample["expected"]})
        self.assertEqual(len(calls), 7)


if __name__ == "__main__":
    unittest.main()
