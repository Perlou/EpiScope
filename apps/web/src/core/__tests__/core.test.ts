import { describe, expect, it } from 'vitest';
import { MasterClock } from '@/core/MasterClock';
import { analyzeSoAEpisode } from '@/core/PrecheckAnalyzer';
import { EpisodeBufferLRU, TimelineBuffer } from '@/core/TimelineBuffer';
import { UrdfRig } from '@/core/UrdfRig';
import { buildSyntheticSoA } from '@/workers/parquet.worker';

describe('EpiScope Phase 1 Core Engines', () => {
  it('enforces ROS Z-up -> Three.js Y-up (-Math.PI / 2) alignment on UrdfRig root', () => {
    const rig = new UrdfRig();
    expect(rig.robotRoot.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    rig.dispose();
  });

  it('packs SoA buffers zero-copy and interpolates accurately via binary search + Lerp', () => {
    const payload = buildSyntheticSoA({
      episodeId: 'test-clean',
      episodeCode: 'EP-TEST-01',
      taskName: 'clean_test',
      durationSec: 10,
      fps: 30,
      seed: 1,
      injectAnomalies: false,
    });

    const buffer = new TimelineBuffer(payload);
    // Verify zero-copy subarray shares underlying ArrayBuffer
    const ch0 = buffer.getObsChannel(0);
    expect(ch0.buffer).toBe(payload.obsState.buffer);
    expect(ch0.length).toBe(payload.numFrames);

    // Midpoint linear interpolation check between frame 10 and frame 11
    const t10 = payload.timestamps[10];
    const t11 = payload.timestamps[11];
    const tMid = (t10 + t11) / 2;

    const outObs = new Float32Array(payload.numJoints);
    const outAct = new Float32Array(payload.numJoints);
    const res = buffer.sampleInto(tMid, outObs, outAct);

    expect(res.leftIndex).toBe(10);
    expect(res.alpha).toBeCloseTo(0.5, 4);
    for (let j = 0; j < payload.numJoints; j++) {
      const expectedObs =
        (payload.obsState[j * payload.numFrames + 10] +
          payload.obsState[j * payload.numFrames + 11]) /
        2;
      expect(outObs[j]).toBeCloseTo(expectedObs, 4);
    }
  });

  it('detects injected frame drops, joint velocity spikes, and sustained tracking errors', () => {
    const payload = buildSyntheticSoA({
      episodeId: 'test-anom',
      episodeCode: 'EP-TEST-02',
      taskName: 'anom_test',
      durationSec: 20,
      fps: 30,
      seed: 42,
      injectAnomalies: true,
    });

    expect(payload.precheckSummary.dropFrameCount).toBeGreaterThanOrEqual(1);
    expect(payload.precheckSummary.velocitySpikeCount).toBeGreaterThanOrEqual(1);
    expect(payload.precheckSummary.trackingErrorCount).toBeGreaterThanOrEqual(1);

    const hasDropNear42 = payload.anomalies.some(
      (a) => a.category === 'frame_drop' && Math.abs(a.startTimeSec - 4.2) < 0.2,
    );
    const hasSpikeOnJ3 = payload.anomalies.some(
      (a) =>
        a.category === 'velocity_spike' &&
        a.jointName === 'panda_joint3' &&
        Math.abs(a.startTimeSec - 9.6) < 0.25,
    );
    const hasErrOnJ5 = payload.anomalies.some(
      (a) =>
        a.category === 'tracking_error' &&
        a.jointName === 'panda_joint5' &&
        a.startTimeSec >= 12.8 &&
        a.startTimeSec <= 13.5,
    );

    expect(hasDropNear42).toBe(true);
    expect(hasSpikeOnJ3).toBe(true);
    expect(hasErrOnJ5).toBe(true);
  });

  it('uses adaptive frame-drop threshold for 20Hz datasets so normal 50ms intervals do not false-positive', () => {
    const n = 40;
    const timestamps = new Float64Array(n);
    const frameIndices = new Int32Array(n);
    const obsState = new Float32Array(n);
    const action = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      timestamps[i] = i * 0.05; // 20Hz = 50ms spacing
      frameIndices[i] = i;
    }

    const res = analyzeSoAEpisode(timestamps, frameIndices, obsState, action, ['j1'], 20, {
      adaptiveDropThreshold: true,
      fixedDropThresholdSec: 0.04,
      dropFactor: 1.5,
    });
    expect(res.summary.effectiveDropThresholdMs).toBe(75);
    expect(res.summary.dropFrameCount).toBe(0);
  });

  it('caps in-memory episodes in EpisodeBufferLRU and drives MasterClock anomaly jumps', () => {
    const lru = new EpisodeBufferLRU(2);
    const b1 = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-1',
        episodeCode: 'EP-1',
        taskName: 't1',
        durationSec: 16,
        fps: 30,
        seed: 1,
        injectAnomalies: true,
      }),
    );
    const b2 = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-2',
        episodeCode: 'EP-2',
        taskName: 't2',
        durationSec: 10,
        fps: 30,
        seed: 2,
        injectAnomalies: false,
      }),
    );
    const b3 = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-3',
        episodeCode: 'EP-3',
        taskName: 't3',
        durationSec: 10,
        fps: 30,
        seed: 3,
        injectAnomalies: false,
      }),
    );

    lru.set('ep-1', b1);
    lru.set('ep-2', b2);
    lru.set('ep-3', b3);
    expect(lru.get('ep-1')).toBeUndefined();
    expect(lru.get('ep-2')).toBe(b2);
    expect(lru.get('ep-3')).toBe(b3);

    const clock = new MasterClock();
    clock.loadBuffer(b1, 0);
    clock.jumpToAnomaly(1);
    expect(clock.getCurrentTime()).toBeGreaterThan(3.5);
    expect(clock.getHighlight().reason).toBeTruthy();
  });
});
