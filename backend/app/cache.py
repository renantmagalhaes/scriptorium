import hashlib
import logging

import redis.asyncio as aioredis

from .config import settings
from .schemas import SearchResponse

log = logging.getLogger("search.cache")

SEARCH_VERSION_KEY = "scriptorium:search:version"
_KEY_PREFIX = "scriptorium:search"

_redis_client: aioredis.Redis | None = None


def _get_redis() -> aioredis.Redis:
    global _redis_client
    if _redis_client is None:
        _redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
    return _redis_client


async def close_cache_client() -> None:
    global _redis_client
    if _redis_client is not None:
        try:
            await _redis_client.aclose()
        except Exception:
            pass
        _redis_client = None


def _cache_key(version: str, q: str, page: int, limit: int) -> str:
    digest = hashlib.sha256(f"{q}\x00{page}\x00{limit}".encode("utf-8")).hexdigest()
    return f"{_KEY_PREFIX}:v{version}:{digest}"


async def get_cached_search(q: str, page: int, limit: int) -> tuple[SearchResponse | None, str]:
    """Return (cached_response_or_None, current_search_version). Fails open on Redis error."""
    try:
        r = _get_redis()
        version = await r.get(SEARCH_VERSION_KEY)
        if version is None:
            # Initialize version atomically only if unset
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
    """Store SearchResponse under the exact version read before querying DB."""
    if settings.search_cache_ttl_seconds <= 0 or version == "0":
        return
    try:
        r = _get_redis()
        # Only populate if version hasn't advanced while the DB query was running,
        # preventing a concurrent edit/OCR completion from caching stale results.
        current_version = await r.get(SEARCH_VERSION_KEY)
        if current_version is not None and current_version != version:
            return
        await r.set(
            _cache_key(version, q, page, limit),
            response.model_dump_json(),
            ex=settings.search_cache_ttl_seconds,
        )
    except Exception as e:
        log.warning("Search cache write failed: %s", e)


async def bump_search_version() -> None:
    """Invalidate all cached search results in O(1) by incrementing the version counter."""
    try:
        r = _get_redis()
        await r.incr(SEARCH_VERSION_KEY)
    except Exception as e:
        log.warning("Search cache version bump failed: %s", e)
