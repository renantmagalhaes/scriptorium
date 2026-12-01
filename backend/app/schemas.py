from datetime import datetime
from typing import Optional
from pydantic import BaseModel


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class SearchResult(BaseModel):
    doc_id: int
    path: str
    status: str
    ocr_completed_at: Optional[datetime]
    updated_at: datetime
    snippet: str   # safe HTML: only <mark> tags; all other chars entity-escaped
    rank: float


class SearchResponse(BaseModel):
    results: list[SearchResult]
    total: int
    query: str
    page: int
    limit: int


class ExtractionPage(BaseModel):
    id: int
    page: Optional[int]
    text: str
    original_text: Optional[str]


class ExtractionListResponse(BaseModel):
    doc_id: int
    path: str
    pages: list[ExtractionPage]


class ExtractionUpdateRequest(BaseModel):
    text: str


class AdminSettings(BaseModel):
    preserve_catalog: bool


class OrphanDoc(BaseModel):
    id: int
    path: str
    status: str
    ocr_completed_at: Optional[datetime]
    extraction_count: int


class OrphansResponse(BaseModel):
    orphans: list[OrphanDoc]
    total: int


class PurgeRequest(BaseModel):
    ids: list[int]


class PurgeResponse(BaseModel):
    deleted: int


class StatusCount(BaseModel):
    status: str
    count: int


class JobEntry(BaseModel):
    id: int
    path: str
    status: str
    error_detail: Optional[str]
    error_count: int
    ocr_completed_at: Optional[datetime]
    updated_at: datetime


class StatusResponse(BaseModel):
    counts: list[StatusCount]
    jobs: list[JobEntry]
    total_filtered: int
    total_documents: int
    total_extractions: int
    total_errors: int
    total_excluded: int
    max_attempts: int
    page: int
    limit: int


class ExcludeRequest(BaseModel):
    ids: list[int] = []
    exclude_all_errors: bool = False


class ExcludeResponse(BaseModel):
    excluded: int


class ExcludedFileEntry(BaseModel):
    id: int
    path: str
    reason: Optional[str]
    error_count: int
    auto_added: bool
    created_at: datetime


class ExcludedSummaryResponse(BaseModel):
    total: int
    auto_count: int
    manual_count: int


class ExcludedFilesResponse(BaseModel):
    items: list[ExcludedFileEntry]
    total: int
    filtered_total: int
    auto_count: int
    manual_count: int
    page: int
    limit: int


class UnexcludeRequest(BaseModel):
    ids: list[int] = []
    mode: str = "ids"  # "ids" | "all" | "auto" | "manual" | "pattern"
    pattern: Optional[str] = None
    dry_run: bool = False


class UnexcludeResponse(BaseModel):
    removed: int
    matched: int = 0


class CacheStatsResponse(BaseModel):
    entries: int
    version: int
    ttl_days: int


class CacheResetResponse(BaseModel):
    cleared: int
    version: int
