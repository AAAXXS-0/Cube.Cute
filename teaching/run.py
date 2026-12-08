"""Serve the teaching declarations and steps, run offline self-tests, or call an AgentArts deployment."""

import argparse
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
import sys
from time import perf_counter

from .http_service import create_server
from .local_runner import execute_workflow
from .model_client import ChatModel
from .platform_adapter import decode_result, invoke, make_body
from .platform_adapter import read_sse as read_sse
from .protocol import TEACHING_VERSION, protocol_step, protocol_validate
from .teaching_tools import check_citations, teaching_config, tool_evidence, tool_names
from .workflow import dump, load_object, request_input, require, response, validate_response


ROOT = Path(__file__).resolve().parent
SHARED = ROOT / "examples.json"
EXTENDED = ROOT / "fixtures" / "workflow-cases.json"
TEACHING_FIXTURES = ROOT / "fixtures" / "teaching-cases.json"
DOCS_SHARED = ROOT.parent.parent / "Cube.Cute-docs" / "docs" / "development" / "examples.json"


def read_json(path):
    return load_object(Path(path).read_text(encoding="utf-8-sig"), str(path))


def cases():
    examples = read_json(SHARED)
    workflows = examples["workflows"]
    plan = workflows["textbook_plan"]
    resume = workflows["resume_branch"]
    result = {
        "textbook": plan,
        "textbook-missing": plan["missing_source"],
        "textbook-add": examples["goal_flow"]["add_textbook"],
        "resume": resume,
        "resume-alt": resume["alternate"],
    }
    result.update(read_json(EXTENDED))
    for days in (3, 7):
        for with_assessment in (False, True):
            name = f"textbook-{days}" + ("-assessment" if with_assessment else "")
            result[name] = limited_case(plan, name, days, with_assessment)
    for condition in ("empty", "unrelated", "stale"):
        result[f"resume-{condition}"] = branch_fallback_case(resume, condition)
    return result


def tool_cases():
    shared = read_json(SHARED)["tool_cases"]
    return {**shared, **read_json(TEACHING_FIXTURES)["tool_cases"]}


def tool_replay(name, alternate=False):
    available = tool_cases()
    if name not in available:
        raise ValueError(f"未知教学工具用例 {name}，可用 tool-replay 查看。")
    case = available[name]
    calls = deepcopy(case["calls"])
    if alternate:
        switched = False
        for call in calls:
            if "alternate_response" in call:
                call["response"] = call.pop("alternate_response")
                switched = True
        if not switched:
            raise ValueError(f"用例 {name} 没有备用响应。")
    role, operation = case["role"], case["operation"]
    evidence = tool_evidence(role, operation, calls)
    expected = case.get("expected", {})
    if "source_ref" in expected:
        check_citations([expected["source_ref"]], evidence)
    return {
        "mode": "mock", "case": name, "role": role, "operation": operation,
        "offered_tools": list(tool_names(role, operation)), "calls": calls,
        "evidence": evidence, "expected": expected,
    }


def limited_case(baseline, name, days, with_assessment):
    case = {key: deepcopy(baseline[key]) for key in ("request", "expected")}
    request, expected = case["request"], case["expected"]
    request["request_id"] = expected["request_id"] = name.replace("-", "_")
    data = request["input"]
    data.update(intent="limited", days_available=days)
    ttl_ref = data["sections"][1]["source_ref"]
    basis = "当前未提供本课考核资料，采用教材基础安排。"
    selected_nodes = ["unit_1", "unit_2", "unit_3"]
    if with_assessment:
        title = "短教材配套检查的题型和范围"
        assessment_ref = {"kind": "source", "id": "src_network_exam", "revision": 1, "locator": {"section": title}}
        data["assessment_refs"] = [assessment_ref]
        data["source_catalog"].append({
            "id": "src_network_exam", "revision": 1, "title": "自编限时检查范围",
            "sections": [{"title": title, "excerpt_md": "先根据取得时间与 TTL 判定缓存是否到期。能说明递归解析器为何在地址更新后仍可返回缓存。"}],
        })
        basis = "依据已提供的本课检查范围，优先练习 DNS 查询角色和 TTL 判断。"
        selected_nodes = selected_nodes[:2]
    if days < 7:
        expected["result"] = {
            "kind": "study_checklist", "note_md": basis,
            "items": [{"title": "马上练一次 TTL 判断", "reason_md": "先按教材例子的取得时刻和 TTL 计算到期时间，再解释答案来自哪里。", "source_refs": [ttl_ref]}],
        }
    else:
        full_route = expected["result"]["routes"][0]
        expected["result"]["routes"].append({
            **full_route, "kind": "limited", "title": "七天限时路线", "note_md": basis,
            "node_ids": selected_nodes, "counted_node_ids": selected_nodes,
        })
    return case


def branch_fallback_case(baseline, condition):
    case = {key: deepcopy(baseline[key]) for key in ("request", "expected")}
    request, expected = case["request"], case["expected"]
    request["request_id"] = expected["request_id"] = f"req_resume_{condition}"
    data = request["input"]
    branch_ref = next(ref for ref in data["allowed_refs"] if ref["id"] == "rec_s_note")
    if condition == "unrelated":
        data["branch_records"][0]["body_md"] = "我在支线上记了一种命名图片文件的方式。"
        data["branch_records"][0]["refs"] = []
    elif condition == "stale":
        branch_ref["revision"] = 2
    else:
        data["branch_records"] = []
        data["allowed_refs"].remove(branch_ref)
    expected["result"] = {
        "reply_md": "我们沿原问题继续。先区分权威地址更新的时间与解析器原先缓存的时间。",
        "used_refs": [data["focus"]["checkpoint"]["record_ref"]],
        "next_step_md": "以解析器取得旧记录的时刻为起点，标出 TTL 决定的到期时间。",
        "branch_summary": {
            "resolved_points": [],
            "open_questions": ["支线没有可用成果，先弄清解析器取得旧记录的时刻。"],
            "verified_refs": [data["focus"]["checkpoint"]["record_ref"]],
        },
    }
    return case


def check_case(name, case, observed):
    expected = case["expected"]
    want = expected["outcome"]
    if observed["outcome"] != want:
        raise ValueError(f"{name} 预期 {want}，实际 {observed['outcome']}。{dump(observed['issues'])}")
    if want == "needs_source":
        missing = {issue.get("section_id") for issue in expected["issues"]}
        found = {issue.get("section_id") for issue in observed["issues"]}
        require(missing <= found, "FIXTURE_MISSING_SECTION", "issues", "待补材料结果缺少样例指定的原节。")
    if want == "ok" and observed["workflow"] == "resume_branch":
        branch_ids = {record["id"] for record in case["request"]["input"]["branch_records"]}
        want_refs = {(ref["id"], ref["revision"]) for ref in expected["result"]["used_refs"] if ref["id"] in branch_ids}
        used_refs = {(ref["id"], ref["revision"]) for ref in observed["result"]["used_refs"] if ref["id"] in branch_ids}
        require(want_refs == used_refs, "FIXTURE_BRANCH_REF_MISMATCH", "result.used_refs", "续学未使用对照样例所要求的支线记录版本。")


def mock_workflow(request, available):
    workflow = request.get("workflow")
    require(workflow in ("textbook_plan", "resume_branch"), "UNKNOWN_WORKFLOW", "workflow", "未知的工作流。")
    data = request_input(request, workflow)
    for case in available.values():
        fixture = case["request"]
        if fixture["workflow"] == workflow and fixture["input"] == data:
            return {**deepcopy(case["expected"]), "request_id": request["request_id"]}
    return response(workflow, request["request_id"], "failed", issues=[{
        "code": "MOCK_CASE_NOT_FOUND", "message": "请求与现有联调样例不匹配，请选择样例或接入真实模型。",
    }])


def mock_steps(available):
    """Replay the shared fixtures so the application can exercise its executor without a model."""
    def steps(body):
        payload = body.get("payload_json")
        if body.get("step") in ("prepare_textbook", "prepare_resume", "resume_branch") and isinstance(payload, str):
            try:
                request = load_object(payload, "payload_json")
            except ValueError:
                request = None
            if isinstance(request, dict) and request.get("workflow") in ("textbook_plan", "resume_branch"):
                return {"action": "done", "result_json": dump(mock_workflow(request, available))}
        return protocol_step(body)
    return steps


def check_examples_command(args):
    """Compare the shared examples with the docs branch and refuse shadowed tool cases."""
    docs = Path(args.docs) if args.docs else DOCS_SHARED
    if not docs.exists():
        raise ValueError(f"找不到文档仓的共用样例 {docs}，用 --docs 指向 docs/development/examples.json。")
    mine, theirs = SHARED.read_bytes(), docs.read_bytes()
    if mine != theirs:
        same = load_object(mine.decode("utf-8-sig"), str(SHARED)) == load_object(theirs.decode("utf-8-sig"), str(docs))
        detail = "内容相同但字节不同（编码或换行差异）" if same else "内容不同"
        raise ValueError(f"teaching/examples.json 与 {docs} 不一致：{detail}。请从文档仓同步。")
    shadowed = sorted(set(read_json(SHARED)["tool_cases"]) & set(read_json(TEACHING_FIXTURES)["tool_cases"]))
    if shadowed:
        raise ValueError("补充用例与共用样例重名，合并后会被遮蔽：" + "、".join(shadowed) + "。请从 fixtures/teaching-cases.json 删除。")
    return f"共用样例与 {docs} 逐字节一致，补充用例没有遮蔽共用样例。"


def read_body(source):
    if source == "-":
        return load_object(sys.stdin.buffer.read().decode("utf-8-sig"), "stdin")
    return read_json(source)


def execute_command(args):
    if bool(args.case) == bool(args.request_file):
        raise ValueError("请给出一个联调样例名，或使用 --request-file 传业务请求。")
    available = cases() if args.case or args.mock else {}
    case = available.get(args.case)
    if args.case:
        if case is None:
            raise ValueError(f"未知联调样例 {args.case}，可用 python -m teaching.run cases 查看。")
        request = case["request"]
    elif args.request_file == "-":
        request = load_object(sys.stdin.buffer.read().decode("utf-8-sig"), "stdin")
    else:
        request = read_json(args.request_file)

    started = perf_counter()
    calls = []
    if args.mock:
        result = mock_workflow(request, available)
        mode, model_name = "mock", None
    else:
        model = ChatModel.from_env()
        mode, model_name = "offline_model", model.name
        result = execute_workflow(request, model, on_model_call=calls.append)
    if args.receipt:
        receipt = {"mode": mode, "teaching_version": TEACHING_VERSION, "model": model_name,
                   "observed_at": datetime.now(timezone.utc).isoformat(),
                   "duration_ms": round((perf_counter() - started) * 1000), "model_calls": calls,
                   "request": request, "response": result}
        Path(args.receipt).write_text(dump(receipt) + "\n", encoding="utf-8")
    if case is not None:
        check_case(args.case, case, result)
    return dump(result)


def serve_command(args):
    steps = mock_steps(cases()) if args.mock else protocol_step
    mode = "mock" if args.mock else "declarations"
    with create_server(args.host, args.port, mode=mode, steps=steps) as server:
        print(f"Teaching service ({mode}) listening on http://{args.host}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def run(args):
    if args.command == "execute":
        return execute_command(args)
    if args.command == "serve":
        serve_command(args)
        return None
    if args.command == "step":
        return dump(protocol_step(read_body(args.body)))
    if args.command == "validate":
        body = read_body(args.body)
        return dump(protocol_validate(body.get("kind"), body.get("request"), body.get("output")))
    if args.command == "check-examples":
        return check_examples_command(args)
    if args.command == "teaching-config":
        return dump(teaching_config(args.role, args.operation))
    if args.command == "tool-replay":
        if args.case is None:
            return "\n".join(tool_cases())
        return dump(tool_replay(args.case, args.alternate))
    available = cases()
    if args.command == "cases":
        return "\n".join(available)
    case = available.get(args.case)
    if case is None:
        raise ValueError(f"未知联调样例 {args.case}，可用 python -m teaching.run cases 查看。")
    request = case["request"]
    if args.command == "fixture":
        if args.format == "api":
            return dump(make_body(request))
        if args.format == "payload":
            return dump(request)
        return dump(case["expected"])
    if args.command == "verify":
        body = Path(args.response).read_text(encoding="utf-8-sig")
        response, _ = decode_result(body, args.result_path)
        validate_response(request, response)
    else:
        response = invoke(request, args.timeout, args.result_path, args.receipt)
    check_case(args.case, case, response)
    return dump(response)


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("cases", help="list the available fixture names")
    config = sub.add_parser("teaching-config", help="emit the model prompt and tool definitions for a teaching task")
    config.add_argument("role", choices=("teacher", "keeper"))
    config.add_argument("operation")
    replay = sub.add_parser("tool-replay", help="list or verify the A10 mock tool transcripts")
    replay.add_argument("case", nargs="?")
    replay.add_argument("--alternate", action="store_true")
    fixture = sub.add_parser("fixture", help="print a request, API body, or expected (mock) envelope")
    fixture.add_argument("case")
    fixture.add_argument("--format", choices=("payload", "api", "expected"), default="payload")
    verify = sub.add_parser("verify", help="verify a saved JSON or SSE response against a fixture")
    verify.add_argument("case")
    verify.add_argument("response")
    verify.add_argument("--result-path")
    local = sub.add_parser("execute", help="run a teaching workflow with the configured model")
    local.add_argument("case", nargs="?")
    local.add_argument("--request-file", help="read a business request from a JSON file or - for stdin")
    local.add_argument("--mock", action="store_true", help="use exact fixture responses for local integration")
    local.add_argument("--receipt")
    service = sub.add_parser("serve", help="start the HTTP endpoint used by the application worker")
    service.add_argument("--host", default="127.0.0.1")
    service.add_argument("--port", type=int, default=8787)
    service.add_argument("--mock", action="store_true", help="replay the shared fixtures instead of the live declarations")
    step = sub.add_parser("step", help="run one pure teaching step from a JSON body")
    step.add_argument("body", help="JSON file with the step body, or - for stdin")
    validate = sub.add_parser("validate", help="check a teaching result from a JSON body")
    validate.add_argument("body", help="JSON file with kind, request and output, or - for stdin")
    check = sub.add_parser("check-examples", help="compare teaching/examples.json with the docs branch copy")
    check.add_argument("--docs", help="path to docs/development/examples.json")
    remote = sub.add_parser("invoke", help="call a published deployment using its environment configuration")
    remote.add_argument("case")
    remote.add_argument("--result-path")
    remote.add_argument("--timeout", type=float, default=120)
    remote.add_argument("--receipt")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        output = run(args)
        if output is not None:
            print(output)
    except (OSError, UnicodeError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(cli())
