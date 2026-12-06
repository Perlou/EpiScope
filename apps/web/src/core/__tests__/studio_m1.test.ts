import { McapWriter } from '@mcap/core';
import { describe, expect, it } from 'vitest';
import { evaluatePlotExpression } from '@/core/ExpressionEngine';
import { parseMcapBytes } from '@/core/McapParser';
import { PointCloudLayer } from '@/core/PointCloudLayer';
import { TimelineBuffer } from '@/core/TimelineBuffer';
import { buildSyntheticSoA } from '@/workers/parquet.worker';

describe('EpiScope 2.0 M1 Studio Engines', () => {
  it('evaluates Foxglove-style math expressions safely without eval', () => {
    const b = new TimelineBuffer(
      buildSyntheticSoA({
        episodeId: 'ep-expr',
        episodeCode: 'EP-EXPR',
        taskName: 'expr',
        durationSec: 5,
        fps: 30,
        seed: 12,
        injectAnomalies: false,
      }),
    );

    const diff = evaluatePlotExpression('act[0] - obs[0]', b);
    expect(diff.length).toBe(b.numFrames);
    const obs0 = b.getObsChannel(0);
    const act0 = b.getActionChannel(0);
    expect(diff[10]).toBeCloseTo(act0[10] - obs0[10], 5);

    const absDiff = evaluatePlotExpression('abs(act[0] - obs[0])', b);
    expect(absDiff[10]).toBeCloseTo(Math.abs(act0[10] - obs0[10]), 5);

    const vel = evaluatePlotExpression('vel(obs[1])', b);
    expect(vel.length).toBe(b.numFrames);
    expect(vel[0]).toBe(0);

    expect(() => evaluatePlotExpression('obs[99]', b)).toThrow();
    expect(() => evaluatePlotExpression('eval(1)', b)).toThrow();
  });

  it('decodes genuine binary .mcap files via @mcap/core into SoA payload, topics, and logs', async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const writer = new McapWriter({
      writable: {
        position: () => BigInt(total),
        write: async (slice: Uint8Array) => {
          const copy = new Uint8Array(slice.byteLength);
          copy.set(slice);
          chunks.push(copy);
          total += copy.byteLength;
        },
      },
    });

    await writer.start({ profile: 'ros2', library: 'vitest' });
    const enc = new TextEncoder();
    const sJoint = await writer.registerSchema({
      name: 'sensor_msgs/msg/JointState',
      encoding: 'jsonschema',
      data: enc.encode('{}'),
    });
    const sLog = await writer.registerSchema({
      name: 'rcl_interfaces/msg/Log',
      encoding: 'jsonschema',
      data: enc.encode('{}'),
    });
    const chObs = await writer.registerChannel({
      schemaId: sJoint,
      topic: '/observation/state',
      messageEncoding: 'json',
      metadata: new Map(),
    });
    const chLog = await writer.registerChannel({
      schemaId: sLog,
      topic: '/rosout',
      messageEncoding: 'json',
      metadata: new Map(),
    });

    const baseNs = BigInt(1700000000) * BigInt(1_000_000_000);
    for (let i = 0; i < 10; i++) {
      const ns = baseNs + BigInt(i * 33_333_333);
      await writer.addMessage({
        channelId: chObs,
        sequence: i,
        logTime: ns,
        publishTime: ns,
        data: enc.encode(
          JSON.stringify({
            name: ['panda_joint1', 'panda_joint2'],
            position: [0.1 * i, -0.2 * i],
          }),
        ),
      });
    }
    await writer.addMessage({
      channelId: chLog,
      sequence: 0,
      logTime: baseNs,
      publishTime: baseNs,
      data: enc.encode(JSON.stringify({ level: 'WARN', name: '/driver', msg: 'test warning' })),
    });
    await writer.end();

    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }

    const parsed = parseMcapBytes('unit_test.mcap', merged.buffer);
    expect(parsed.topics.length).toBe(2);
    expect(parsed.payload.numFrames).toBe(10);
    expect(parsed.payload.numJoints).toBe(2);
    expect(parsed.diagnostics.length).toBe(1);
    expect(parsed.diagnostics[0].level).toBe('WARN');
  });

  it('aligns PointCloud2 layer Z-up -> Y-up (-Math.PI / 2) and loads sample workspace cloud', () => {
    const pc = new PointCloudLayer();
    expect(pc.root.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    pc.setVisible(true);
    expect(pc.getPointCount()).toBe(16000);
    pc.dispose();
  });
});
