.PHONY: dev-web build-web test-web typecheck-web dev-api seed-api test-api lint-api

dev-web:
	pnpm --filter @episcope/web dev

build-web:
	pnpm --filter @episcope/web build

typecheck-web:
	pnpm --filter @episcope/web typecheck

test-web:
	pnpm --filter @episcope/web test

dev-api:
	cd apps/api && .venv/bin/uvicorn app.main:app --reload --port 8000

seed-api:
	cd apps/api && .venv/bin/python scripts/seed.py

test-api:
	cd apps/api && .venv/bin/pytest -v

lint-api:
	cd apps/api && .venv/bin/ruff check app scripts tests
