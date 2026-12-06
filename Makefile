.PHONY: dev-web build-web test-web typecheck-web lint-web dev-api dev-worker seed-api test-api lint-api up down logs ci-local

dev-web:
	pnpm --filter @episcope/web dev

build-web:
	pnpm --filter @episcope/web build

typecheck-web:
	pnpm --filter @episcope/web typecheck

test-web:
	pnpm --filter @episcope/web test

lint-web:
	pnpm --filter @episcope/web lint

dev-api:
	cd apps/api && .venv/bin/uvicorn app.main:app --reload --port 8000

dev-worker:
	cd apps/api && .venv/bin/python -m app.worker

seed-api:
	cd apps/api && .venv/bin/python scripts/seed.py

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
