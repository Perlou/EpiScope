import { McapWriter } from '@mcap/core';
import { describe, expect, it } from 'vitest';
import { dispatchAgentClientAction } from '@/core/AgentActionDispatcher';
import { evaluatePlotExpression } from '@/core/ExpressionEngine';
import { masterClock, MasterClock } from '@/core/MasterClock';
import { parseMcapBytes } from '@/core/McapParser';
import { PointCloudLayer } from '@/core/PointCloudLayer';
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

  it('whitelists seek_viewport in AgentActionDispatcher and drives MasterClock directly', async () => {
    const b = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-dispatch',
        episodeCode: 'EP-D',
        taskName: 'dispatch',
        durationSec: 15,
        fps: 30,
        seed: 7,
        injectAnomalies: false,
      }),
    );
    masterClock.loadBuffer(b, 0);

    // Reject unknown action
    const rejected = await dispatchAgentClientAction({
      action: 'eval_js',
      payload: { timestamp: 5.0 },
    });
    expect(rejected).toBe(false);

    // Accept seek_viewport
    const accepted = await dispatchAgentClientAction({
      action: 'seek_viewport',
      payload: {
        timestamp: 7.25,
        highlight_joint: 'panda_joint3',
        pause: true,
        reason: 'Agent test jump',
      },
    });
    expect(accepted).toBe(true);
    expect(masterClock.getCurrentTime()).toBeCloseTo(7.25, 2);
    expect(masterClock.getHighlight().jointName).toBe('panda_joint3');
  });

  it('evaluates Foxglove-style Plot math expressions safely without eval()', () => {
    const b = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-expr',
        episodeCode: 'EP-E',
        taskName: 'expr',
        durationSec: 6,
        fps: 30,
        seed: 9,
        injectAnomalies: false,
      }),
    );

    const diff = evaluatePlotExpression('act[2] - obs[2]', b);
    const absErr = evaluatePlotExpression('abs(err[2])', b);
    const vel = evaluatePlotExpression('vel(obs[0])', b);

    expect(diff.length).toBe(b.numFrames);
    expect(absErr[10]).toBeCloseTo(Math.abs(diff[10]), 5);
    expect(vel.length).toBe(b.numFrames);
    expect(() => evaluatePlotExpression('obs[99]', b)).toThrow();
    expect(() => evaluatePlotExpression('window.alert(1)', b)).toThrow();
  });

  it('parses a genuine binary MCAP recording via @mcap/core and aligns PointCloud2 Z-up -> Y-up', async () => {
    const pc = new PointCloudLayer();
    expect(pc.root.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    pc.loadWorkspaceSampleCloud();
    expect(pc.getPointCount()).toBeGreaterThan(10000);
    pc.dispose();

    const chunks: Uint8Array[] = [];
    let pos = 0;
    const writer = new McapWriter({
      writable: {
        position: () => BigInt(pos),
        write: async (slice: Uint8Array) => {
          const c = new Uint8Array(slice.byteLength);
          c.set(slice);
          chunks.push(c);
          pos += c.byteLength;
        },
      },
    });
    await writer.start({ profile: 'ros2', library: 'vitest' });
    const enc = new TextEncoder();
    const sId = await writer.registerSchema({
      name: 'sensor_msgs/msg/JointState',
      encoding: 'jsonschema',
      data: enc.encode('{}'),
    });
    const chId = await writer.registerChannel({
      schemaId: sId,
      topic: '/observation/state',
      messageEncoding: 'json',
      metadata: new Map(),
    });
    for (let i = 0; i < 10; i++) {
      const ns = BigInt(1000 + i * 33_333_333);
      await writer.addMessage({
        channelId: chId,
        sequence: i,
        logTime: ns,
        publishTime: ns,
        data: enc.encode(JSON.stringify({ name: ['panda_joint1'], position: [i * 0.1] })),
      });
    }
    await writer.end();

    const full = new Uint8Array(pos);
    let off = 0;
    for (const c of chunks) {
      full.set(c, off);
      off += c.byteLength;
    }

    const parsed = parseMcapBytes('unit_test.mcap', full.buffer);
    expect(parsed.topics.some((t) => t.name === '/observation/state')).toBe(true);
    expect(parsed.payload.numFrames).toBe(10);
    expect(parsed.payload.obsState[5]).toBeCloseTo(0.5, 4);
  });
});
