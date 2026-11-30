from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text

from ..auth import get_current_user
from ..cache import bump_search_version
from ..config import settings
from ..database import get_db
from ..schemas import ExcludeRequest, ExcludeResponse, JobEntry, StatusCount, StatusResponse

router = APIRouter(prefix="/api/status", tags=["status"])

_ALL_STATUSES = ("done", "pending", "processing", "error")


@router.get("", response_model=StatusResponse)
async def get_status(
    _: Annotated[str, Depends(get_current_user)],
    statuses: str | None = Query(None, description="Comma-separated list of statuses to return"),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> StatusResponse:
    counts_sql = text("""
        SELECT status, COUNT(*) AS count
        FROM   documents
        GROUP  BY status
    """)
    totals_sql = text("""
        SELECT
            (SELECT COUNT(*) FROM documents)      AS total_documents,
            (SELECT COUNT(*) FROM extractions)    AS total_extractions,
            (SELECT COUNT(*) FROM excluded_files) AS total_excluded
    """)

    counts_rows = (await db.execute(counts_sql)).mappings().all()
    counts_map = {r["status"]: int(r["count"]) for r in counts_rows}
    ordered_counts = [
        StatusCount(status=s, count=counts_map.get(s, 0))
        for s in _ALL_STATUSES
    ]

    totals = (await db.execute(totals_sql)).mappings().one()

    if statuses is None:
        active_statuses = list(_ALL_STATUSES)
    else:
        active_statuses = [
            s.strip().lower()
            for s in statuses.split(",")
            if s.strip().lower() in _ALL_STATUSES
        ]

    if active_statuses:
        offset = max(0, (page - 1) * limit)
        jobs_sql = text("""
            SELECT id, path, status, error_detail, error_count, ocr_completed_at, updated_at
            FROM   documents
            WHERE  status = ANY(:statuses)
            ORDER  BY updated_at DESC, id DESC
            LIMIT  :limit
            OFFSET :offset
        """)
        total_filtered_sql = text("""
            SELECT COUNT(*) AS total
            FROM   documents
            WHERE  status = ANY(:statuses)
        """)
        job_rows = (
            await db.execute(
                jobs_sql,
                {"statuses": active_statuses, "limit": limit, "offset": offset},
            )
        ).mappings().all()
        total_filtered = (
            await db.execute(total_filtered_sql, {"statuses": active_statuses})
        ).scalar() or 0
    else:
        job_rows = []
        total_filtered = 0

    return StatusResponse(
        counts=ordered_counts,
        jobs=[
            JobEntry(
                id=r["id"],
                path=r["path"],
                status=r["status"],
                error_detail=r["error_detail"],
                error_count=r["error_count"],
                ocr_completed_at=r["ocr_completed_at"],
                updated_at=r["updated_at"],
            )
            for r in job_rows
        ],
        total_filtered=int(total_filtered),
        total_documents=int(totals["total_documents"]),
        total_extractions=int(totals["total_extractions"]),
        total_errors=counts_map.get("error", 0),
        total_excluded=int(totals["total_excluded"]),
        max_attempts=settings.max_ocr_attempts,
        page=page,
        limit=limit,
    )


@router.post("/exclude", response_model=ExcludeResponse)
async def exclude_documents(
    body: ExcludeRequest,
    _: Annotated[str, Depends(get_current_user)],
    db: AsyncSession = Depends(get_db),
) -> ExcludeResponse:
    """Add error documents (all or selected IDs) to the exclusion blocklist."""
    if body.exclude_all_errors:
        rows = (
            await db.execute(
                text("""
                    SELECT id, path, error_detail, error_count
                    FROM   documents
                    WHERE  status = 'error'
                """)
            )
        ).mappings().all()
    elif body.ids:
        rows = (
            await db.execute(
                text("""
                    SELECT id, path, status, error_detail, error_count
                    FROM   documents
                    WHERE  id = ANY(:ids)
                """),
                {"ids": body.ids},
            )
        ).mappings().all()
    else:
        return ExcludeResponse(excluded=0)

    if not rows:
        return ExcludeResponse(excluded=0)

    had_done = any(r.get("status") == "done" for r in rows)

    for r in rows:
        await db.execute(
            text("""
                INSERT INTO excluded_files (path, reason, error_count, auto_added, created_at)
                VALUES (:path, :reason, :error_count, FALSE, NOW())
                ON CONFLICT (path) DO UPDATE
                SET reason      = COALESCE(EXCLUDED.reason, excluded_files.reason),
                    error_count = EXCLUDED.error_count,
                    auto_added  = FALSE,
                    created_at  = NOW()
            """),
            {
                "path": r["path"],
                "reason": r["error_detail"],
                "error_count": r["error_count"],
            },
        )

    doc_ids = [r["id"] for r in rows]
    await db.execute(
        text("DELETE FROM documents WHERE id = ANY(:ids)"),
        {"ids": doc_ids},
    )
    await db.commit()

    if had_done:
        await bump_search_version()

    return ExcludeResponse(excluded=len(rows))
