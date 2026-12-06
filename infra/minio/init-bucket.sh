#!/bin/sh
set -e

echo "[minio-init] Waiting for MinIO at ${MINIO_INTERNAL_ENDPOINT:-http://minio:9000} ..."
until mc alias set local "${MINIO_INTERNAL_ENDPOINT:-http://minio:9000}" "${MINIO_ROOT_USER}" "${MINIO_ROOT_PASSWORD}" >/dev/null 2>&1; do
  sleep 1
done

BUCKET="${MINIO_BUCKET:-episcope-data}"
mc mb --ignore-existing "local/${BUCKET}"

echo "[minio-init] Bucket '${BUCKET}' is ready."
