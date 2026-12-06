"""Run the teaching steps in the application process using a supplied model."""

from pathlib import Path
from time import perf_counter

from .model_client import ModelError, model_text
from .workflow import (
    dump, index_by, load_analysis_rows, load_object, main, object_at, require, response,
    section_analysis_snapshot, validate_response,
)


LOCAL_WORKFLOW_VERSION = "local-1.0"
PROMPTS = Path(__file__).resolve().parent / "prompts"


def execute_workflow(request, model, *, analysis_json="[]", on_section=None, on_model_call=None):
    """Return the business envelope and optionally emit each new section checkpoint."""
    object_at(request, "request")
    workflow = request.get("workflow")
    require(workflow in ("textbook_plan", "resume_branch"), "UNKNOWN_WORKFLOW", "workflow", "未知的工作流。")
    payload_json = dump(request)

    def step(name, **inputs):
        return main({"step": name, "payload_json": payload_json, **inputs})

    def generate(prompt_name, context_json, *, section_id=None, stage=None):
        stage = stage or prompt_name
        started = perf_counter()
        event = {"stage": stage, "model": model.name}
        if section_id is not None:
            event["section_id"] = section_id
        try:
            prompt = (PROMPTS / f"{prompt_name}.md").read_text(encoding="utf-8")
            reply = model.chat([{"role": "system", "content": prompt}, {"role": "user", "content": context_json}])
            event["model"] = reply["model"]
            return model_text(reply)
        except ModelError as exc:
            exc.issue.update({key: value for key, value in event.items() if key != "model"})
            event["error"] = exc.issue["code"]
            raise
        finally:
            if on_model_call is not None:
                on_model_call({**event, "duration_ms": round((perf_counter() - started) * 1000)})

    try:
        if workflow == "resume_branch":
            stage = step("prepare_resume")
            if stage["action"] == "run":
                draft = generate("resume-branch", stage["context_json"])
                stage = step("finish_resume", draft_json=draft)
        else:
            stage = run_textbook(step, generate, analysis_json, on_section)
    except ModelError as exc:
        request_id = request.get("request_id")
        return response(workflow, request_id, "failed", issues=[exc.issue])

    result = load_object(stage["result_json"], "result_json")
    if result["outcome"] == "ok":
        validate_response(request, result)
    return result


def run_textbook(step, generate, analysis_json, on_section):
    prepared = step("prepare_textbook")
    if prepared["action"] == "done":
        return prepared

    try:
        cached = index_by(load_analysis_rows(analysis_json), "section_id", "analysis_json")
    except ValueError:
        return step("collect_sections", analysis_json=analysis_json)

    sections = [(raw, load_object(raw, "section_json")) for raw in prepared["section_inputs"]]
    if cached.keys() - {data["section"]["section_id"] for _, data in sections}:
        return step("collect_sections", analysis_json=analysis_json)

    for section_json, prepared_section in sections:
        section = prepared_section["section"]
        section_id = section["section_id"]
        row = cached.get(section_id, {})
        previous = row.get("analysis")
        if ("error" not in row and row.get("snapshot") == section_analysis_snapshot(prepared_section, section)
                and isinstance(previous, dict) and previous.get("section_id") == section_id
                and isinstance(previous.get("summary_md"), str) and previous["summary_md"].strip()):
            continue
        analysis = generate("section-analysis", section_json, section_id=section_id)
        appended = main({"step": "append_analysis", "section_json": section_json, "analysis_output": analysis})
        row, = load_analysis_rows(appended["analysis_json"])
        cached[section_id] = row
        if on_section is not None:
            on_section(row)

    collected = step("collect_sections", analysis_json=dump(list(cached.values())))
    if collected["action"] == "done":
        return collected
    draft = generate("textbook-draft", collected["context_json"])
    review = review_textbook(step, generate, draft, allow_repair=True)
    if review["action"] == "repair":
        draft = generate("textbook-draft", review["repair_json"], stage="textbook-repair")
        review = review_textbook(step, generate, draft, allow_repair=False)
    return review


def review_textbook(step, generate, draft, *, allow_repair):
    inputs = {"draft_json": draft, "allow_repair": allow_repair}
    stage = step("prepare_review", **inputs)
    if stage["action"] != "run":
        return stage

    inputs["independent_json"] = generate("textbook-independent", stage["context_json"])
    stage = step("compare_review", **inputs)
    if stage["action"] != "run":
        return stage

    inputs["review_json"] = generate("textbook-review", stage["context_json"])
    return step("finish_textbook", **inputs)
