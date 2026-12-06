import type { AsyncBuffer } from 'hyparquet';

/**
 * Creates a hyparquet-compatible AsyncBuffer backed by HTTP Range requests (206 Partial Content).
 * Reads Parquet footer and requested column chunks without downloading full files.
 */
export async function createRangeAsyncBuffer(
  url: string,
  authToken?: string,
): Promise<AsyncBuffer> {
  const headers: Record<string, string> = {};
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  // Probe total byte length via HEAD (fallback to bytes=0-0 Range probe)
  let byteLength = 0;
  const headRes = await fetch(url, { method: 'HEAD', headers });
  if (headRes.ok) {
    const lenHeader = headRes.headers.get('Content-Length');
    if (lenHeader) {
      byteLength = Number.parseInt(lenHeader, 10);
    }
  }

  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    const probeRes = await fetch(url, {
      method: 'GET',
      headers: { ...headers, Range: 'bytes=0-0' },
    });
    if (!probeRes.ok && probeRes.status !== 206) {
      throw new Error(`Failed to probe Parquet file size (${probeRes.status}): ${url}`);
    }
    const contentRange = probeRes.headers.get('Content-Range');
    const match = contentRange?.match(/\/(\d+)$/);
    if (match) {
      byteLength = Number.parseInt(match[1], 10);
    } else {
      const buf = await probeRes.arrayBuffer();
      byteLength = buf.byteLength;
    }
  }

  return {
    byteLength,
    async slice(start: number, end?: number): Promise<ArrayBuffer> {
      const safeEnd = end !== undefined ? Math.min(end, byteLength) : byteLength;
      if (safeEnd <= start) {
        return new ArrayBuffer(0);
      }
      const rangeHeader = `bytes=${start}-${safeEnd - 1}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { ...headers, Range: rangeHeader },
      });
      if (res.status !== 206 && res.status !== 200) {
        throw new Error(`Range request failed (${res.status}) for ${rangeHeader}`);
      }
      const fullBuf = await res.arrayBuffer();
      if (res.status === 200 && (start > 0 || safeEnd < fullBuf.byteLength)) {
        return fullBuf.slice(start, safeEnd);
      }
      return fullBuf;
    },
  };
}
