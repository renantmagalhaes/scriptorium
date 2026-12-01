"""
Scriptorium OCR worker.

Consumes jobs from the Redis list 'ocr_queue' (BRPOP, blocking).
For each job:
  1. Mark document as processing.
  2. Run OCR via ocr.engine.extract_text.
  3. Replace any prior extractions with the new text.
  4. Mark document as done (or error on failure).

Crash-safe: if the worker dies mid-job the row stays as 'processing'.
The scanner will re-enqueue it on the next pass when it detects the file
is still present but the status hasn't advanced (the scanner sets status
back to 'pending' if content_hash changes; stale 'processing' rows are
naturally retried on restart via the MISS_THRESHOLD guard being skipped
for files that are still present).

NOTE: this worker never writes to CORPUS_ROOT.  The corpus mount is
read-only.  All OCR temp files go to /tmp (tmpfs in the container).
"""

import hashlib
import json
import logging
import os
import time
from pathlib import Path

import psycopg2
import psycopg2.extras
import redis

from ocr.engine import OCRError, extract_text

# ─── Configuration ────────────────────────────────────────────────────────────
CORPUS_ROOT      = Path(os.environ["CORPUS_ROOT"]).resolve()
DB_URL           = os.environ["DATABASE_URL"]
REDIS_URL        = os.environ["REDIS_URL"]
OCR_ENGINE       = os.environ.get("OCR_ENGINE", "tesseract")
MAX_OCR_ATTEMPTS = int(os.environ.get("MAX_OCR_ATTEMPTS", "5"))
SEARCH_VERSION_KEY = "scriptorium:search:version"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [worker] %(levelname)s %(message)s",
)
log = logging.getLogger("worker")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65_536), b""):
            h.update(chunk)
    return h.hexdigest()


def _ensure_schema(db) -> None:
    """Apply idempotent schema updates if worker starts before web."""
    cur = db.cursor()
    try:
        cur.execute("""
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'documents' AND column_name = 'error_count'
        """)
        if cur.fetchone() is None:
            cur.execute("ALTER TABLE documents ADD COLUMN IF NOT EXISTS error_count INTEGER NOT NULL DEFAULT 0")

        cur.execute("SELECT to_regclass('public.excluded_files')")
        if cur.fetchone()[0] is None:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS excluded_files (
                    id          BIGSERIAL   PRIMARY KEY,
                    path        TEXT        UNIQUE NOT NULL,
                    reason      TEXT,
                    error_count INTEGER     NOT NULL DEFAULT 0,
                    auto_added  BOOLEAN     NOT NULL DEFAULT FALSE,
                    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            cur.execute("CREATE INDEX IF NOT EXISTS idx_excluded_files_path ON excluded_files (path)")
        cur.execute("SELECT to_regclass('public.idx_excluded_files_path_trgm')")
        if cur.fetchone()[0] is None:
            cur.execute("CREATE INDEX IF NOT EXISTS idx_excluded_files_path_trgm ON excluded_files USING GIN (path gin_trgm_ops)")
        db.commit()
    except psycopg2.Error as e:
        db.rollback()
        log.warning("Schema check/migration note: %s", e)
    finally:
        cur.close()


def _record_failure(db, cur, doc_id: int, rel_path: str, prev_error_count: int, err: Exception) -> None:
    err_msg = str(err)[:2000] if str(err) else type(err).__name__
    new_error_count = (prev_error_count or 0) + 1
    if isinstance(err, OCRError):
        log.error(
            "OCR error doc_id=%d attempt=%d/%d path=%s: %s",
            doc_id, new_error_count, MAX_OCR_ATTEMPTS, rel_path, err,
        )
    else:
        log.exception(
            "Unexpected error doc_id=%d attempt=%d/%d path=%s",
            doc_id, new_error_count, MAX_OCR_ATTEMPTS, rel_path,
        )

    if new_error_count >= MAX_OCR_ATTEMPTS:
        cur.execute(
            """
            INSERT INTO excluded_files (path, reason, error_count, auto_added, created_at)
            VALUES (%s, %s, %s, TRUE, NOW())
            ON CONFLICT (path) DO UPDATE
            SET reason      = EXCLUDED.reason,
                error_count = EXCLUDED.error_count,
                auto_added  = TRUE,
                created_at  = NOW()
            """,
            (rel_path, err_msg, new_error_count),
        )
        cur.execute("DELETE FROM documents WHERE id = %s", (doc_id,))
        db.commit()
        log.warning(
            "Auto-excluded path=%s after %d/%d failed attempts",
            rel_path, new_error_count, MAX_OCR_ATTEMPTS,
        )
    else:
        cur.execute(
            """
            UPDATE documents
            SET status='error', error_detail=%s, error_count=%s, updated_at=NOW()
            WHERE id=%s
            """,
            (err_msg, new_error_count, doc_id),
        )
        db.commit()


def _bump_search_version(rdb: redis.Redis) -> None:
    try:
        new_ver = rdb.incr(SEARCH_VERSION_KEY)
        current_prefix = f"scriptorium:search:v{new_ver}:"
        cursor = 0
        while True:
            cursor, keys = rdb.scan(cursor=cursor, match="scriptorium:search:v*:*", count=500)
            stale = [
                k for k in keys
                if k != SEARCH_VERSION_KEY and not k.startswith(current_prefix)
            ]
            if stale:
                rdb.unlink(*stale)
            if cursor == 0:
                break
    except Exception as e:
        log.warning("Failed to bump/clean search cache version: %s", e)


# ─── Job processing ───────────────────────────────────────────────────────────

def _process(db, rdb: redis.Redis, job: dict) -> None:
    doc_id   = job["document_id"]
    rel_path = job["path"]
    file_path = CORPUS_ROOT / rel_path

    cur = db.cursor(cursor_factory=psycopg2.extras.RealDictCursor)

    # Skip if this path is on the exclusion blocklist
    cur.execute("SELECT 1 FROM excluded_files WHERE path = %s", (rel_path,))
    if cur.fetchone() is not None:
        log.info("Skipping excluded path doc_id=%d path=%s", doc_id, rel_path)
        return

    cur.execute(
        "SELECT id, status, error_count, content_hash FROM documents WHERE id = %s",
        (doc_id,),
    )
    doc = cur.fetchone()
    if doc is None:
        log.warning("doc_id=%d not found (already purged?), skipping", doc_id)
        return

    prev_status = doc["status"]
    prev_error_count = doc["error_count"] or 0

    # ── Mark as processing ────────────────────────────────────────────────────
    cur.execute(
        "UPDATE documents SET status='processing', updated_at=NOW() WHERE id=%s",
        (doc_id,),
    )
    db.commit()

    # ── Run OCR ───────────────────────────────────────────────────────────────
    try:
        pages = extract_text(file_path, engine=OCR_ENGINE)
    except Exception as e:
        db.rollback()
        _record_failure(db, cur, doc_id, rel_path, prev_error_count, e)
        if prev_status == "done":
            _bump_search_version(rdb)
        return

    # ── Persist extractions ───────────────────────────────────────────────────
    content_hash = doc["content_hash"]
    if content_hash is None:
        try:
            content_hash = _sha256(file_path)
        except OSError:
            content_hash = None

    try:
        cur.execute("DELETE FROM extractions WHERE document_id = %s", (doc_id,))

        inserted = 0
        for page_num, text in pages:
            clean_text = text.replace("\x00", "")
            if clean_text.strip():
                cur.execute(
                    "INSERT INTO extractions (document_id, page, text, created_at) VALUES (%s,%s,%s,NOW())",
                    (doc_id, page_num, clean_text),
                )
                inserted += 1

        cur.execute(
            """
            UPDATE documents
            SET status='done',
                ocr_completed_at=NOW(),
                error_detail=NULL,
                error_count=0,
                content_hash=COALESCE(content_hash, %s),
                updated_at=NOW()
            WHERE id=%s
            """,
            (content_hash, doc_id),
        )
        db.commit()
    except psycopg2.OperationalError:
        raise
    except Exception as e:
        db.rollback()
        _record_failure(db, cur, doc_id, rel_path, prev_error_count, e)
        if prev_status == "done":
            _bump_search_version(rdb)
        return

    _bump_search_version(rdb)
    log.info("Done doc_id=%d path=%s pages=%d extractions=%d",
             doc_id, rel_path, len(pages), inserted)


# ─── Main loop ────────────────────────────────────────────────────────────────

def main() -> None:
    log.info(
        "OCR worker starting — engine=%s max_attempts=%d corpus=%s",
        OCR_ENGINE, MAX_OCR_ATTEMPTS, CORPUS_ROOT,
    )

    while True:
        try:
            db  = psycopg2.connect(DB_URL)
            _ensure_schema(db)
            rdb = redis.from_url(REDIS_URL, decode_responses=True)
            log.info("Connected to DB and Redis")

            while True:
                try:
                    # Block up to 5 s waiting for a job; loops on empty queue.
                    item = rdb.brpop("ocr_queue", timeout=5)
                    if item is None:
                        continue
                    _, payload = item
                    job = json.loads(payload)
                    log.info("Job received: doc_id=%d path=%s",
                             job["document_id"], job["path"])
                    _process(db, rdb, job)

                except psycopg2.OperationalError as e:
                    log.error("DB connection lost: %s — reconnecting", e)
                    break
                except Exception:
                    log.exception("Unexpected error processing job")
                    try:
                        db.rollback()
                    except Exception:
                        pass
                    time.sleep(1)

            try:
                db.close()
                rdb.close()
            except Exception:
                pass

        except Exception:
            log.exception("Failed to connect — retrying in 5s")
            time.sleep(5)


if __name__ == "__main__":
    main()
