"""Drive the teaching step protocol in this process for offline self-tests and reruns.

This client is not a product path. It calls the same pure step functions the application
executor calls over HTTP, and supplies the model itself. It cannot execute teaching tools,
so tool-backed acceptance runs belong to the application executor.
"""

from time import perf_counter

from .model_client import ModelError, model_text
from .protocol import first_step, protocol_step
from .workflow import (
    dump, error_issue, index_by, load_analysis_rows, load_object, object_at, require, response,
    section_analysis_snapshot, validate_response,
)


def execute_workflow(request, model, *, analysis_json="[]", on_section=None, on_model_call=None):
    """Return the business envelope and optionally emit each model call and section checkpoint."""
    object_at(request, "request")
    workflow = request.get("workflow")
    require(workflow in ("textbook_plan", "resume_branch"), "UNKNOWN_WORKFLOW", "workflow", "未知的工作流。")
    carry = {"payload_json": dump(request)}
    state = {"repair_round": 0}

    def step(name, **inputs):
        return protocol_step({"step": name, "repair_round": state["repair_round"], **carry, **inputs})

    def generate(payload):
        started = perf_counter()
        event = {"stage": payload["stage"], "model": model.name}
        if "section_id" in payload:
            event["section_id"] = payload["section_id"]
        try:
            reply = model.chat([{"role": "system", "content": payload["prompt"]},
                                {"role": "user", "content": payload["context_json"]}])
            event["model"] = reply["model"]
            return model_text(reply)
        except ModelError as exc:
            exc.issue.update({key: value for key, value in event.items() if key != "model"})
            event["error"] = exc.issue["code"]
            raise
        finally:
            if on_model_call is not None:
                on_model_call({**event, "duration_ms": round((perf_counter() - started) * 1000)})

    def drive_sections(section_inputs, saved):
        """Analyse every prepared section, reusing the checkpoints that still match this run."""
        try:
            rows = index_by(load_analysis_rows(saved), "section_id", "analysis_json")
        except ValueError:
            return saved
        expected = {load_object(raw, "section_json")["section"]["section_id"] for raw in section_inputs}
        if rows.keys() - expected:
            return saved
        for section_json in section_inputs:
            prepared = load_object(section_json, "section_json")
            section = prepared["section"]
            section_id = section["section_id"]
            row = rows.get(section_id, {})
            previous = row.get("analysis")
            if ("error" not in row and row.get("snapshot") == section_analysis_snapshot(prepared, section)
                    and isinstance(previous, dict) and previous.get("section_id") == section_id
                    and isinstance(previous.get("summary_md"), str) and previous["summary_md"].strip()):
                continue
            analysis = generate(protocol_step({"step": "analyze_section", "section_json": section_json}))
            appended = protocol_step({"step": "append_analysis", "section_json": section_json,
                                      "analysis_output": analysis, "analysis_json": dump(list(rows.values()))})
            rows[section_id] = appended["row"]
            if on_section is not None:
                on_section(appended["row"])
        return dump(list(rows.values()))

    try:
        name = first_step(workflow)
        while True:
            payload = step(name)
            action = payload["action"]
            if action == "generate":
                carry[payload["next_input"]] = generate(payload)
                name = payload["next_step"]
                state["repair_round"] = payload.get("repair_round", state["repair_round"])
            elif action == "continue" and "section_inputs" in payload:
                carry["analysis_json"] = drive_sections(payload["section_inputs"], analysis_json)
                name = "collect_sections"
            else:
                break
    except ModelError as exc:
        return response(workflow, request.get("request_id"), "failed", issues=[exc.issue])
    except ValueError as exc:
        return response(workflow, request.get("request_id"), "failed", issues=[error_issue(exc)])

    result = load_object(payload["result_json"], "result_json")
    if result["outcome"] == "ok":
        validate_response(request, result)
    return result
