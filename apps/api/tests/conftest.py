from collections.abc import AsyncGenerator
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.core.storage import storage_client
from app.main import create_app
from app.models import Base, Episode, QAStatus, User, UserRole
from scripts.seed import PANDA_JOINTS, build_lerobot_parquet_bytes


@pytest_asyncio.fixture()
async def test_ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage_dir = tmp_path / "storage"
    storage_dir.mkdir(parents=True, exist_ok=True)
    db_file = tmp_path / "test.db"

    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(storage_dir))
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    get_settings.cache_clear()

    test_engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}", future=True)
    session_factory = async_sessionmaker(
        bind=test_engine, class_=AsyncSession, expire_on_commit=False
    )

    async with test_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    # Seed 3 RBAC users & 1 real Parquet episode
    async with session_factory() as db:
        admin = User(
            email="admin@test.dev",
            username="admin_u",
            hashed_password=hash_password("pass123"),
            role=UserRole.ADMIN,
        )
        reviewer = User(
            email="reviewer@test.dev",
            username="reviewer_u",
            hashed_password=hash_password("pass123"),
            role=UserRole.REVIEWER,
        )
        algo = User(
            email="algo@test.dev",
            username="algo_u",
            hashed_password=hash_password("pass123"),
            role=UserRole.ALGORITHM,
        )
        db.add_all([admin, reviewer, algo])
        await db.flush()

        pq_bytes = build_lerobot_parquet_bytes(
            fps=30.0,
            duration_sec=14.0,
            seed=42,
            anomalies={"drop": True, "spike_joint": 2, "err_joint": 4},
        )
        storage_client.put_bytes("episodes/EP-TEST-1/episode.parquet", pq_bytes)

        ep = Episode(
            episode_code="EP-TEST-1",
            dataset_name="test/dataset",
            robot_type="franka_panda",
            task_name="test_pick_place",
            fps=30.0,
            num_frames=418,
            duration_sec=13.9,
            parquet_key="episodes/EP-TEST-1/episode.parquet",
            video_keys={},
            urdf_key="/robots/panda/panda_primitive.urdf",
            joint_names=PANDA_JOINTS,
            qa_status=QAStatus.PENDING,
        )
        db.add(ep)
        await db.commit()
        await db.refresh(ep)

        tokens = {
            "admin": create_access_token(admin),
            "reviewer": create_access_token(reviewer),
            "algorithm": create_access_token(algo),
        }
        episode_id = ep.id

    app = create_app()

    async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        yield {
            "client": client,
            "tokens": tokens,
            "episode_id": episode_id,
            "parquet_bytes": pq_bytes,
            "session_factory": session_factory,
        }

    await test_engine.dispose()
    get_settings.cache_clear()
