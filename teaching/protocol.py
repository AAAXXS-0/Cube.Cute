"""Step protocol for the application executor: pure steps plus the prompts and tools they need."""

from pathlib import Path

from .operations import validate_operation
from .teaching_tools import teaching_config, tool_names
from .workflow import (
    STEPS, dump, error_issue, load_analysis_rows, load_object, main, object_at, request_input, require,
    text_at, validate_response,
)


TEACHING_VERSION = "teaching-1.0"
PROMPTS = Path(__file__).resolve().parent / "prompts"

SECTION_STEPS = ("analyze_section", "append_analysis")
# step -> (role, operation, prompt, next step, input field that receives the generated text)
GENERATE_STEPS = {
    "analyze_section": ("teacher", "textbook_section", "section-analysis", "append_analysis", "analysis_output"),
    "collect_sections": ("teacher", "textbook_draft", "textbook-draft", "prepare_review", "draft_json"),
    "prepare_review": ("teacher", "textbook_independent", "textbook-independent", "compare_review", "independent_json"),
    "compare_review": ("teacher", "textbook_review", "textbook-review", "finish_textbook", "review_json"),
    "prepare_resume": ("teacher", "resume_branch", "resume-branch", "finish_resume", "draft_json"),
}
REPAIR_STEP = ("teacher", "textbook_draft", "textbook-draft", "prepare_review", "draft_json")
# The application may start the resume workflow with the workflow name it already knows.
STEP_ALIASES = {"resume_branch": "prepare_resume"}
FIRST_STEPS = {"textbook_plan": "prepare_textbook", "resume_branch": "prepare_resume"}
PROTOCOL_STEPS = (*SECTION_STEPS, *STEPS)
RESERVED_INPUTS = ("step", "payload_json", "repair_round", "allow_repair")


def first_step(workflow):
    """The step the application calls first for a workflow."""
    require(workflow in FIRST_STEPS, "UNKNOWN_WORKFLOW", "workflow", "未知的工作流。")
    return FIRST_STEPS[workflow]


def step_prompt(prompt_name, role, operation):
    """The step prompt plus the tools the executor may offer for this generation."""
    names = tool_names(role, operation)
    header = ""
    if names:
        header = ("本次可用工具为 " + "、".join(names) + "。需要时先查再答，"
                  "成功读到的来源由应用登记为本次可引用版本。\n\n")
    return header + (PROMPTS / f"{prompt_name}.md").read_text(encoding="utf-8")


def generate_payload(spec, context_json, *, section_id=None, stage=None, repair_round=None):
    role, operation, prompt_name, next_step, next_input = spec
    payload = {
        "action": "generate",
        "stage": stage or prompt_name,
        "prompt": step_prompt(prompt_name, role, operation),
        "context_json": context_json,
        "tools": teaching_config(role, operation)["tools"],
        "next_step": next_step,
        "next_input": next_input,
    }
    if section_id is not None:
        payload["section_id"] = section_id
    if repair_round is not None:
        payload["repair_round"] = repair_round
    return payload


def protocol_step(args):
    """Run one step and describe what the executor does next. Pure: no model, no application data."""
    args = object_at(args, "args")
    name = STEP_ALIASES.get(args.get("step"), args.get("step"))
    require(name in PROTOCOL_STEPS, "UNKNOWN_STEP", "step", "未知的教学步骤。")
    repair_round = args.get("repair_round", 0)
    require(isinstance(repair_round, int) and not isinstance(repair_round, bool) and repair_round >= 0,
            "INVALID_REPAIR_ROUND", "repair_round", "修补轮次须为非负整数。")
    inputs = {key: value for key, value in args.items() if key not in RESERVED_INPUTS}

    if name == "append_analysis":
        prepared = load_object(inputs.get("section_json"), "section_json")
        section = object_at(prepared.get("section"), "section_json.section")
        section_id = text_at(section.get("section_id"), "section_json.section.section_id")
        raw = main({"step": name, **inputs})
        rows = load_analysis_rows(raw["analysis_json"])
        row = next((item for item in rows if item.get("section_id") == section_id), None)
        require(row is not None, "MISSING_ANALYSIS_ROW", "analysis_json", "归一化结果缺少本节条目。")
        return {"action": "continue", "section_id": section_id, "analysis_json": raw["analysis_json"], "row": row}

    if name in SECTION_STEPS:
        raw = main({"step": name, **inputs})
    else:
        request = load_object(args.get("payload_json"), "payload_json")
        request_input(request, STEPS[name][0])
        raw = main({"step": name, "payload_json": dump(request), "allow_repair": repair_round == 0, **inputs})

    action = raw.get("action")
    if action == "run":
        if name == "prepare_textbook":
            return {"action": "continue", "section_inputs": raw["section_inputs"]}
        return generate_payload(GENERATE_STEPS[name], raw["context_json"], section_id=raw.get("section_id"))
    if action == "repair":
        return generate_payload(REPAIR_STEP, raw["repair_json"], stage="textbook-repair",
                                repair_round=repair_round + 1)

    envelope = load_object(raw["result_json"], "result_json")
    if envelope["outcome"] == "needs_source":
        return {"action": "needs_source", "result_json": raw["result_json"], "issues": envelope["issues"]}
    return {"action": "done", "result_json": raw["result_json"]}


def protocol_validate(kind, request, output):
    """Check a business result or an operation output against the teaching rules."""
    kind = text_at(kind, "kind")
    if kind in ("textbook_plan", "resume_branch"):
        try:
            validate_response(object_at(request, "request"), object_at(output, "output"))
        except ValueError as exc:
            return {"outcome": "failed", "issues": [error_issue(exc)]}
        return {"outcome": output["outcome"], "issues": output.get("issues", [])}
    role, _, operation = kind.partition("/")
    require(role in ("teacher", "keeper") and operation, "UNKNOWN_KIND", "kind", "未知的结果类型。")
    return validate_operation(role, operation, object_at(request, "request"), object_at(output, "output"))
