.PHONY: dev-web build-web test-web test-e2e typecheck-web lint-web dev-api dev-worker seed-api import-hf test-api lint-api up down logs ci-local init-prod-env license-keygen smoke-test sim-robot sim-robot-aloha

dev-web:
	pnpm --filter @episcope/web dev

build-web:
	pnpm --filter @episcope/web build

typecheck-web:
	pnpm --filter @episcope/web typecheck

test-web:
	pnpm --filter @episcope/web test

test-e2e:
	pnpm --filter @episcope/web test:e2e

lint-web:
	pnpm --filter @episcope/web lint

dev-api:
	cd apps/api && .venv/bin/uvicorn app.main:app --reload --port 8000

dev-worker:
	cd apps/api && .venv/bin/python -m app.worker

seed-api:
	cd apps/api && .venv/bin/python scripts/seed.py

import-hf:
	cd apps/api && .venv/bin/python scripts/ingest_lerobot.py --repo lerobot/aloha_sim_insertion_human --count 2

test-api:
	cd apps/api && .venv/bin/pytest -v

lint-api:
	cd apps/api && .venv/bin/ruff check app scripts tests alembic ../../packages/episcope-sdk/episcope

up:
	docker compose -f infra/docker-compose.yml up -d --build

down:
	docker compose -f infra/docker-compose.yml down

logs:
	docker compose -f infra/docker-compose.yml logs -f

ci-local: typecheck-web lint-web test-web build-web lint-api test-api

init-prod-env:
	bash infra/scripts/init-prod-env.sh --domain studio.episcope.corp --out .env.prod

license-keygen:
	cd apps/api && .venv/bin/python scripts/license_cli.py keygen

smoke-test:
	cd apps/api && .venv/bin/python scripts/smoke_test.py --base-url http://127.0.0.1:8001 --web-url http://localhost:5173

sim-robot:
	cd apps/api && .venv/bin/python scripts/ros2_foxglove_sim.py --host 127.0.0.1 --port 8765 --robot franka --hz 30

sim-robot-aloha:
	cd apps/api && .venv/bin/python scripts/ros2_foxglove_sim.py --host 127.0.0.1 --port 8765 --robot aloha --hz 30
