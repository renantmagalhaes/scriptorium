from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str
    redis_url: str
    corpus_root: str = "/corpus"
    preserve_catalog: bool = True
    max_ocr_attempts: int = 5
    search_cache_ttl_days: int = 30  # 0 = persistent (no expiry); invalidated on corpus changes
    ui_username: str
    ui_password: str
    secret_key: str
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 8  # 8-hour sessions

    model_config = {"env_file": ".env"}


settings = Settings()
