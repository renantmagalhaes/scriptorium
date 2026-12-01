import html as html_module
import re
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text

from ..auth import get_current_user
from ..cache import get_cached_search, set_cached_search
from ..database import get_db
from ..schemas import SearchResponse, SearchResult

router = APIRouter(prefix="/api/search", tags=["search"])

# Matches the literal <mark> / </mark> tags that ts_headline emits.
_MARK_RE = re.compile(r"(</?mark>)")


def _safe_snippet(raw: str) -> str:
    """HTML-escape raw text except for the literal <mark></mark> tags that
    ts_headline emits.  Prevents XSS from OCR'd or user-supplied content."""
    parts = _MARK_RE.split(raw)
    return "".join(
        p if p in ("<mark>", "</mark>") else html_module.escape(p)
        for p in parts
    )


def _trgm_snippet(raw: str, term: str) -> str:
    """Like _safe_snippet but adds <mark> tags around every occurrence of
    *term* in the plain-text excerpt (used for trigram-only matches where
    ts_headline has no tsquery to highlight against)."""
    marked = re.sub(f"({re.escape(term)})", r"<mark>\1</mark>", raw, flags=re.IGNORECASE)
    parts = _MARK_RE.split(marked)
    return "".join(
        p if p in ("<mark>", "</mark>") else html_module.escape(p)
        for p in parts
    )


@router.get("", response_model=SearchResponse)
async def search(
    q: str = Query(..., min_length=1, max_length=500),
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    _: Annotated[str, Depends(get_current_user)] = None,
    db: AsyncSession = Depends(get_db),
) -> SearchResponse:
    cached, cache_version = await get_cached_search(q, page, limit)
    if cached is not None:
        return cached

    offset = (page - 1) * limit

    # Fuzzy (word-similarity) path: enabled only as fallback for single-word queries >= 4 chars.
    _q_words = q.split()
    _do_fuzzy = (
        len(_q_words) == 1
        and len(_q_words[0]) >= 4
        and not _q_words[0].isdigit()  # digit-only queries use the digits path instead
    )

    # Digits path: for purely-numeric queries (digits + common separators only),
    # strip all non-digit chars from both query and text before matching.
    # Backed by idx_extractions_digits_trgm (GIN gin_trgm_ops).
    _q_digits = re.sub(r'[^\d]', '', q)
    _do_digits = bool(re.fullmatch(r'[\d\s\-\.\/]+', q.strip())) and len(_q_digits) >= 4
    _digits_where = (
        "OR regexp_replace(e.text, '[^0-9]', '', 'g') LIKE '%' || :q_digits || '%'"
        if _do_digits else ""
    )
    _digits_rank = (
        ", CASE WHEN regexp_replace(e.text, '[^0-9]', '', 'g') LIKE '%' || :q_digits || '%'"
        " THEN 0.25 ELSE 0 END"
        if _do_digits else ""
    )
    _digits_match_when = (
        "WHEN regexp_replace(e.text, '[^0-9]', '', 'g') LIKE '%' || :q_digits || '%' THEN 'digits'"
        if _do_digits else ""
    )

    _QUERY_CTES = """
        eng_q AS (
            SELECT websearch_to_tsquery('english', :q) AS tsq
        ),
        pfx_q AS (
            SELECT to_tsquery('simple', string_agg(lexeme || ':*', ' & ')) AS tsq
            FROM   (SELECT lexeme FROM unnest(to_tsvector('simple', :q))) _lex
        )
    """

    def _build_queries(include_fuzzy: bool):
        fuzzy_where = "OR e.text %> :q" if include_fuzzy else ""
        fuzzy_rank = (
            ", CASE WHEN e.text %> :q"
            " THEN word_similarity(:q, e.text) * 0.2 ELSE 0 END"
            if include_fuzzy else ""
        )
        else_match = "'fuzzy'" if include_fuzzy else "'trgm'"

        s_sql = text(f"""
            WITH {_QUERY_CTES},
            best_extraction AS (
                SELECT DISTINCT ON (e.document_id)
                       e.document_id,
                       e.id AS extraction_id,
                       CASE
                           WHEN e.tsv @@ (SELECT tsq FROM eng_q) THEN 'fts'
                           WHEN e.tsv @@ (SELECT tsq FROM pfx_q) THEN 'pfx'
                           WHEN e.text ILIKE '%' || :q || '%'    THEN 'trgm'
                           {_digits_match_when}
                           ELSE {else_match}
                       END AS match_type,
                       GREATEST(
                           COALESCE(ts_rank_cd(e.tsv, (SELECT tsq FROM eng_q)), 0),
                           COALESCE(ts_rank_cd(e.tsv, (SELECT tsq FROM pfx_q)), 0) * 0.8,
                           CASE WHEN e.text ILIKE '%' || :q || '%' THEN 0.3 ELSE 0 END
                           {fuzzy_rank}
                           {_digits_rank}
                       ) AS rank
                FROM   extractions e
                JOIN   documents d_chk ON d_chk.id = e.document_id AND d_chk.status = 'done'
                WHERE  e.tsv @@ (SELECT tsq FROM eng_q)
                    OR e.tsv @@ (SELECT tsq FROM pfx_q)
                    OR e.text ILIKE '%' || :q || '%'
                    {fuzzy_where}
                    {_digits_where}
                ORDER  BY e.document_id, rank DESC
            ),
            ranked_docs AS (
                SELECT d.id                                            AS doc_id,
                       d.path,
                       d.status,
                       d.ocr_completed_at,
                       d.updated_at,
                       be.extraction_id,
                       COALESCE(be.match_type, 'path')                 AS match_type,
                       GREATEST(
                           COALESCE(be.rank, 0),
                           CASE WHEN d.path_tsv @@ (SELECT tsq FROM pfx_q) THEN 0.7 ELSE 0 END
                       )                                               AS rank
                FROM   documents d
                LEFT JOIN best_extraction be ON be.document_id = d.id
                WHERE  d.status = 'done'
                  AND (
                       be.document_id IS NOT NULL
                    OR d.path_tsv @@ (SELECT tsq FROM pfx_q)
                  )
            ),
            paged AS (
                SELECT *,
                       COUNT(*) OVER() AS total_count
                FROM   ranked_docs
                ORDER  BY rank DESC, doc_id DESC
                LIMIT  :limit OFFSET :offset
            )
            SELECT p.doc_id,
                   p.path,
                   p.status,
                   p.ocr_completed_at,
                   p.updated_at,
                   p.match_type,
                   p.rank,
                   p.total_count,
                   CASE
                       WHEN p.extraction_id IS NULL THEN p.path
                       WHEN p.match_type = 'fts'
                       THEN ts_headline('english', e.text, (SELECT tsq FROM eng_q),
                                'MaxFragments=2,MaxWords=50,MinWords=10,StartSel=<mark>,StopSel=</mark>')
                       WHEN p.match_type = 'pfx'
                       THEN ts_headline('simple',  e.text, (SELECT tsq FROM pfx_q),
                                'MaxFragments=2,MaxWords=50,MinWords=10,StartSel=<mark>,StopSel=</mark>')
                       ELSE
                           substring(e.text
                               from  GREATEST(1, position(lower(:q) in lower(e.text)) - 120)
                               for   400)
                   END AS snippet
            FROM   paged p
            LEFT JOIN extractions e ON e.id = p.extraction_id
            ORDER  BY p.rank DESC, p.doc_id DESC
        """)

        c_sql = text(f"""
            WITH {_QUERY_CTES}
            SELECT COUNT(DISTINCT d.id)
            FROM   documents d
            WHERE  d.status = 'done'
              AND (
                   EXISTS (
                       SELECT 1 FROM extractions e
                       WHERE  e.document_id = d.id
                         AND (
                              e.tsv @@ (SELECT tsq FROM eng_q)
                           OR e.tsv @@ (SELECT tsq FROM pfx_q)
                           OR e.text ILIKE '%' || :q || '%'
                           {fuzzy_where}
                           {_digits_where}
                         )
                   )
                OR d.path_tsv @@ (SELECT tsq FROM pfx_q)
              )
        """)
        return s_sql, c_sql

    _base = {"q": q}
    if _do_digits:
        _base["q_digits"] = _q_digits

    # 1. Fast primary pass (FTS + prefix + trigram ILIKE + digits + path): avoids
    #    expensive word_similarity TOAST rechecks when exact/substring matches exist.
    search_sql, count_sql = _build_queries(include_fuzzy=False)
    rows = (await db.execute(search_sql, {**_base, "limit": limit, "offset": offset})).mappings().all()

    if rows:
        total = int(rows[0]["total_count"])
    elif page > 1:
        total = int((await db.execute(count_sql, _base)).scalar_one_or_none() or 0)
    else:
        total = 0

    # 2. Fuzzy fallback only when primary pass found 0 total matches for single-word >= 4 chars.
    if total == 0 and _do_fuzzy:
        await db.execute(text("SET LOCAL pg_trgm.word_similarity_threshold = 0.25"))
        fuzzy_search_sql, fuzzy_count_sql = _build_queries(include_fuzzy=True)
        rows = (await db.execute(fuzzy_search_sql, {**_base, "limit": limit, "offset": offset})).mappings().all()
        if rows:
            total = int(rows[0]["total_count"])
        elif page > 1:
            total = int((await db.execute(fuzzy_count_sql, _base)).scalar_one_or_none() or 0)

    results = []
    for row in rows:
        raw = row["snippet"] or ""
        match_type = row["match_type"] or "path"
        # trgm and path: exact substring present -> highlight it; everything else: plain escape
        snippet = _trgm_snippet(raw, q) if match_type in ("trgm", "path") else _safe_snippet(raw)
        results.append(SearchResult(
            doc_id=row["doc_id"],
            path=row["path"],
            status=row["status"],
            ocr_completed_at=row["ocr_completed_at"],
            updated_at=row["updated_at"],
            snippet=snippet,
            rank=float(row["rank"]),
        ))

    resp = SearchResponse(results=results, total=total, query=q, page=page, limit=limit)
    await set_cached_search(cache_version, q, page, limit, resp)
    return resp
