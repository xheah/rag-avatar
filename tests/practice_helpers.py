from src.rubric import ANCHORS, RUBRIC_VERSION, Assessment


def assessment(transcript, level=2, *, scenario_id="scenario_1", strength="", instruction="Ask about the buyer’s priorities."):
    return Assessment(
        scenario_id=scenario_id, rubric_version=RUBRIC_VERSION,
        criteria=[
            {"id": key, "level": level, "max_level": 4, "evidence": transcript if level else "",
             "reason": "The response shows the behaviour." if level else "The response omits this behaviour."}
            for key in ANCHORS
        ],
        critical_errors=[], strength=strength or ("You gave a relevant response." if level >= 2 else ""),
        primary_weakness="Clarify what the prospect needs.",
        focus_skill="objection_diagnosis", retry_instruction=instruction, insufficient_evidence=False, source_id=None,
    )
