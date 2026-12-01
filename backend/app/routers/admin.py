import asyncio
import json
from pathlib import Path

import redis.asyncio as aioredis
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text

from ..auth import get_current_user
from ..cache import bump_search_version, get_search_cache_stats, reset_search_cache
from ..config import settings
from ..database import get_db
from ..schemas import (
    AdminSettings,
    CacheResetResponse,
    CacheStatsResponse,
    ExcludedFileEntry,
    ExcludedFilesResponse,
    ExcludedSummaryResponse,
    OrphanDoc,
    OrphansResponse,
    PurgeRequest,
    PurgeResponse,
    UnexcludeRequest,
    UnexcludeResponse,
)

router = APIRouter(prefix="/api/admin", tags=["admin"])

try:
    from ocr.engine import ALL_EXTENSIONS as SUPPORTED_EXTENSIONS
except ImportError:
    SUPPORTED_EXTENSIONS = frozenset({
        ".pdf",
        ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".gif", ".webp",
        ".txt", ".md", ".rst", ".log", ".csv", ".tsv", ".nfo",
        ".xlsx", ".xls", ".ods",
        ".docx"
    })

_CORPUS = Path(settings.corpus_root)


def _find_missing(paths: list[str]) -> list[str]:
    """Return paths that no longer exist on disk or have unsupported extensions. Runs in a thread."""
    res = []
    for p in paths:
        path_obj = Path(p)
        if path_obj.suffix.lower() not in SUPPORTED_EXTENSIONS:
            res.append(p)
        elif not (_CORPUS / p).exists():
            res.append(p)
    return res


@router.post("/scan")
async def trigger_scan(_: str = Depends(get_current_user)):
    async with aioredis.from_url(settings.redis_url, decode_responses=True) as r:
        await r.lpush("scan_trigger", "1")
    return {"triggered": True}


@router.get("/settings", response_model=AdminSettings)
async def get_settings(_: str = Depends(get_current_user)):
    return AdminSettings(preserve_catalog=settings.preserve_catalog)


@router.get("/orphans", response_model=OrphansResponse)
async def get_orphans(
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    rows = await db.execute(text("""
        SELECT d.id, d.path, d.status, d.ocr_completed_at,
               COUNT(e.id) AS extraction_count
        FROM documents d
        LEFT JOIN extractions e ON e.document_id = d.id
        GROUP BY d.id
        ORDER BY d.path
    """))
    docs = rows.fetchall()

    all_paths = [r.path for r in docs]
    missing = await asyncio.to_thread(_find_missing, all_paths)
    missing_set = set(missing)

    orphans = [
        OrphanDoc(
            id=r.id,
            path=r.path,
            status=r.status,
            ocr_completed_at=r.ocr_completed_at,
            extraction_count=r.extraction_count,
        )
        for r in docs
        if r.path in missing_set
    ]

    return OrphansResponse(orphans=orphans, total=len(orphans))


@router.post("/purge", response_model=PurgeResponse)
async def purge_orphans(
    body: PurgeRequest,
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    if not body.ids:
        return PurgeResponse(deleted=0)

    # Verify every requested ID is actually missing from disk before deleting —
    # guards against a stale client sending IDs that have since been re-indexed.
    rows = await db.execute(
        text("SELECT id, path FROM documents WHERE id = ANY(:ids)"),
        {"ids": body.ids},
    )
    docs = rows.fetchall()

    paths = [r.path for r in docs]
    still_missing = await asyncio.to_thread(_find_missing, paths)
    still_missing_set = set(still_missing)

    safe_ids = [r.id for r in docs if r.path in still_missing_set]

    if not safe_ids:
        return PurgeResponse(deleted=0)

    await db.execute(
        text("DELETE FROM documents WHERE id = ANY(:ids)"),
        {"ids": safe_ids},
    )
    await db.commit()
    await bump_search_version()

    return PurgeResponse(deleted=len(safe_ids))


@router.post("/retry-failed")
async def retry_failed_jobs(
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    # Fetch all document IDs and paths that are in error state
    rows = await db.execute(
        text("SELECT id, path FROM documents WHERE status = 'error'")
    )
    docs = rows.fetchall()

    if not docs:
        return {"retried": 0}

    # Update status to pending and clear error details in DB
    await db.execute(
        text("""
            UPDATE documents
            SET status = 'pending',
                error_detail = NULL,
                updated_at = NOW()
            WHERE status = 'error'
        """)
    )
    await db.commit()

    # Enqueue jobs in Redis
    async with aioredis.from_url(settings.redis_url, decode_responses=True) as r:
        for doc in docs:
            await r.lpush(
                "ocr_queue",
                json.dumps({"document_id": doc.id, "path": doc.path})
            )

    return {"retried": len(docs)}


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/exclusions/summary", response_model=ExcludedSummaryResponse)
async def get_exclusions_summary(
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    row = (
        await db.execute(
            text("""
                SELECT
                    COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE auto_added) AS auto_count,
                    COUNT(*) FILTER (WHERE NOT auto_added) AS manual_count
                FROM excluded_files
            """)
        )
    ).mappings().one()
    return ExcludedSummaryResponse(
        total=int(row["total"]),
        auto_count=int(row["auto_count"]),
        manual_count=int(row["manual_count"]),
    )


@router.get("/exclusions", response_model=ExcludedFilesResponse)
async def get_exclusions(
    q: str | None = Query(None, max_length=500),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    summary = (
        await db.execute(
            text("""
                SELECT
                    COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE auto_added) AS auto_count,
                    COUNT(*) FILTER (WHERE NOT auto_added) AS manual_count
                FROM excluded_files
            """)
        )
    ).mappings().one()

    search_term = q.strip() if q else ""
    offset = max(0, (page - 1) * limit)

    if search_term:
        like_pat = f"%{_escape_like(search_term)}%"
        filtered_total = (
            await db.execute(
                text("""
                    SELECT COUNT(*)
                    FROM   excluded_files
                    WHERE  path ILIKE :pat ESCAPE '\\'
                """),
                {"pat": like_pat},
            )
        ).scalar() or 0
        rows = (
            await db.execute(
                text("""
                    SELECT id, path, reason, error_count, auto_added, created_at
                    FROM   excluded_files
                    WHERE  path ILIKE :pat ESCAPE '\\'
                    ORDER  BY created_at DESC, path
                    LIMIT  :limit
                    OFFSET :offset
                """),
                {"pat": like_pat, "limit": limit, "offset": offset},
            )
        ).mappings().all()
    else:
        filtered_total = int(summary["total"])
        rows = (
            await db.execute(
                text("""
                    SELECT id, path, reason, error_count, auto_added, created_at
                    FROM   excluded_files
                    ORDER  BY created_at DESC, path
                    LIMIT  :limit
                    OFFSET :offset
                """),
                {"limit": limit, "offset": offset},
            )
        ).mappings().all()

    items = [
        ExcludedFileEntry(
            id=r["id"],
            path=r["path"],
            reason=r["reason"],
            error_count=r["error_count"],
            auto_added=r["auto_added"],
            created_at=r["created_at"],
        )
        for r in rows
    ]
    return ExcludedFilesResponse(
        items=items,
        total=int(summary["total"]),
        filtered_total=int(filtered_total),
        auto_count=int(summary["auto_count"]),
        manual_count=int(summary["manual_count"]),
        page=page,
        limit=limit,
    )


@router.post("/exclusions/remove", response_model=UnexcludeResponse)
async def remove_exclusions(
    body: UnexcludeRequest,
    db: AsyncSession = Depends(get_db),
    _: str = Depends(get_current_user),
):
    mode = body.mode or "ids"
    if mode not in ("ids", "all", "auto", "manual", "pattern"):
        raise HTTPException(status_code=400, detail="Invalid restore mode")

    where_sql = ""
    params: dict = {}

    if mode == "ids":
        if not body.ids:
            return UnexcludeResponse(removed=0, matched=0)
        where_sql = "WHERE id = ANY(:ids)"
        params = {"ids": body.ids}
    elif mode == "all":
        where_sql = ""
    elif mode == "auto":
        where_sql = "WHERE auto_added = TRUE"
    elif mode == "manual":
        where_sql = "WHERE auto_added = FALSE"
    elif mode == "pattern":
        pat = (body.pattern or "").strip()
        if not pat:
            return UnexcludeResponse(removed=0, matched=0)
        where_sql = "WHERE path ILIKE :pat ESCAPE '\\'"
        params = {"pat": f"%{_escape_like(pat)}%"}

    if body.dry_run:
        matched = (
            await db.execute(text(f"SELECT COUNT(*) FROM excluded_files {where_sql}"), params)
        ).scalar() or 0
        return UnexcludeResponse(removed=0, matched=int(matched))

    res = await db.execute(
        text(f"DELETE FROM excluded_files {where_sql} RETURNING id"),
        params,
    )
    removed_count = len(res.fetchall())
    await db.commit()

    if removed_count > 0:
        async with aioredis.from_url(settings.redis_url, decode_responses=True) as r:
            await r.lpush("scan_trigger", "1")

    return UnexcludeResponse(removed=removed_count, matched=removed_count)


@router.get("/cache/stats", response_model=CacheStatsResponse)
async def cache_stats(_: str = Depends(get_current_user)):
    stats = await get_search_cache_stats()
    return CacheStatsResponse(**stats)


@router.post("/cache/reset", response_model=CacheResetResponse)
async def cache_reset(_: str = Depends(get_current_user)):
    cleared, version = await reset_search_cache()
    return CacheResetResponse(cleared=cleared, version=version)
