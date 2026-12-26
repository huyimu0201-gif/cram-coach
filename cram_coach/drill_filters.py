"""Shared predicates for the dashboard, due cards and six-step practice."""

from datetime import date

# Only an explicit decision to review a dispute promotes it over other flags.
DISPUTED = "EXISTS(SELECT 1 FROM mock_items i WHERE i.dispute_priority_log_id=l.id)"
RED = f"(l.flagged OR l.mastery_level<=2 OR {DISPUTED})"
MAX_REVIEW_MS = (date(9899, 1, 1) - date(1970, 1, 1)).days * 86_400_000


def latest_review(alias):
    """One range lookup in review_chronology, even after an older offline sync."""
    if alias not in ("s", "c"):
        raise ValueError("Unknown card alias")
    return f"""(SELECT id FROM review_logs WHERE card_id={alias}.id
        AND review_time_ms>=0 AND review_time_ms<{MAX_REVIEW_MS}
        ORDER BY review_time_ms DESC,id DESC LIMIT 1)"""


def parse(args):
    mistakes = args.get("only_mistakes", False)
    stars = args.get("min_stars")
    if type(mistakes) is not bool or (
        "min_stars" in args and (type(stars) is not int or not 1 <= stars <= 3)
    ):
        raise ValueError("Expected boolean only_mistakes and min_stars 1..3")
    return mistakes, stars


def questions(course, mistakes, stars):
    """SQL suffix for active_questions q. Fall back to unlinked legacy attempts."""
    where = ""
    params = []
    if mistakes:
        # Compute the course's red set once instead of rescanning every card
        # for every candidate question.
        where += f""" AND q.id IN (
          WITH reviewed AS (
            SELECT s.question_id,{RED} red FROM available_cards s JOIN review_logs l
              ON l.id={latest_review("s")}
            WHERE s.course=? AND s.question_id IS NOT NULL
          )
          SELECT question_id FROM reviewed WHERE red
          UNION ALL
          SELECT m.qid FROM t0_mastery m JOIN questions o ON o.id=m.qid
          JOIN pages p ON p.id=o.page_id JOIN file_tiers t ON t.file_id=p.file_id
          WHERE m.course=? AND m.red_card AND t.tier='T0' AND t.course=m.course
          UNION ALL
          SELECT a.qid FROM attempts a
          WHERE a.id IN (SELECT max(id) FROM attempts WHERE course=? GROUP BY qid)
            AND (a.score<100 OR a.uncertain)
            AND a.qid NOT IN (SELECT question_id FROM reviewed))"""
        params.extend((course, course, course))
    if stars:
        where += """ AND (
            q.concept_id IN (SELECT id FROM concepts WHERE course=? AND active AND stars>=?)
            OR (q.concept_id IS NULL AND q.page_id IN (
              SELECT m.page_id FROM concept_pages m JOIN concepts n ON n.id=m.concept_id
              WHERE n.course=? AND n.active AND n.stars>=?)))"""
        params.extend((course, stars, course, stars))
    return where, params
