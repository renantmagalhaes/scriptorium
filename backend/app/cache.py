import asyncio
import hashlib
import logging

import redis.asyncio as aioredis

from .config import settings
from .schemas import SearchResponse

log = logging.getLogger("search.cache")

SEARCH_VERSION_KEY = "scriptorium:search:version"
_KEY_PREFIX = "scriptorium:search"

_redis_client: aioredis.Redis | None = None
_cleanup_tasks: set[asyncio.Task] = set()


def _get_redis() -> aioredis.Redis:
    global _redis_client
    if _redis_client is None:
        _redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
    return _redis_client


async def close_cache_client() -> None:
    global _redis_client
    for task in list(_cleanup_tasks):
        task.cancel()
    _cleanup_tasks.clear()
    if _redis_client is not None:
        try:
            await _redis_client.aclose()
        except Exception:
            pass
        _redis_client = None


def _cache_key(version: str | int, q: str, page: int, limit: int) -> str:
    digest = hashlib.sha256(f"{q}\x00{page}\x00{limit}".encode("utf-8")).hexdigest()
    return f"{_KEY_PREFIX}:v{version}:{digest}"


async def get_cached_search(q: str, page: int, limit: int) -> tuple[SearchResponse | None, str]:
    """Return (cached_response_or_None, current_search_version). Fails open on Redis error."""
    if settings.search_cache_ttl_days < 0:
        return None, "0"
    try:
        r = _get_redis()
        version = await r.get(SEARCH_VERSION_KEY)
        if version is None:
            await r.setnx(SEARCH_VERSION_KEY, "1")
            version = await r.get(SEARCH_VERSION_KEY) or "1"

        raw = await r.get(_cache_key(version, q, page, limit))
        if raw is None:
            return None, version
        return SearchResponse.model_validate_json(raw), version
    except Exception as e:
        log.warning("Search cache read failed (falling back to DB): %s", e)
        return None, "0"


async def set_cached_search(version: str, q: str, page: int, limit: int, response: SearchResponse) -> None:
    """Store SearchResponse under the exact version read before querying DB.
    TTL = 0 stores persistently (no expiry)."""
    if settings.search_cache_ttl_days < 0 or version == "0":
        return
    try:
        r = _get_redis()
        current_version = await r.get(SEARCH_VERSION_KEY)
        if current_version is not None and current_version != version:
            return
        key = _cache_key(version, q, page, limit)
        payload = response.model_dump_json()
        if settings.search_cache_ttl_days == 0:
            await r.set(key, payload)
        else:
            await r.set(key, payload, ex=settings.search_cache_ttl_days * 86400)
    except Exception as e:
        log.warning("Search cache write failed: %s", e)


async def cleanup_old_cache_versions(current_version: str | int) -> int:
    """UNLINK all cached search keys belonging to versions other than current_version."""
    current_prefix = f"{_KEY_PREFIX}:v{current_version}:"
    deleted = 0
    try:
        r = _get_redis()
        cursor = 0
        while True:
            cursor, keys = await r.scan(cursor=cursor, match=f"{_KEY_PREFIX}:v*:*", count=500)
            stale = [
                k for k in keys
                if k != SEARCH_VERSION_KEY and not k.startswith(current_prefix)
            ]
            if stale:
                deleted += await r.unlink(*stale)
            if cursor == 0:
                break
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log.warning("Search cache cleanup failed: %s", e)
    return deleted


async def bump_search_version() -> None:
    """Invalidate all cached search results in O(1) and clean up old version keys."""
    try:
        r = _get_redis()
        new_version = await r.incr(SEARCH_VERSION_KEY)
        task = asyncio.create_task(cleanup_old_cache_versions(new_version))
        _cleanup_tasks.add(task)
        task.add_done_callback(_cleanup_tasks.discard)
    except Exception as e:
        log.warning("Search cache version bump failed: %s", e)


async def reset_search_cache() -> tuple[int, int]:
    """Immediately invalidate and UNLINK all cached search entries.
    Returns (cleared_keys_count, new_version)."""
    r = _get_redis()
    new_version = await r.incr(SEARCH_VERSION_KEY)
    cleared = await cleanup_old_cache_versions(new_version)
    return cleared, int(new_version)


async def get_search_cache_stats() -> dict:
    """Return current search cache statistics (entries count, version, ttl_days)."""
    r = _get_redis()
    version = await r.get(SEARCH_VERSION_KEY) or "1"
    entries = 0
    cursor = 0
    prefix = f"{_KEY_PREFIX}:v{version}:"
    while True:
        cursor, keys = await r.scan(cursor=cursor, match=f"{prefix}*", count=500)
        entries += len(keys)
        if cursor == 0:
            break
    return {
        "entries": entries,
        "version": int(version),
        "ttl_days": settings.search_cache_ttl_days,
    }
