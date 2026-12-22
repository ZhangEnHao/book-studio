"""知乎「赞同」活动流的纯归一化。

真实入口（2026-12-22 登录态实测）：
    GET https://www.zhihu.com/api/v3/moments/<url_token>/activities
        ?limit=10&offset=0&desktop=true&ws_qiangzhisafe=0

返回 `{data:[{type:"feed", verb, target, action_text, ...}], paging:{is_end,next}}`。
同一条流里混着发布回答、关注问题、赞同想法等动作，只有：
- verb == MEMBER_VOTEUP_ANSWER   且 target.type == answer
- verb == MEMBER_VOTEUP_ARTICLE  且 target.type == article
才是本次要归档的内容。赞同想法（MEMBER_VOTE_PIN）不属于范围。

接口给的是活动（带动作时间），我们的合集是内容条目：按原内容 id 去重，
发表时间/赞同数/评论数都取原内容自身的值；作者取原内容作者，而不是整理者。
本模块不联网、不管分页，HTTP 与浏览器驱动共用。
"""

VOTEUP_VERBS = {
    "answer": "MEMBER_VOTEUP_ANSWER",
    "article": "MEMBER_VOTEUP_ARTICLE",
}

ANSWER_URL = "https://www.zhihu.com/question/{qid}/answer/{aid}"
ARTICLE_URL = "https://zhuanlan.zhihu.com/p/{id}"


def _to_int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _to_ms(value):
    """知乎时间字段有秒也有毫秒，统一成毫秒；0 表示未知。"""
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0
    if number <= 0:
        return 0
    return int(number * 1000) if number < 1e11 else int(number)


def _text(value):
    return str(value or "").strip()


def normalize_liked_activity(raw):
    """活动流里的一条 → 规范条目（snake_case，与技能其它归一化一致）。

    不是「赞同回答 / 赞同文章」、或缺少必要 id/问题信息时返回 None。
    """
    if not isinstance(raw, dict):
        return None
    target = raw.get("target")
    if not isinstance(target, dict):
        return None
    kind = _text(target.get("type"))
    expected_verb = VOTEUP_VERBS.get(kind)
    if not expected_verb or _text(raw.get("verb")) != expected_verb:
        return None
    item_id = _text(target.get("id"))
    if not item_id:
        return None

    author = target.get("author") if isinstance(target.get("author"), dict) else {}
    author_name = _text(author.get("name"))
    author_token = _text(author.get("url_token"))

    if kind == "answer":
        question = target.get("question") if isinstance(target.get("question"), dict) else {}
        question_id = _text(question.get("id"))
        if not question_id:
            return None
        title = _text(question.get("title") or target.get("title"))
        question_title = title
        url = ANSWER_URL.format(qid=question_id, aid=item_id)
    else:
        title = _text(target.get("title"))
        question_title = ""
        question_id = ""
        url = ARTICLE_URL.format(id=item_id)

    return {
        "id": item_id,
        "type": kind,
        "title": title,
        "question": question_title,
        "question_id": question_id,
        "url": url,
        "created_at": _to_ms(target.get("created_time") or target.get("created")),
        "updated_at": _to_ms(target.get("updated_time") or target.get("updated")),
        "voteup": _to_int(target.get("voteup_count")),
        "comment_count": _to_int(target.get("comment_count")),
        "author": author_name,
        "author_token": author_token,
    }
