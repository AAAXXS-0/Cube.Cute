"""Output rules for the teaching operations the application executor runs."""

import re

from .workflow import (
    FEEDBACK_CATEGORIES, INDEPENDENCE, RECORD_KINDS, RELATION_KINDS, SEVERITIES,
    contract_error, error_issue, ids_at, object_at, objects_at, ref_key, refs_at, require, revision_at, text_at,
)


HTML_TAG = re.compile(r"<[a-zA-Z/][^>]*>")
BLOCKING_ISSUE_CODES = ("MISSING_SOURCE", "MISSING_CONTENT", "UNREADABLE_CONTENT")


def allowed_refs(request):
    """The versions the application registered for this task, input plus successful tool reads."""
    return refs_at(object_at(request, "request").get("allowed_refs", []), "request.allowed_refs")


def check_feedback(value, path, allowed):
    for index, item in enumerate(objects_at(value, path)):
        item_path = f"{path}[{index}]"
        ref_key(item.get("target_record_ref"), f"{item_path}.target_record_ref")
        require(item.get("category") in FEEDBACK_CATEGORIES, "INVALID_FEEDBACK_CATEGORY", item_path,
                "未知的反馈类别。")
        require(item.get("severity") in SEVERITIES, "INVALID_FEEDBACK_SEVERITY", item_path, "未知的反馈严重程度。")
        if "anchor_quote" in item:
            text_at(item["anchor_quote"], f"{item_path}.anchor_quote")
        text_at(item.get("hint_md"), f"{item_path}.hint_md")
        if "explanation_md" in item:
            text_at(item["explanation_md"], f"{item_path}.explanation_md")
        refs_at(item.get("refs", []), f"{item_path}.refs", allowed)


def check_evidence(value, path, allowed):
    for index, item in enumerate(objects_at(value, path)):
        item_path = f"{path}[{index}]"
        ref_key(item.get("target_node_ref"), f"{item_path}.target_node_ref")
        text_at(item.get("objective_id"), f"{item_path}.objective_id")
        refs_at([item.get("record_ref")], f"{item_path}.record_ref", allowed)
        require(item.get("independence") in INDEPENDENCE, "INVALID_INDEPENDENCE", item_path, "未知的独立程度。")
        text_at(item.get("demonstrated"), f"{item_path}.demonstrated")
        text_at(item.get("assessment_md"), f"{item_path}.assessment_md")


def check_suggestions(value, path, allowed):
    for index, item in enumerate(objects_at(value, path)):
        item_path = f"{path}[{index}]"
        text_at(item.get("reason_md"), f"{item_path}.reason_md")
        refs_at(item.get("refs", []), f"{item_path}.refs", allowed)


def check_reply(output, allowed):
    text_at(output.get("reply_md"), "output.reply_md")
    refs_at(output.get("used_refs", []), "output.used_refs", allowed)
    check_feedback(output.get("feedback", []), "output.feedback", allowed)
    check_evidence(output.get("evidence", []), "output.evidence", allowed)
    check_suggestions(output.get("suggestions", []), "output.suggestions", allowed)


def reply_operation(request, output):
    check_reply(object_at(output, "output"), allowed_refs(request))


def exam_rules_operation(request, output):
    output = object_at(output, "output")
    text_at(output.get("reply_md"), "output.reply_md")
    require(not output.get("used_refs"), "EXAM_RULES_CITATION", "output.used_refs", "考中规则问答不引用教学资料。")
    for field in ("feedback", "evidence", "suggestions"):
        require(not output.get(field), "EXAM_RULES_TEACHING_OUTPUT", f"output.{field}", "考中规则问答只回答本场规则。")


def pick_expression_operation(request, output):
    output = object_at(output, "output")
    picked = output.get("record_ref")
    if picked not in (None, ""):
        ref_key(picked, "output.record_ref")
    text_at(output.get("reason_md"), "output.reason_md")


def relation_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    ref_key(output.get("target_node_ref"), "output.target_node_ref")
    if "knowledge_point_id" in output:
        text_at(output["knowledge_point_id"], "output.knowledge_point_id")
    require(output.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", "output.relation_kind",
            "未知的跨图关系类型。")
    text_at(output.get("reason_md"), "output.reason_md")
    refs_at(output.get("source_refs"), "output.source_refs", allowed, nonempty=True)


def review_related_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    text_at(output.get("hint_id"), "output.hint_id")
    require(output.get("decision") in ("keep", "retract"), "INVALID_HINT_DECISION", "output.decision",
            "复核结论须为 keep 或 retract。")
    text_at(output.get("reason_md"), "output.reason_md")
    if "correction_md" in output:
        text_at(output["correction_md"], "output.correction_md")
    refs_at(output.get("source_refs", []), "output.source_refs", allowed)


def recurring_misconception_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    text_at(output.get("concept_md"), "output.concept_md")
    for index, item in enumerate(objects_at(output.get("occurrences", []), "output.occurrences")):
        item_path = f"output.occurrences[{index}]"
        refs_at([item.get("record_ref")], f"{item_path}.record_ref", allowed)
        ref_key(item.get("node_ref"), f"{item_path}.node_ref")
        if "feedback_ref" in item:
            refs_at([item["feedback_ref"]], f"{item_path}.feedback_ref", allowed)
        require(item.get("category") in FEEDBACK_CATEGORIES, "INVALID_FEEDBACK_CATEGORY", item_path, "未知的反馈类别。")
        require(item.get("severity") in SEVERITIES, "INVALID_FEEDBACK_SEVERITY", item_path, "未知的反馈严重程度。")
        text_at(item.get("anchor_quote"), f"{item_path}.anchor_quote")
        require(isinstance(item.get("resolved"), bool), "INVALID_FEEDBACK_STATE", item_path, "反馈须给出是否已解决。")
        if "corrected_by_ref" in item:
            refs_at([item["corrected_by_ref"]], f"{item_path}.corrected_by_ref", allowed)


def conflict_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    text_at(output.get("concept_md"), "output.concept_md")
    statements = objects_at(output.get("statements"), "output.statements", nonempty=True)
    require(len(statements) >= 2, "INCOMPLETE_CONFLICT", "output.statements", "冲突至少要列出两条说法。")
    for index, item in enumerate(statements):
        item_path = f"output.statements[{index}]"
        refs_at([item.get("record_ref")], f"{item_path}.record_ref", allowed)
        ref_key(item.get("node_ref"), f"{item_path}.node_ref")
        if "branch_origin_ref" in item:
            ref_key(item["branch_origin_ref"], f"{item_path}.branch_origin_ref")
        text_at(item.get("excerpt_md"), f"{item_path}.excerpt_md")
        if "applicable_condition_md" in item:
            text_at(item["applicable_condition_md"], f"{item_path}.applicable_condition_md")


def trace_impact_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    ref_key(output.get("misconception_ref"), "output.misconception_ref")
    for index, item in enumerate(objects_at(output.get("affected"), "output.affected", nonempty=True)):
        item_path = f"output.affected[{index}]"
        ref_key(item.get("node_ref"), f"{item_path}.node_ref")
        if "knowledge_point_id" in item:
            text_at(item["knowledge_point_id"], f"{item_path}.knowledge_point_id")
        require(item.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", item_path, "未知的跨图关系类型。")
        text_at(item.get("reason_md"), f"{item_path}.reason_md")
        refs_at(item.get("record_refs"), f"{item_path}.record_refs", allowed, nonempty=True)


def review_back_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    ref_key(output.get("prerequisite_node_ref"), "output.prerequisite_node_ref")
    evidence = refs_at(output.get("evidence_record_refs"), "output.evidence_record_refs", allowed, nonempty=True)
    require(len(evidence) >= 2, "INSUFFICIENT_REVIEW_EVIDENCE", "output.evidence_record_refs",
            "强制回学需要两次同类卡点的原始记录版本。")
    text_at(output.get("reason_md"), "output.reason_md")


def merge_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    text_at(output.get("summary_md"), "output.summary_md")
    refs_at(output.get("used_refs"), "output.used_refs", allowed, nonempty=True)


def goal_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    milestone = object_at(output.get("milestone"), "output.milestone")
    text_at(milestone.get("outcome"), "output.milestone.outcome")
    refs_at(milestone.get("evidence_refs", []), "output.milestone.evidence_refs", allowed)
    for index, candidate in enumerate(objects_at(output.get("candidates", []), "output.candidates")):
        candidate_path = f"output.candidates[{index}]"
        preparation = object_at(candidate.get("preparation"), f"{candidate_path}.preparation")
        text_at(preparation.get("title"), f"{candidate_path}.preparation.title")
        for field in ("objectives", "knowledge_points", "activities"):
            objects_at(preparation.get(field), f"{candidate_path}.preparation.{field}")
        reading = object_at(preparation.get("reading"), f"{candidate_path}.preparation.reading")
        text_at(reading.get("intro_md"), f"{candidate_path}.preparation.reading.intro_md")
        refs_at(reading.get("source_refs"), f"{candidate_path}.preparation.reading.source_refs", allowed, nonempty=True)
        text_at(candidate.get("reason_md"), f"{candidate_path}.reason_md")
        refs_at(candidate.get("source_refs"), f"{candidate_path}.source_refs", allowed, nonempty=True)
        require(isinstance(candidate.get("recommended"), bool), "INVALID_CANDIDATE", candidate_path,
                "候选须给出是否优先推荐。")
    for index, source in enumerate(objects_at(output.get("source_catalog", []), "output.source_catalog")):
        source_path = f"output.source_catalog[{index}]"
        text_at(source.get("title"), f"{source_path}.title")
        require(source.get("url") or source.get("excerpt_md"), "UNVERIFIED_SOURCE", source_path,
                "来源须给出可访问地址或已保存的摘录。")
        if "url" in source:
            text_at(source["url"], f"{source_path}.url")
        if "accessed_at" in source:
            text_at(source["accessed_at"], f"{source_path}.accessed_at")


def plan_intake_operation(request, output):
    output = object_at(output, "output")
    for index, question in enumerate(objects_at(output.get("questions", []), "output.questions")):
        question_path = f"output.questions[{index}]"
        text_at(question.get("id"), f"{question_path}.id")
        text_at(question.get("question_md"), f"{question_path}.question_md")
        text_at(question.get("reason_md"), f"{question_path}.reason_md")
    for index, option in enumerate(objects_at(output.get("options", []), "output.options")):
        option_path = f"output.options[{index}]"
        text_at(option.get("id"), f"{option_path}.id")
        text_at(option.get("title_md"), f"{option_path}.title_md")
        text_at(option.get("reason_md"), f"{option_path}.reason_md")
        text_at(option.get("focus_md"), f"{option_path}.focus_md")
        text_at(option.get("defer_md"), f"{option_path}.defer_md")
    text_at(output.get("summary_md"), "output.summary_md")


def exam_check_operation(request, output):
    output = object_at(output, "output")
    text_at(output.get("item_id"), "output.item_id")
    revision_at(output.get("checked_revision"), "output.checked_revision")
    disposition = output.get("disposition")
    require(disposition in ("keep", "erratum", "void"), "INVALID_DISPOSITION", "output.disposition",
            "考中复核须给出 keep、erratum 或 void。")
    text_at(output.get("reason_md"), "output.reason_md")
    if disposition == "erratum":
        text_at(output.get("corrected_prompt_md"), "output.corrected_prompt_md")
    elif "corrected_prompt_md" in output:
        text_at(output["corrected_prompt_md"], "output.corrected_prompt_md")


def exam_review_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    text_at(output.get("reply_md"), "output.reply_md")
    refs_at(output.get("used_refs", []), "output.used_refs", allowed)
    if "followup_practice" in output:
        practice = object_at(output["followup_practice"], "output.followup_practice")
        text_at(practice.get("prompt_md"), "output.followup_practice.prompt_md")
    check_evidence(output.get("evidence", []), "output.evidence", allowed)


def known_knowledge_point_ids(request):
    ids = set()
    for index, item in enumerate(objects_at(request.get("existing_knowledge_points", []),
                                            "request.existing_knowledge_points")):
        path = f"request.existing_knowledge_points[{index}]"
        ids.add(text_at(item.get("id"), f"{path}.id") if isinstance(item, dict) else text_at(item, path))
    return ids


def relation_endpoints(value, path, allowed, point_ids):
    if isinstance(value, dict):
        refs_at([value], path, allowed)
        return
    point_id = text_at(value, path)
    require(point_id in point_ids, "UNKNOWN_KNOWLEDGE_POINT", path, "关系端点须是本次已知或新声明的知识点。")


def normalize_records_operation(request, output):
    output = object_at(output, "output")
    allowed = allowed_refs(request)
    existing_ids = known_knowledge_point_ids(request)
    point_ids = set(existing_ids)
    for index, point in enumerate(objects_at(output.get("knowledge_points", []), "output.knowledge_points")):
        point_path = f"output.knowledge_points[{index}]"
        point_id = text_at(point.get("id"), f"{point_path}.id")
        require(point_id not in point_ids, "DUPLICATE_KNOWLEDGE_POINT", f"{point_path}.id",
                "新知识点须给出本次唯一的稳定 ID，与已有知识点重复时改用 duplicate_of_id。")
        text_at(point.get("title"), f"{point_path}.title")
        refs_at(point.get("source_refs"), f"{point_path}.source_refs", allowed, nonempty=True)
        if "duplicate_of_id" in point:
            duplicate = text_at(point["duplicate_of_id"], f"{point_path}.duplicate_of_id")
            require(duplicate in existing_ids, "UNKNOWN_KNOWLEDGE_POINT", f"{point_path}.duplicate_of_id",
                    "去重须指向已有知识点。")
        point_ids.add(point_id)
    for index, record in enumerate(objects_at(output.get("records", []), "output.records")):
        record_path = f"output.records[{index}]"
        text_at(record.get("title"), f"{record_path}.title")
        body = text_at(record.get("body_md"), f"{record_path}.body_md")
        require(not HTML_TAG.search(body), "HTML_IN_BODY", f"{record_path}.body_md",
                "正文用 Obsidian 兼容 Markdown，不写 HTML。")
        kind = record.get("kind", "imported")
        require(kind in RECORD_KINDS, "INVALID_RECORD_KIND", f"{record_path}.kind", "未知的记录类型。")
        require(record.get("node_id") is None, "UNEXPECTED_NODE", f"{record_path}.node_id",
                "资料整理不产生学习节点，整理出的记录挂在图级。")
        refs_at(record.get("source_refs"), f"{record_path}.source_refs", allowed, nonempty=True)
        for point_index, point_id in enumerate(ids_at(record.get("knowledge_point_ids", []),
                                                      f"{record_path}.knowledge_point_ids")):
            require(point_id in point_ids, "UNKNOWN_KNOWLEDGE_POINT",
                    f"{record_path}.knowledge_point_ids[{point_index}]", "记录须指向本次已知或新声明的知识点。")
        if "merge_with_ref" in record:
            refs_at([record["merge_with_ref"]], f"{record_path}.merge_with_ref", allowed)
    for index, relation in enumerate(objects_at(output.get("relations", []), "output.relations")):
        relation_path = f"output.relations[{index}]"
        require(relation.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", relation_path,
                "未知的跨图关系类型。")
        relation_endpoints(relation.get("from"), f"{relation_path}.from", allowed, point_ids)
        relation_endpoints(relation.get("to"), f"{relation_path}.to", allowed, point_ids)
        text_at(relation.get("reason_md"), f"{relation_path}.reason_md")
        refs_at(relation.get("source_refs"), f"{relation_path}.source_refs", allowed, nonempty=True)
    blocking = []
    for index, issue in enumerate(objects_at(output.get("issues", []), "output.issues")):
        issue_path = f"output.issues[{index}]"
        code = text_at(issue.get("code"), f"{issue_path}.code")
        text_at(issue.get("message"), f"{issue_path}.message")
        severity = issue.get("severity", "blocking" if code in BLOCKING_ISSUE_CODES else "note")
        require(severity in ("blocking", "note"), "INVALID_SEVERITY", issue_path, "问题须标记 blocking 或 note。")
        if severity == "blocking":
            blocking.append({**issue, "severity": severity, "path": issue_path})
    return blocking


OPERATIONS = {
    "teacher": {
        "ask": reply_operation,
        "suggest_next": reply_operation,
        "check": reply_operation,
        "practice": reply_operation,
        "pick_expression": pick_expression_operation,
        "review_related": review_related_operation,
        "review_back": review_back_operation,
        "merge": merge_operation,
        "goal": goal_operation,
        "limited": goal_operation,
        "textbook_supplement": goal_operation,
        "plan_intake": plan_intake_operation,
        "exam_rules": exam_rules_operation,
        "exam_check": exam_check_operation,
        "exam_review": exam_review_operation,
    },
    "keeper": {
        "find_related": relation_operation,
        "find_recurring_misconception": recurring_misconception_operation,
        "find_conflict": conflict_operation,
        "trace_impact": trace_impact_operation,
        "normalize_records": normalize_records_operation,
    },
}


def validate_operation(role, operation, request, output):
    """Return the verdict the application stores, or raise for an unknown operation."""
    if role not in OPERATIONS or operation not in OPERATIONS[role]:
        raise contract_error("UNKNOWN_OPERATION", f"未知的教学操作 {role}/{operation}。", "kind")
    object_at(request, "request")
    try:
        blocking = OPERATIONS[role][operation](request, output)
    except ValueError as exc:
        return {"outcome": "failed", "issues": [error_issue(exc)]}
    if blocking:
        return {"outcome": "needs_source", "issues": blocking}
    return {"outcome": "ok", "issues": []}
