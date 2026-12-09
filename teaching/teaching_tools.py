"""Tool declarations, per-operation tool sets and offline trace checks for teacher and keeper."""

from copy import deepcopy
from pathlib import Path

from .workflow import (
    DEMONSTRATED, FEEDBACK_CATEGORIES, HINT_STATUS, RECORD_KINDS, RELATION_KINDS, SEVERITIES, VISIBILITY,
    contract_error, object_at, objects_at, optional_ref, ref_key, refs_at, require, revision_at, text_at,
)


PROMPTS = Path(__file__).resolve().parent / "prompts"
BASE_PROMPT = PROMPTS / "teacher-keeper.md"
OPERATION_PROMPTS = {
    "keeper/normalize_records": "normalize-records.md",
    "keeper/distill_board": "distill-board.md",
    "teacher/plan_intake": "plan-intake.md",
    "teacher/workspace_scan": "workspace-scan.md",
    "teacher/milestone_next": "milestone-next.md",
    "teacher/visualize": "visualize.md",
    "teacher/generate_exam": "generate-exam.md",
}
TRIGGER_ACTIONS = ("finish_expression", "save")
CARD_KINDS = ("text", "markdown", "excerpt", "image", "scratchpad", "visual_aid")

REF_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["source", "node", "route", "record", "exam_item", "board"]},
        "id": {"type": "string", "minLength": 1},
        "revision": {"type": "integer", "minimum": 1},
        "locator": {"type": "object"},
    },
    "required": ["kind", "id", "revision"],
    "additionalProperties": False,
}
QUERY = {"type": "string", "minLength": 1}
LIMIT = {"type": "integer", "minimum": 1, "maximum": 10, "default": 5}
SEARCH_SCOPE = {"type": "string", "enum": ["focus_node", "focus_related", "focus_graph", "learner_history"],
                "default": "focus_node"}
STATE_SCOPE = {"type": "string", "enum": ["node", "graph", "learner"]}
RELATION_SCOPE = {"type": "string", "enum": ["graph", "learner"]}
KNOWLEDGE_POINT_ID = {"type": "string", "minLength": 1}

TOOLS = {
    "search_study_records": {
        "description": "按当前任务和相关性查找学习资料、笔记和已保存记录的版本。命中是候选，引用前须用 read_reference 读到该版原文。",
        "properties": {"query": QUERY, "scope": SEARCH_SCOPE, "limit": LIMIT},
        "required": ["query"],
    },
    "read_reference": {
        "description": "按已知的 kind、id、revision 及位置读取该版原文，并返回结构化的库内 refs。节点没有正文，改读 objectives、knowledge_points 和 activities。黑板快照按 kind=board 返回卡片、连线与摘要，可用 locator.card_id 或 locator.region 只取指定卡片或区域。保留已有纠正的版本线索。",
        "properties": {"ref": REF_SCHEMA},
        "required": ["ref"],
    },
    "list_source_structure": {
        "description": "查看一份教材来源的目录结构，用来判断主线范围边界和覆盖情况，不返回正文。",
        "properties": {"source_ref": REF_SCHEMA, "depth": {"type": "integer", "minimum": 1}},
        "required": ["source_ref"],
    },
    "search_public_sources": {
        "description": "搜索与学习目标、限时规划、里程碑推进、考核范围或教材疑点有关的公开原始资料。返回的摘要用于选择候选。不用于支线普通问答里判断是否另开学习树。",
        "properties": {"query": QUERY, "limit": LIMIT},
        "required": ["query"],
    },
    "read_public_source": {
        "description": "用本次搜索返回或应用预先登记的 candidate_id 核对公开来源原文。",
        "properties": {"candidate_id": QUERY, "section": {"type": "string", "minLength": 1}},
        "required": ["candidate_id"],
    },
    "get_learning_state": {
        "description": "查完成标记、已有证据、已有困难和前置状态，用来判断该不该邀请试做、能不能说已经会了、是否满足强制回学条件。",
        "properties": {"node_ref": REF_SCHEMA, "objective_id": {"type": "string", "minLength": 1}, "scope": STATE_SCOPE},
        "required": [],
        "anyOf": [{"required": ["node_ref"]}, {"required": ["objective_id"]}, {"required": ["scope"]}],
    },
    "search_learner_statements": {
        "description": "按概念或误解查用户历次表达和当时的反馈，用于识别重复误解和跨分支冲突。不按资料查。",
        "properties": {"query": QUERY, "scope": SEARCH_SCOPE,
                       "include_feedback": {"type": "boolean", "default": True}, "limit": LIMIT},
        "required": ["query"],
    },
    "list_relations": {
        "description": "查图内边和跨图关系，避免重复提出同一关系，并判断当前内容与已有前置、类比的关系。",
        "properties": {"node_ref": REF_SCHEMA, "knowledge_point_id": KNOWLEDGE_POINT_ID,
                       "kind": {"type": "string", "enum": list(RELATION_KINDS)}, "scope": RELATION_SCOPE},
        "required": [],
        "anyOf": [{"required": ["node_ref"]}, {"required": ["knowledge_point_id"]}, {"required": ["kind"]},
                  {"required": ["scope"]}],
    },
    "list_related_hints": {
        "description": "查已经出现过的关联提示及其状态，用于事后复核和判断是否已经提示过同一条。",
        "properties": {"node_ref": REF_SCHEMA, "status": {"type": "string", "enum": list(HINT_STATUS)},
                       "since": {"type": "string", "minLength": 1}},
        "required": [],
    },
    "read_hint": {
        "description": "按提示 ID 取回当时的快照和依据，用于决定是否撤回。",
        "properties": {"hint_id": {"type": "string", "minLength": 1}},
        "required": ["hint_id"],
    },
    "get_focus_origin": {
        "description": "了解当前焦点和这棵树因何而来、目标为何，以及指定节点的来路。",
        "properties": {"node_ref": REF_SCHEMA},
        "required": [],
    },
    "list_pending_expressions": {
        "description": "列出已保存且尚未核查的表达，供 teacher 自主挑选核查对象。草稿不在其中。",
        "properties": {"node_ref": REF_SCHEMA, "limit": LIMIT},
        "required": [],
    },
}

ASK = ("search_study_records", "read_reference", "get_learning_state", "search_learner_statements",
       "list_relations", "get_focus_origin")
CHECK = ("read_reference", "get_learning_state", "search_learner_statements")
PLANNING = ("search_public_sources", "read_public_source", "list_source_structure")
TEXTBOOK = ("search_study_records", "read_reference", "list_source_structure", "search_public_sources",
            "read_public_source")
MERGE = ("read_reference", "list_relations", "get_learning_state")
KEEPER = ("search_study_records", "read_reference", "search_learner_statements", "list_relations",
          "get_learning_state")
MISCONCEPTION = ("search_learner_statements", "list_relations", "read_reference")
SCAN = ("get_learning_state", "list_pending_expressions", "get_focus_origin")
MILESTONE = ("get_learning_state", "search_study_records", "read_reference", "search_public_sources",
             "read_public_source")
VISUALIZE = ("read_reference", "get_learning_state")
EXAM_SETUP = ("read_reference", "list_relations", "get_learning_state")

TASKS = {
    "teacher": {
        "ask": ASK,
        "suggest_next": ASK,
        "check": CHECK,
        "practice": CHECK,
        "workspace_scan": SCAN,
        "pick_expression": ("list_pending_expressions",),
        "review_related": ("list_related_hints", "read_hint"),
        "exam_review": ("read_reference", "get_learning_state", "search_learner_statements", "list_relations"),
        "goal": PLANNING,
        "limited": PLANNING,
        "textbook_supplement": PLANNING,
        "milestone_next": MILESTONE,
        "visualize": VISUALIZE,
        "generate_exam": EXAM_SETUP,
        "plan_intake": ("list_source_structure", "read_reference"),
        "merge": MERGE,
        "review_back": ("read_reference", "get_learning_state", "list_relations"),
        "exam_rules": (),
        "exam_check": (),
        "textbook_section": TEXTBOOK,
        "textbook_draft": TEXTBOOK,
        "textbook_independent": ("read_reference", "search_public_sources", "read_public_source"),
        "textbook_review": ("read_reference", "list_source_structure", "search_public_sources", "read_public_source"),
        "resume_branch": ("read_reference", "search_study_records", "get_focus_origin", "list_relations"),
    },
    "keeper": {
        "find_related": KEEPER,
        "find_recurring_misconception": MISCONCEPTION,
        "find_conflict": MISCONCEPTION,
        "trace_impact": MISCONCEPTION,
        "normalize_records": ("read_reference", "list_relations"),
        "distill_board": ("read_reference", "list_relations"),
    },
}


def tool_names(role, operation):
    try:
        return TASKS[role][operation]
    except KeyError as exc:
        raise contract_error("UNKNOWN_OPERATION", f"未知的教学工具场景 {role}/{operation}。", "operation") from exc


def teaching_config(role, operation):
    """Describe the system prompt and the tools exposed to the provider for one application task."""
    names = tool_names(role, operation)
    tools = []
    for name in names:
        spec = TOOLS[name]
        parameters = {"type": "object", "additionalProperties": False,
                      "properties": deepcopy(spec["properties"]), "required": list(spec["required"])}
        if "anyOf" in spec:
            parameters["anyOf"] = deepcopy(spec["anyOf"])
        tools.append({"name": name, "description": spec["description"], "parameters": parameters})
    selection = "本次可用工具为 " + "、".join(names) if names else "本次使用已给定的快照，不调用工具。"
    prompt = f"本次角色为 {role}，操作为 {operation}。{selection}\n\n" + BASE_PROMPT.read_text(encoding="utf-8")
    extra = OPERATION_PROMPTS.get(f"{role}/{operation}")
    if extra:
        prompt += "\n\n" + (PROMPTS / extra).read_text(encoding="utf-8")
    return {"system_prompt": prompt, "tools": tools}


def text_list_at(value, path):
    require(isinstance(value, list) and all(isinstance(item, str) and item for item in value),
            "INVALID_ARRAY", path, "需要非空文本数组。")
    return value


def check_search_study_records(args, data, path, state):
    text_at(args.get("query"), f"{path}.args.query")
    for index, match in enumerate(objects_at(data.get("matches"), f"{path}.data.matches")):
        match_path = f"{path}.data.matches[{index}]"
        ref_key(match.get("ref"), f"{match_path}.ref")
        text_at(match.get("title"), f"{match_path}.title")
        require(isinstance(match.get("excerpt_md"), str), "INVALID_EXCERPT", match_path, "搜索候选缺少摘录字段。")
        if "record_kind" in match:
            require(match["record_kind"] in RECORD_KINDS, "INVALID_RECORD_KIND", match_path, "未知的记录类型。")
        if "relation_note" in match:
            text_at(match["relation_note"], f"{match_path}.relation_note")
        optional_ref(match.get("corrected_by_ref"), f"{match_path}.corrected_by_ref")


def check_search_learner_statements(args, data, path, state):
    text_at(args.get("query"), f"{path}.args.query")
    for index, match in enumerate(objects_at(data.get("matches"), f"{path}.data.matches")):
        match_path = f"{path}.data.matches[{index}]"
        ref_key(match.get("record_ref"), f"{match_path}.record_ref")
        require(match.get("record_kind") in RECORD_KINDS, "INVALID_RECORD_KIND", match_path, "未知的记录类型。")
        ref_key(match.get("node_ref"), f"{match_path}.node_ref")
        text_at(match.get("excerpt_md"), f"{match_path}.excerpt_md")
        optional_ref(match.get("branch_origin_ref"), f"{match_path}.branch_origin_ref")
        optional_ref(match.get("corrected_by_ref"), f"{match_path}.corrected_by_ref")
        if "feedback" in match:
            feedback = object_at(match["feedback"], f"{match_path}.feedback")
            ref_key(feedback.get("ref"), f"{match_path}.feedback.ref")
            require(feedback.get("category") in FEEDBACK_CATEGORIES, "INVALID_FEEDBACK_CATEGORY",
                    f"{match_path}.feedback", "未知的反馈类别。")
            require(feedback.get("severity") in SEVERITIES, "INVALID_FEEDBACK_SEVERITY",
                    f"{match_path}.feedback", "未知的反馈严重程度。")
            text_at(feedback.get("anchor_quote"), f"{match_path}.feedback.anchor_quote")
            text_at(feedback.get("hint_md"), f"{match_path}.feedback.hint_md")
            require(isinstance(feedback.get("resolved"), bool), "INVALID_FEEDBACK_STATE",
                    f"{match_path}.feedback", "反馈须给出是否已解决。")


def check_search_public_sources(args, data, path, state):
    text_at(args.get("query"), f"{path}.args.query")
    for index, match in enumerate(objects_at(data.get("matches"), f"{path}.data.matches")):
        match_path = f"{path}.data.matches[{index}]"
        text_at(match.get("title"), f"{match_path}.title")
        require(isinstance(match.get("excerpt_md"), str), "INVALID_EXCERPT", match_path, "搜索候选缺少摘录字段。")
        state["public_candidates"].add(text_at(match.get("candidate_id"), f"{match_path}.candidate_id"))
        text_at(match.get("url"), f"{match_path}.url")


def check_read_public_source(args, data, path, state):
    candidate_id = text_at(args.get("candidate_id"), f"{path}.args.candidate_id")
    require(candidate_id in state["public_candidates"], "UNREGISTERED_PUBLIC_CANDIDATE", path,
            "公开候选必须来自本次搜索或应用登记。")
    ref = data.get("ref")
    key = ref_key(ref, f"{path}.data.ref")
    require(key[0] == "source", "INVALID_PUBLIC_REF", path, "公开原文须返回来源版本。")
    text_at(data.get("title"), f"{path}.data.title")
    text_at(data.get("url"), f"{path}.data.url")
    text_at(data.get("accessed_at"), f"{path}.data.accessed_at")
    text_at(data.get("body_md"), f"{path}.data.body_md")
    state["public_reads"].append(data)
    state["refs"][key] = ref


def check_read_reference(args, data, path, state):
    requested = args.get("ref")
    requested_key = ref_key(requested, f"{path}.args.ref")
    ref = data.get("ref")
    key = ref_key(ref, f"{path}.data.ref")
    locator = ref.get("locator", {})
    same_place = all(locator.get(part) == value for part, value in requested.get("locator", {}).items())
    require(key[:3] == requested_key[:3] and same_place, "REFERENCE_MISMATCH", path,
            "工具返回的版本或位置与读取请求不同。")
    kind = key[0]
    text_at(data.get("title"), f"{path}.data.title")
    if kind == "source":
        object_at(data.get("locator", {}), f"{path}.data.locator")
        text_at(data.get("body_md"), f"{path}.data.body_md")
    elif kind == "record":
        require(data.get("record_kind") in RECORD_KINDS, "INVALID_RECORD_KIND", path, "记录原文须给出记录类型。")
        if "visibility" in data:
            require(data["visibility"] in VISIBILITY, "INVALID_VISIBILITY", f"{path}.data.visibility",
                    "记录可见性须为 public 或 internal。")
        text_at(data.get("body_md"), f"{path}.data.body_md")
        for index, feedback in enumerate(objects_at(data.get("feedback_refs", []), f"{path}.data.feedback_refs")):
            ref_key(feedback, f"{path}.data.feedback_refs[{index}]")
    elif kind == "node":
        require("body_md" not in data, "UNEXPECTED_NODE_BODY", path,
                "节点没有正文，请读 objectives、knowledge_points 和 activities。")
        for field in ("objectives", "knowledge_points", "activities"):
            objects_at(data.get(field), f"{path}.data.{field}")
        object_at(data.get("reading"), f"{path}.data.reading")
        refs_at(data.get("source_refs"), f"{path}.data.source_refs")
        objects_at(data.get("prerequisite_edges", []), f"{path}.data.prerequisite_edges")
    elif kind == "route":
        text_list_at(data.get("node_ids"), f"{path}.data.node_ids")
        objects_at(data.get("edges", []), f"{path}.data.edges")
    elif kind == "board":
        text_at(data.get("node_id"), f"{path}.data.node_id")
        revision_at(data.get("cards_revision"), f"{path}.data.cards_revision")
        revision_at(data.get("strokes_revision"), f"{path}.data.strokes_revision")
        for index, card in enumerate(objects_at(data.get("cards", []), f"{path}.data.cards")):
            card_path = f"{path}.data.cards[{index}]"
            text_at(card.get("id"), f"{card_path}.id")
            if "card_no" in card:
                text_at(card["card_no"], f"{card_path}.card_no")
            if "kind" in card:
                require(card["kind"] in CARD_KINDS, "INVALID_CARD_KIND", f"{card_path}.kind", "未知的黑板卡片类型。")
            if "content_md" in card:
                require(isinstance(card["content_md"], str), "INVALID_TEXT", f"{card_path}.content_md", "卡片正文须为文本。")
            optional_ref(card.get("record_ref"), f"{card_path}.record_ref")
            optional_ref(card.get("source_ref"), f"{card_path}.source_ref")
        for index, connector in enumerate(objects_at(data.get("connectors", []), f"{path}.data.connectors")):
            connector_path = f"{path}.data.connectors[{index}]"
            text_at(connector.get("id"), f"{connector_path}.id")
            text_at(connector.get("from_card_id"), f"{connector_path}.from_card_id")
            text_at(connector.get("to_card_id"), f"{connector_path}.to_card_id")
        text_at(data.get("snapshot_summary_md"), f"{path}.data.snapshot_summary_md")
    else:
        text_at(data.get("prompt_md"), f"{path}.data.prompt_md")
        text_list_at(data.get("objective_ids"), f"{path}.data.objective_ids")
        refs_at(data.get("source_refs"), f"{path}.data.source_refs")
    optional_ref(data.get("corrected_by_ref"), f"{path}.data.corrected_by_ref")
    for index, ref in enumerate(objects_at(data.get("refs", []), f"{path}.data.refs")):
        ref_key(ref, f"{path}.data.refs[{index}]")
    state["refs"][key] = ref


def check_list_source_structure(args, data, path, state):
    ref_key(args.get("source_ref"), f"{path}.args.source_ref")
    for index, section in enumerate(objects_at(data.get("sections"), f"{path}.data.sections")):
        section_path = f"{path}.data.sections[{index}]"
        text_at(section.get("title"), f"{section_path}.title")
        object_at(section.get("locator"), f"{section_path}.locator")
        if "child_count" in section:
            require(isinstance(section["child_count"], int) and not isinstance(section["child_count"], bool)
                    and section["child_count"] >= 0, "INVALID_CHILD_COUNT", section_path, "子项数量须为非负整数。")


def check_get_learning_state(args, data, path, state):
    require(any(args.get(field) for field in ("node_ref", "objective_id", "scope")), "MISSING_STATE_SCOPE", path,
            "至少给出 node_ref、objective_id 或 scope 之一。")
    completion = data.get("completion")
    require(isinstance(completion, bool) or isinstance(completion, dict), "INVALID_COMPLETION", path,
            "完成标记须为布尔值或对象。")
    for index, item in enumerate(objects_at(data.get("evidence", []), f"{path}.data.evidence")):
        item_path = f"{path}.data.evidence[{index}]"
        text_at(item.get("objective_id"), f"{item_path}.objective_id")
        require(item.get("independence") in ("unaided", "with_reference", "with_hint"), "INVALID_INDEPENDENCE",
                item_path, "未知的独立程度。")
        require(item.get("demonstrated") in DEMONSTRATED, "INVALID_DEMONSTRATED", item_path, "未知的证据能力表现。")
        ref_key(item.get("record_ref"), f"{item_path}.record_ref")
        text_at(item.get("assessment_md"), f"{item_path}.assessment_md")
    for index, item in enumerate(objects_at(data.get("difficulties", []), f"{path}.data.difficulties")):
        item_path = f"{path}.data.difficulties[{index}]"
        ref_key(item.get("feedback_ref"), f"{item_path}.feedback_ref")
        ref_key(item.get("target_record_ref"), f"{item_path}.target_record_ref")
        require(item.get("category") in FEEDBACK_CATEGORIES, "INVALID_FEEDBACK_CATEGORY", item_path, "未知的反馈类别。")
        require(item.get("severity") in SEVERITIES, "INVALID_FEEDBACK_SEVERITY", item_path, "未知的反馈严重程度。")
        text_at(item.get("anchor_quote"), f"{item_path}.anchor_quote")
        text_at(item.get("hint_md"), f"{item_path}.hint_md")
        require(isinstance(item.get("resolved"), bool), "INVALID_FEEDBACK_STATE", item_path, "反馈须给出是否已解决。")
    for index, item in enumerate(objects_at(data.get("prerequisites", []), f"{path}.data.prerequisites")):
        item_path = f"{path}.data.prerequisites[{index}]"
        ref_key(item.get("node_ref"), f"{item_path}.node_ref")
        require(isinstance(item.get("completed"), bool), "INVALID_PREREQUISITE_STATE", item_path,
                "前置须给出是否已完成。")
        text_at(item.get("used_by_objective_id"), f"{item_path}.used_by_objective_id")
        text_at(item.get("reason_md"), f"{item_path}.reason_md")


def check_list_relations(args, data, path, state):
    require(any(args.get(field) for field in ("node_ref", "knowledge_point_id", "kind", "scope")),
            "MISSING_RELATION_SCOPE", path, "至少给出 node_ref、knowledge_point_id、kind 或 scope 之一。")
    for index, edge in enumerate(objects_at(data.get("edges", []), f"{path}.data.edges")):
        edge_path = f"{path}.data.edges[{index}]"
        require(edge.get("kind") in ("prerequisite", "related"), "INVALID_EDGE_KIND", edge_path, "未知的图内关系类型。")
        text_at(edge.get("from"), f"{edge_path}.from")
        text_at(edge.get("to"), f"{edge_path}.to")
        text_at(edge.get("reason_md"), f"{edge_path}.reason_md")
    for index, relation in enumerate(objects_at(data.get("relations", []), f"{path}.data.relations")):
        relation_path = f"{path}.data.relations[{index}]"
        require(relation.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", relation_path,
                "未知的跨图关系类型。")
        ref_key(relation.get("target_node_ref"), f"{relation_path}.target_node_ref")
        if "knowledge_point_id" in relation:
            text_at(relation["knowledge_point_id"], f"{relation_path}.knowledge_point_id")
        text_at(relation.get("reason_md"), f"{relation_path}.reason_md")
        refs_at(relation.get("source_refs"), f"{relation_path}.source_refs")
        require(relation.get("status") in HINT_STATUS, "INVALID_HINT_STATUS", relation_path, "未知的提示状态。")


def check_list_related_hints(args, data, path, state):
    for index, hint in enumerate(objects_at(data.get("hints", []), f"{path}.data.hints")):
        hint_path = f"{path}.data.hints[{index}]"
        text_at(hint.get("hint_id"), f"{hint_path}.hint_id")
        require(hint.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", hint_path, "未知的跨图关系类型。")
        ref_key(hint.get("target_node_ref"), f"{hint_path}.target_node_ref")
        if "knowledge_point_id" in hint:
            text_at(hint["knowledge_point_id"], f"{hint_path}.knowledge_point_id")
        text_at(hint.get("reason_md"), f"{hint_path}.reason_md")
        refs_at(hint.get("source_refs"), f"{hint_path}.source_refs")
        revision_at(hint.get("focus_revision_at_creation"), f"{hint_path}.focus_revision_at_creation")
        require(hint.get("status") in HINT_STATUS, "INVALID_HINT_STATUS", hint_path, "未知的提示状态。")


def check_read_hint(args, data, path, state):
    text_at(args.get("hint_id"), f"{path}.args.hint_id")
    text_at(data.get("hint_id"), f"{path}.data.hint_id")
    require(data.get("relation_kind") in RELATION_KINDS, "INVALID_RELATION_KIND", path, "未知的跨图关系类型。")
    text_at(data.get("reason_md"), f"{path}.data.reason_md")
    refs_at(data.get("source_refs"), f"{path}.data.source_refs")
    object_at(data.get("focus_at_creation"), f"{path}.data.focus_at_creation")
    object_at(data.get("task_snapshot"), f"{path}.data.task_snapshot")
    text_at(data.get("created_at"), f"{path}.data.created_at")


def check_get_focus_origin(args, data, path, state):
    object_at(data.get("focus"), f"{path}.data.focus")
    text_at(data.get("graph_goal"), f"{path}.data.graph_goal")
    for index, objective in enumerate(objects_at(data.get("node_objectives"), f"{path}.data.node_objectives")):
        objective_path = f"{path}.data.node_objectives[{index}]"
        text_at(objective.get("id"), f"{objective_path}.id")
        text_at(objective.get("text"), f"{objective_path}.text")
    origin = data.get("origin")
    if origin is not None:
        origin_path = f"{path}.data.origin"
        object_at(origin, origin_path)
        ref_key(origin.get("node_ref"), f"{origin_path}.node_ref")
        depth = origin.get("depth")
        require(isinstance(depth, int) and not isinstance(depth, bool) and depth >= 1, "INVALID_BRANCH_DEPTH",
                f"{origin_path}.depth", "来路须给出支线深度。")
        if origin.get("parent_branch_id") is not None:
            text_at(origin["parent_branch_id"], f"{origin_path}.parent_branch_id")
        text_at(origin.get("question_md"), f"{origin_path}.question_md")
        object_at(origin.get("checkpoint"), f"{origin_path}.checkpoint")
        text_at(origin.get("reason_md"), f"{origin_path}.reason_md")
        text_at(origin.get("created_at"), f"{origin_path}.created_at")


def check_list_pending_expressions(args, data, path, state):
    for index, expression in enumerate(objects_at(data.get("expressions"), f"{path}.data.expressions")):
        expression_path = f"{path}.data.expressions[{index}]"
        ref_key(expression.get("record_ref"), f"{expression_path}.record_ref")
        require(expression.get("record_kind") in RECORD_KINDS, "INVALID_RECORD_KIND", expression_path, "未知的记录类型。")
        require(expression.get("trigger_action") in TRIGGER_ACTIONS, "INVALID_TRIGGER_ACTION", expression_path,
                "待核查表达须标明触发动作。")
        text_at(expression.get("excerpt_md"), f"{expression_path}.excerpt_md")
        text_at(expression.get("saved_at"), f"{expression_path}.saved_at")
        count = expression.get("feedback_count")
        require(isinstance(count, int) and not isinstance(count, bool) and count >= 0, "INVALID_FEEDBACK_COUNT",
                expression_path, "已有反馈数量须为非负整数。")


CHECKS = {
    "search_study_records": check_search_study_records,
    "search_learner_statements": check_search_learner_statements,
    "search_public_sources": check_search_public_sources,
    "read_public_source": check_read_public_source,
    "read_reference": check_read_reference,
    "list_source_structure": check_list_source_structure,
    "get_learning_state": check_get_learning_state,
    "list_relations": check_list_relations,
    "list_related_hints": check_list_related_hints,
    "read_hint": check_read_hint,
    "get_focus_origin": check_get_focus_origin,
    "list_pending_expressions": check_list_pending_expressions,
}


def tool_evidence(role, operation, calls, *, supplied_refs=(), public_candidate_ids=()):
    """Check an application tool trace without accessing app state."""
    exposed = tool_names(role, operation)
    state = {
        "refs": {ref_key(ref, "supplied_refs"): ref for ref in supplied_refs},
        "public_candidates": set(public_candidate_ids),
        "public_reads": [],
    }
    errors = []
    for index, call in enumerate(objects_at(calls, "calls")):
        path = f"calls[{index}]"
        name = text_at(call.get("tool"), f"{path}.tool")
        require(name in TOOLS, "UNKNOWN_TOOL", path, "未知的教学工具。")
        args = object_at(call.get("args"), f"{path}.args")
        response = object_at(call.get("response"), f"{path}.response")
        require(("data" in response) != ("error" in response), "INVALID_TOOL_RESPONSE", path,
                "工具响应应含 data 或 error。")
        if "error" in response:
            error = object_at(response["error"], f"{path}.error")
            code = text_at(error.get("code"), f"{path}.error.code")
            text_at(error.get("message"), f"{path}.error.message")
            object_at(error.get("details"), f"{path}.error.details")
            if operation == "exam_rules":
                require(code == "EXAM_LOCKED", "INVALID_EXAM_TOOL_RESPONSE", path,
                        "计时规则问答的检索请求应返回 EXAM_LOCKED。")
            errors.append(code)
            continue

        require(name in exposed, "UNEXPECTED_TOOL", path, "本场景未开放此工具。")
        CHECKS[name](args, object_at(response["data"], f"{path}.data"), path, state)

    return {"citable_refs": list(state["refs"].values()), "public_reads": state["public_reads"], "errors": errors}


def check_citations(refs, evidence):
    allowed = refs_at(evidence["citable_refs"], "citable_refs")
    refs_at(refs, "result citations", allowed)
