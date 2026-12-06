from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "EpiScope API"
    api_v1_prefix: str = "/api/v1"
    debug: bool = False

    # Database (PostgreSQL in Docker/Prod; SQLite async supported for lightweight local/test runs)
    database_url: str = "sqlite+aiosqlite:///./data/episcope.db"

    # Redis (optional graceful fallback in local dev/test)
    redis_url: str = "redis://localhost:6379/0"

    # Object Storage ("s3" for MinIO/S3, "local" for zero-dependency local disk)
    storage_backend: str = "local"
    local_storage_dir: str = "./data/storage"
    minio_internal_endpoint: str = "http://localhost:9000"
    minio_public_endpoint: str = "http://localhost:9000"
    minio_root_user: str = "episcope_minio"
    minio_root_password: str = "episcope_minio_pass"
    minio_bucket: str = "episcope-data"
    minio_region: str = "us-east-1"

    # Auth / JWT & Enterprise Ed25519 License Keys
    jwt_secret_key: str = "episcope-dev-secret-change-in-production-32chars"
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 720
    stripe_webhook_secret: str = "whsec_episcope_dev_secret"
    license_ed25519_private_key_b64: str = ""
    license_ed25519_public_key_b64: str = ""

    # CORS
    cors_origins: str = "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173"

    # EpiCopilot LLM (Phase 3 ready)
    llm_provider: str = "deepseek"
    llm_base_url: str = "https://api.deepseek.com/v1"
    llm_api_key: str = ""
    llm_model: str = "deepseek-chat"
    llm_timeout_seconds: int = 15

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def resolved_local_storage_path(self) -> Path:
        p = Path(self.local_storage_dir).resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()
