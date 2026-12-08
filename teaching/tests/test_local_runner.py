from contextlib import contextmanager
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from teaching.http_service import create_server
from teaching.local_runner import execute_workflow
from teaching.model_client import ChatModel
from teaching.protocol import TEACHING_VERSION, first_step
from teaching.run import cases, mock_steps
from teaching.workflow import dump, load_object


def analyze(messages):
    section = load_object(messages[-1]["content"], "context")["section"]
    return {"section_id": section["section_id"], "summary_md": section["text_md"]}


def analyze_payload(payload):
    section = load_object(payload["context_json"], "context")["section"]
    return {"section_id": section["section_id"], "summary_md": section["text_md"]}


def plan_replies(sample):
    draft = deepcopy(sample["expected"]["result"])
    review = draft.pop("verification")
    answers = {"answers": [
        {"node_id": node["temp_id"], "activity_id": activity["id"], "solution_md": activity["solution_md"]}
        for node in draft["nodes"] for activity in node["activities"]
    ], "exam_answers": [
        {"exam_node_id": exam["temp_id"], "item_id": item["id"], "solution_md": item["solution_md"]}
        for exam in draft.get("exam_nodes") or [] for item in exam["exam_items"]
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


def drive(address, request, replies, *, sections=None, calls=None):
    """Act as the application executor: call /steps, run the scripted model, keep the section products."""
    pending = iter(replies)
    carry = {"payload_json": dump(request)}
    saved = dict(sections or {})
    name = first_step(request["workflow"])
    repair_round = 0

    def generate(payload):
        value = next(pending)
        if callable(value):
            value = value(payload)
        if calls is not None:
            calls.append(payload["stage"])
        return dump(value)

    while True:
        data = post_json(address, "/steps", {"step": name, "repair_round": repair_round, **carry})["data"]
        if data["action"] == "generate":
            carry[data["next_input"]] = generate(data)
            name = data["next_step"]
            repair_round = data.get("repair_round", repair_round)
        elif data["action"] == "continue" and "section_inputs" in data:
            for section_json in data["section_inputs"]:
                section_id = load_object(section_json, "section_json")["section"]["section_id"]
                if section_id in saved:
                    continue
                analysis = generate(post_json(address, "/steps", {"step": "analyze_section",
                                                                 "section_json": section_json})["data"])
                appended = post_json(address, "/steps", {
                    "step": "append_analysis", "section_json": section_json, "analysis_output": analysis,
                    "analysis_json": dump(list(saved.values())),
                })["data"]
                saved[section_id] = appended["row"]
            carry["analysis_json"] = dump(list(saved.values()))
            name = "collect_sections"
        else:
            return load_object(data["result_json"], "result_json"), saved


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


class Protocol(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.samples = cases()

    def test_health_and_config(self):
        with running(create_server("127.0.0.1", 0, mode="declarations")) as address:
            with urlopen(address + "/health", timeout=5) as reply:
                health = load_object(reply.read().decode("utf-8"), "health")["data"]
            self.assertEqual(health, {"mode": "declarations", "teaching_version": TEACHING_VERSION})
            config = post_json(address, "/config", {"role": "teacher", "operation": "ask"})["data"]
            self.assertTrue(config["system_prompt"].startswith("本次角色为 teacher，操作为 ask。"))
            self.assertEqual([tool["name"] for tool in config["tools"]], [
                "search_study_records", "read_reference", "get_learning_state", "search_learner_statements",
                "list_relations", "get_focus_origin",
            ])
            for body, status in ((b"{", 400), ({"role": "teacher", "operation": "nope"}, 422)):
                with self.assertRaises(HTTPError) as failure:
                    post(address, "/config", body)
                self.assertEqual(failure.exception.code, status)
            with self.assertRaises(HTTPError) as failure:
                post(address, "/workflows", {"request": {}})
            self.assertEqual(failure.exception.code, 404)

    def test_steps_are_pure_and_validate_checks_the_result(self):
        sample = self.samples["resume-alt"]
        body = {"step": "resume_branch", "payload_json": dump(sample["request"])}
        with running(create_server("127.0.0.1", 0, mode="declarations")) as address:
            prepared = post_json(address, "/steps", body)["data"]
            self.assertEqual(prepared, post_json(address, "/steps", body)["data"])
            self.assertEqual(prepared["action"], "generate")
            self.assertEqual((prepared["next_step"], prepared["next_input"]), ("finish_resume", "draft_json"))
            self.assertIn("返回原处续学", prepared["prompt"])
            self.assertTrue(prepared["tools"])
            finished = post_json(address, "/steps", {
                "step": "finish_resume", "payload_json": dump(sample["request"]),
                "draft_json": dump(sample["expected"]["result"]),
            })["data"]
            self.assertEqual(finished["action"], "done")
            result = load_object(finished["result_json"], "result_json")
            self.assertEqual(result, sample["expected"])
            verdict = post_json(address, "/validate", {
                "kind": "resume_branch", "request": sample["request"], "output": result})["data"]
            self.assertEqual(verdict, {"outcome": "ok", "issues": []})
            for path, payload, status in (
                ("/steps", {"step": "unknown", "payload_json": "{}"}, 422),
                ("/validate", {"kind": "teacher/unknown", "request": {}, "output": {}}, 422),
            ):
                with self.assertRaises(HTTPError) as failure:
                    post(address, path, payload)
                self.assertEqual(failure.exception.code, status)

    def test_application_executor_drives_the_plan_and_matches_the_offline_runner(self):
        sample = self.samples["textbook"]
        draft, answers, review = plan_replies(sample)
        calls = []
        with running(create_server("127.0.0.1", 0, mode="declarations")) as address:
            result, sections = drive(address, sample["request"],
                                     [analyze_payload, analyze_payload, analyze_payload, draft, answers, review],
                                     calls=calls)
        self.assertEqual(result, sample["expected"])
        self.assertEqual(calls, ["section-analysis"] * 3 + [
            "textbook-draft", "textbook-independent", "textbook-review"])
        self.assertEqual(sorted(sections), ["sec_1", "sec_2", "sec_3"])

        model = ScriptedModel([analyze, analyze, analyze, draft, answers, review])
        self.assertEqual(execute_workflow(sample["request"], model), result)

    def test_saved_section_products_are_not_rerun(self):
        sample = self.samples["textbook"]
        draft, answers, review = plan_replies(sample)
        with running(create_server("127.0.0.1", 0, mode="declarations")) as address:
            first, sections = drive(address, sample["request"],
                                    [analyze_payload, analyze_payload, analyze_payload, draft, answers, review])
            calls = []
            second, _ = drive(address, sample["request"], [draft, answers, review], sections=sections, calls=calls)
        self.assertEqual(first, second)
        self.assertEqual(calls, ["textbook-draft", "textbook-independent", "textbook-review"])

    def test_mock_mode_replays_the_shared_fixtures(self):
        sample = self.samples["resume-alt"]
        with running(create_server("127.0.0.1", 0, mode="mock", steps=mock_steps(cases()))) as address:
            with urlopen(address + "/health", timeout=5) as reply:
                self.assertEqual(load_object(reply.read().decode("utf-8"), "health")["data"]["mode"], "mock")
            data = post_json(address, "/steps", {
                "step": "prepare_resume", "payload_json": dump(sample["request"])})["data"]
        self.assertEqual(data["action"], "done")
        self.assertEqual(load_object(data["result_json"], "result_json"), sample["expected"])


class ModelTransport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.samples = cases()

    def test_offline_runner_calls_the_configured_model_service(self):
        sample = self.samples["resume-alt"]
        with provider([sample["expected"]["result"]]) as (model, calls):
            observed = execute_workflow(sample["request"], model)
        self.assertEqual(observed, sample["expected"])

        self.assertEqual(len(calls), 1)
        path, authentication, body = calls[0]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertEqual(authentication, "Bearer local-test-key")
        self.assertEqual(body["model"], "requested-model")
        self.assertEqual(body["response_format"], {"type": "json_object"})
        self.assertFalse(body["stream"])
        self.assertIn("返回原处续学", body["messages"][0]["content"])

    def test_model_failure_becomes_a_retryable_issue_and_the_checkpoint_survives(self):
        sample = self.samples["textbook"]
        draft, answers, review = plan_replies(sample)
        checkpoints = []
        with provider([analyze, 503]) as (model, _):
            observed = execute_workflow(sample["request"], model, on_section=checkpoints.append)
        self.assertEqual(observed["outcome"], "failed")
        issue = observed["issues"][0]
        self.assertEqual((issue["code"], issue["stage"], issue["section_id"], issue["retryable"]),
                         ("MODEL_HTTP_ERROR", "section-analysis", "sec_2", True))
        self.assertEqual([row["section_id"] for row in checkpoints], ["sec_1"])

        with provider([analyze, analyze, draft, answers, review]) as (model, calls):
            retried = execute_workflow(sample["request"], model, analysis_json=dump(checkpoints))
        self.assertEqual(retried, sample["expected"])
        self.assertEqual(len(calls), 5)


if __name__ == "__main__":
    unittest.main()
