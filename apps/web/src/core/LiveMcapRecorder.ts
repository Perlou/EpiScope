import { McapWriter } from '@mcap/core';

export interface LiveRawMessage {
  topic: string;
  schemaName: string;
  encoding: string;
  logTimeNs: bigint;
  data: Uint8Array;
}

export interface LiveRecordingStats {
  active: boolean;
  elapsedSec: number;
  msgCount: number;
  jointFrameCount: number;
  bytesRecorded: number;
}

export interface RecordedMcapArtifact {
  filename: string;
  bytes: Uint8Array;
  msgCount: number;
  jointFrameCount: number;
  durationSec: number;
  topics: string[];
}

/**
 * Lossless in-memory ROS 2 / Foxglove `.mcap` live stream recorder using `@mcap/core`.
 * Buffers raw CDR / JSON frames during 30Hz capture (zero WebSocket backpressure)
 * and finalizes a genuine MCAP v0 binary archive on `stop()`.
 */
export class LiveMcapRecorder {
  private active = false;
  private startPerfMs = 0;
  private messages: LiveRawMessage[] = [];
  private jointFrameCount = 0;
  private bytesRecorded = 0;

  public isRecording(): boolean {
    return this.active;
  }

  public start(): void {
    this.active = true;
    this.startPerfMs = performance.now();
    this.messages = [];
    this.jointFrameCount = 0;
    this.bytesRecorded = 0;
  }

  public capture(msg: LiveRawMessage): void {
    if (!this.active) return;
    // Copy payload bytes to detach from shared WebSocket ArrayBuffer
    const copy = new Uint8Array(msg.data.byteLength);
    copy.set(msg.data);
    this.messages.push({
      topic: msg.topic,
      schemaName: msg.schemaName,
      encoding: msg.encoding,
      logTimeNs: msg.logTimeNs,
      data: copy,
    });
    this.bytesRecorded += copy.byteLength;
    const lower = `${msg.topic} ${msg.schemaName}`.toLowerCase();
    if (lower.includes('jointstate') || lower.includes('joint_state')) {
      this.jointFrameCount += 1;
    }
  }

  public getStats(): LiveRecordingStats {
    return {
      active: this.active,
      elapsedSec: this.active ? (performance.now() - this.startPerfMs) / 1000 : 0,
      msgCount: this.messages.length,
      jointFrameCount: this.jointFrameCount,
      bytesRecorded: this.bytesRecorded,
    };
  }

  public async stop(): Promise<RecordedMcapArtifact | null> {
    if (!this.active) return null;
    this.active = false;
    const durationSec = Math.max((performance.now() - this.startPerfMs) / 1000, 0.01);
    const captured = this.messages;
    const jointCount = this.jointFrameCount;
    this.messages = [];

    if (captured.length === 0) {
      return null;
    }

    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    const writer = new McapWriter({
      writable: {
        position: () => BigInt(totalLen),
        write: async (slice: Uint8Array) => {
          const cp = new Uint8Array(slice.byteLength);
          cp.set(slice);
          chunks.push(cp);
          totalLen += cp.byteLength;
        },
      },
      useStatistics: true,
    });

    await writer.start({ profile: 'ros2', library: 'EpiScope-LiveMcapRecorder/2.1' });

    const textEnc = new TextEncoder();
    const schemaIds = new Map<string, number>();
    const channelIds = new Map<string, number>();
    const seqByCh = new Map<number, number>();
    const topicsSet = new Set<string>();

    for (const msg of captured) {
      topicsSet.add(msg.topic);
      const schemaKey = `${msg.schemaName}::${msg.encoding}`;
      let schemaId = schemaIds.get(schemaKey);
      if (schemaId === undefined) {
        schemaId = await writer.registerSchema({
          name: msg.schemaName || 'unknown',
          encoding: msg.encoding === 'cdr' ? 'ros2msg' : 'jsonschema',
          data: textEnc.encode(''),
        });
        schemaIds.set(schemaKey, schemaId);
      }

      const chKey = `${msg.topic}::${msg.encoding}::${schemaId}`;
      let chId = channelIds.get(chKey);
      if (chId === undefined) {
        chId = await writer.registerChannel({
          schemaId,
          topic: msg.topic,
          messageEncoding: msg.encoding,
          metadata: new Map(),
        });
        channelIds.set(chKey, chId);
        seqByCh.set(chId, 0);
      }

      const seq = seqByCh.get(chId) ?? 0;
      seqByCh.set(chId, seq + 1);
      await writer.addMessage({
        channelId: chId,
        sequence: seq,
        logTime: msg.logTimeNs,
        publishTime: msg.logTimeNs,
        data: msg.data,
      });
    }

    await writer.end();

    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return {
      filename: `episcope_live_${stamp}.mcap`,
      bytes: merged,
      msgCount: captured.length,
      jointFrameCount: jointCount,
      durationSec: Number(durationSec.toFixed(2)),
      topics: Array.from(topicsSet).sort(),
    };
  }
}
