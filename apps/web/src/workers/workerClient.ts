import * as Comlink from 'comlink';
import type { EpisodeWorkerApi } from './types';

let workerInstance: Worker | null = null;
let proxyInstance: Comlink.Remote<EpisodeWorkerApi> | null = null;

/**
 * Reusable singleton Comlink proxy for the Parquet/Mock Web Worker.
 */
export function getEpisodeWorker(): Comlink.Remote<EpisodeWorkerApi> {
  if (!proxyInstance) {
    workerInstance = new Worker(new URL('./parquet.worker.ts', import.meta.url), {
      type: 'module',
    });
    proxyInstance = Comlink.wrap<EpisodeWorkerApi>(workerInstance);
  }
  return proxyInstance;
}

export function terminateEpisodeWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
    proxyInstance = null;
  }
}
