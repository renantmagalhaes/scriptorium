from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from .config import settings

engine = create_async_engine(settings.database_url, pool_pre_ping=True)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def ensure_schema() -> None:
    """Apply idempotent schema updates for existing databases."""
    async with engine.begin() as conn:
        has_error_count = (await conn.execute(text("""
            SELECT 1
            FROM   information_schema.columns
            WHERE  table_schema = 'public'
              AND  table_name   = 'documents'
              AND  column_name  = 'error_count'
        """))).scalar()
        if not has_error_count:
            await conn.execute(text(
                "ALTER TABLE documents ADD COLUMN IF NOT EXISTS error_count INTEGER NOT NULL DEFAULT 0"
            ))

        has_excluded = (await conn.execute(
            text("SELECT to_regclass('public.excluded_files')")
        )).scalar()
        if not has_excluded:
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS excluded_files (
                    id          BIGSERIAL   PRIMARY KEY,
                    path        TEXT        UNIQUE NOT NULL,
                    reason      TEXT,
                    error_count INTEGER     NOT NULL DEFAULT 0,
                    auto_added  BOOLEAN     NOT NULL DEFAULT FALSE,
                    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """))
            await conn.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_excluded_files_path ON excluded_files (path)"
            ))

        has_trgm_idx = (await conn.execute(
            text("SELECT to_regclass('public.idx_excluded_files_path_trgm')")
        )).scalar()
        if not has_trgm_idx:
            await conn.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_excluded_files_path_trgm "
                "ON excluded_files USING GIN (path gin_trgm_ops)"
            ))

        has_digits_idx = (await conn.execute(
            text("SELECT to_regclass('public.idx_extractions_digits_trgm')")
        )).scalar()
        if not has_digits_idx:
            await conn.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_extractions_digits_trgm "
                "ON extractions USING GIN (regexp_replace(text, '[^0-9]', '', 'g') gin_trgm_ops)"
            ))


async def get_db():
    async with SessionLocal() as session:
        yield session
