/**
 * Zero-dependency pure TypeScript OMG CDR (Common Data Representation) binary codec
 * for ROS 2 `.mcap` messages:
 * - `sensor_msgs/msg/JointState`
 * - `sensor_msgs/msg/PointCloud2`
 * - `sensor_msgs/msg/CompressedImage`
 *
 * Follows ROS 2 CDR_LE encapsulation (`0x00 0x01 0x00 0x00`) with 2/4/8-byte alignment
 * measured relative to payload start (byte offset 4).
 */

export interface DecodedRos2JointState {
  stampSec: number;
  frameId: string;
  names: string[];
  positions: number[];
  velocities: number[];
  efforts: number[];
}

export interface DecodedRos2PointCloud2 {
  stampSec: number;
  frameId: string;
  pointCount: number;
  xyz: Float32Array;
  rgb: Uint8Array | null;
}

export interface DecodedRos2CompressedImage {
  stampSec: number;
  frameId: string;
  format: string;
  data: Uint8Array;
}

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

export class CdrReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private readonly payloadOrigin: number;
  private readonly littleEndian: boolean;
  private offset: number;

  constructor(data: Uint8Array) {
    this.bytes = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data.byteLength < 4) {
      throw new Error('CDR buffer too short (< 4 bytes encapsulation header)');
    }
    // ROS 2 CDR encapsulation: [0x00, 0x01] = CDR_LE, [0x00, 0x00] = CDR_BE
    const encKind = data[1];
    this.littleEndian = encKind === 0x01 || encKind === 0x03;
    this.payloadOrigin = 4;
    this.offset = 4;
  }

  private align(n: number): void {
    const rel = this.offset - this.payloadOrigin;
    const rem = rel % n;
    if (rem !== 0) {
      this.offset += n - rem;
    }
  }

  public readUint8(): number {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  public readInt32(): number {
    this.align(4);
    const v = this.view.getInt32(this.offset, this.littleEndian);
    this.offset += 4;
    return v;
  }

  public readUint32(): number {
    this.align(4);
    const v = this.view.getUint32(this.offset, this.littleEndian);
    this.offset += 4;
    return v;
  }

  public readFloat64(): number {
    this.align(8);
    const v = this.view.getFloat64(this.offset, this.littleEndian);
    this.offset += 8;
    return v;
  }

  public readString(): string {
    const len = this.readUint32(); // includes trailing NUL byte in ROS 2 CDR
    if (len === 0) return '';
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    const end = slice[slice.length - 1] === 0 ? slice.length - 1 : slice.length;
    return textDecoder.decode(slice.subarray(0, end));
  }

  public readStringArray(): string[] {
    const count = this.readUint32();
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      out.push(this.readString());
    }
    return out;
  }

  public readFloat64Array(): number[] {
    const count = this.readUint32();
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      out.push(this.readFloat64());
    }
    return out;
  }

  public readUint8Array(): Uint8Array {
    const count = this.readUint32();
    const slice = this.bytes.slice(this.offset, this.offset + count);
    this.offset += count;
    return slice;
  }

  public readHeader(): { stampSec: number; frameId: string } {
    const sec = this.readInt32();
    const nanosec = this.readUint32();
    const frameId = this.readString();
    return { stampSec: sec + nanosec / 1e9, frameId };
  }
}

export class CdrWriter {
  private buf: Uint8Array;
  private view: DataView;
  private offset = 4;

  constructor(initialCapacity = 1024) {
    this.buf = new Uint8Array(Math.max(initialCapacity, 64));
    this.view = new DataView(this.buf.buffer);
    // CDR_LE encapsulation header
    this.buf[0] = 0x00;
    this.buf[1] = 0x01;
    this.buf[2] = 0x00;
    this.buf[3] = 0x00;
  }

  private ensure(extra: number): void {
    if (this.offset + extra <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < this.offset + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.offset));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  private align(n: number): void {
    const rel = this.offset - 4;
    const rem = rel % n;
    if (rem !== 0) {
      const pad = n - rem;
      this.ensure(pad);
      this.offset += pad;
    }
  }

  public writeUint8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, v);
    this.offset += 1;
  }

  public writeInt32(v: number): void {
    this.align(4);
    this.ensure(4);
    this.view.setInt32(this.offset, v, true);
    this.offset += 4;
  }

  public writeUint32(v: number): void {
    this.align(4);
    this.ensure(4);
    this.view.setUint32(this.offset, v, true);
    this.offset += 4;
  }

  public writeFloat64(v: number): void {
    this.align(8);
    this.ensure(8);
    this.view.setFloat64(this.offset, v, true);
    this.offset += 8;
  }

  public writeString(str: string): void {
    const encoded = textEncoder.encode(str);
    this.writeUint32(encoded.byteLength + 1);
    this.ensure(encoded.byteLength + 1);
    this.buf.set(encoded, this.offset);
    this.buf[this.offset + encoded.byteLength] = 0;
    this.offset += encoded.byteLength + 1;
  }

  public writeStringArray(arr: string[]): void {
    this.writeUint32(arr.length);
    for (const s of arr) this.writeString(s);
  }

  public writeFloat64Array(arr: number[]): void {
    this.writeUint32(arr.length);
    for (const v of arr) this.writeFloat64(v);
  }

  public writeUint8Array(data: Uint8Array): void {
    this.writeUint32(data.byteLength);
    this.ensure(data.byteLength);
    this.buf.set(data, this.offset);
    this.offset += data.byteLength;
  }

  public writeHeader(stampSec: number, frameId: string): void {
    const sec = Math.floor(stampSec);
    const nanosec = Math.round((stampSec - sec) * 1e9);
    this.writeInt32(sec);
    this.writeUint32(nanosec);
    this.writeString(frameId);
  }

  public toBytes(): Uint8Array {
    return this.buf.slice(0, this.offset);
  }
}

export function decodeRos2JointState(data: Uint8Array): DecodedRos2JointState {
  const r = new CdrReader(data);
  const { stampSec, frameId } = r.readHeader();
  const names = r.readStringArray();
  const positions = r.readFloat64Array();
  const velocities = r.readFloat64Array();
  const efforts = r.readFloat64Array();
  return { stampSec, frameId, names, positions, velocities, efforts };
}

export function encodeRos2JointState(msg: {
  stampSec: number;
  frameId?: string;
  names: string[];
  positions: number[];
  velocities?: number[];
  efforts?: number[];
}): Uint8Array {
  const w = new CdrWriter(512);
  w.writeHeader(msg.stampSec, msg.frameId ?? 'panda_link0');
  w.writeStringArray(msg.names);
  w.writeFloat64Array(msg.positions);
  w.writeFloat64Array(msg.velocities ?? []);
  w.writeFloat64Array(msg.efforts ?? []);
  return w.toBytes();
}

export function decodeRos2PointCloud2(data: Uint8Array): DecodedRos2PointCloud2 {
  const r = new CdrReader(data);
  const { stampSec, frameId } = r.readHeader();
  const height = r.readUint32();
  const width = r.readUint32();

  const fieldCount = r.readUint32();
  const fields: Array<{ name: string; offset: number; datatype: number; count: number }> = [];
  for (let i = 0; i < fieldCount; i++) {
    const name = r.readString();
    const offset = r.readUint32();
    const datatype = r.readUint8();
    const count = r.readUint32();
    fields.push({ name, offset, datatype, count });
  }

  const isBigEndian = r.readUint8() !== 0;
  const pointStep = r.readUint32();
  const _rowStep = r.readUint32();
  void _rowStep;
  const rawPoints = r.readUint8Array();

  const xField = fields.find((f) => f.name === 'x');
  const yField = fields.find((f) => f.name === 'y');
  const zField = fields.find((f) => f.name === 'z');
  const rgbField = fields.find((f) => f.name === 'rgb' || f.name === 'rgba');

  if (!xField || !yField || !zField || pointStep === 0) {
    return { stampSec, frameId, pointCount: 0, xyz: new Float32Array(0), rgb: null };
  }

  const maxPts = Math.min(height * width, Math.floor(rawPoints.byteLength / pointStep), 120000);
  const xyz = new Float32Array(maxPts * 3);
  const rgb = rgbField ? new Uint8Array(maxPts * 3) : null;
  const pv = new DataView(rawPoints.buffer, rawPoints.byteOffset, rawPoints.byteLength);
  const le = !isBigEndian;

  let valid = 0;
  for (let i = 0; i < maxPts; i++) {
    const base = i * pointStep;
    const x = pv.getFloat32(base + xField.offset, le);
    const y = pv.getFloat32(base + yField.offset, le);
    const z = pv.getFloat32(base + zField.offset, le);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    xyz[valid * 3] = x;
    xyz[valid * 3 + 1] = y;
    xyz[valid * 3 + 2] = z;
    if (rgb && rgbField) {
      const packed = pv.getUint32(base + rgbField.offset, le);
      rgb[valid * 3] = (packed >> 16) & 0xff;
      rgb[valid * 3 + 1] = (packed >> 8) & 0xff;
      rgb[valid * 3 + 2] = packed & 0xff;
    }
    valid++;
  }

  return {
    stampSec,
    frameId,
    pointCount: valid,
    xyz: xyz.slice(0, valid * 3),
    rgb: rgb ? rgb.slice(0, valid * 3) : null,
  };
}

export function encodeRos2PointCloud2(msg: {
  stampSec: number;
  frameId?: string;
  xyz: Float32Array;
  rgb?: Uint8Array | null;
}): Uint8Array {
  const n = Math.floor(msg.xyz.length / 3);
  const hasRgb = Boolean(msg.rgb && msg.rgb.length >= n * 3);
  const pointStep = hasRgb ? 16 : 12;
  const rawPoints = new Uint8Array(n * pointStep);
  const pv = new DataView(rawPoints.buffer);

  for (let i = 0; i < n; i++) {
    const base = i * pointStep;
    pv.setFloat32(base + 0, msg.xyz[i * 3], true);
    pv.setFloat32(base + 4, msg.xyz[i * 3 + 1], true);
    pv.setFloat32(base + 8, msg.xyz[i * 3 + 2], true);
    if (hasRgb && msg.rgb) {
      const packed =
        ((msg.rgb[i * 3] & 0xff) << 16) |
        ((msg.rgb[i * 3 + 1] & 0xff) << 8) |
        (msg.rgb[i * 3 + 2] & 0xff);
      pv.setUint32(base + 12, packed >>> 0, true);
    }
  }

  const w = new CdrWriter(256 + rawPoints.byteLength);
  w.writeHeader(msg.stampSec, msg.frameId ?? 'camera_depth_optical_frame');
  w.writeUint32(1); // height
  w.writeUint32(n); // width

  const fields = hasRgb
    ? [
        { name: 'x', offset: 0, datatype: 7, count: 1 },
        { name: 'y', offset: 4, datatype: 7, count: 1 },
        { name: 'z', offset: 8, datatype: 7, count: 1 },
        { name: 'rgb', offset: 12, datatype: 6, count: 1 },
      ]
    : [
        { name: 'x', offset: 0, datatype: 7, count: 1 },
        { name: 'y', offset: 4, datatype: 7, count: 1 },
        { name: 'z', offset: 8, datatype: 7, count: 1 },
      ];
  w.writeUint32(fields.length);
  for (const f of fields) {
    w.writeString(f.name);
    w.writeUint32(f.offset);
    w.writeUint8(f.datatype);
    w.writeUint32(f.count);
  }
  w.writeUint8(0); // is_bigendian = false
  w.writeUint32(pointStep);
  w.writeUint32(n * pointStep); // row_step
  w.writeUint8Array(rawPoints);
  w.writeUint8(1); // is_dense = true
  return w.toBytes();
}

export function decodeRos2CompressedImage(data: Uint8Array): DecodedRos2CompressedImage {
  const r = new CdrReader(data);
  const { stampSec, frameId } = r.readHeader();
  const format = r.readString();
  const imgBytes = r.readUint8Array();
  return { stampSec, frameId, format, data: imgBytes };
}

export function encodeRos2CompressedImage(msg: {
  stampSec: number;
  frameId?: string;
  format: string;
  data: Uint8Array;
}): Uint8Array {
  const w = new CdrWriter(128 + msg.data.byteLength);
  w.writeHeader(msg.stampSec, msg.frameId ?? 'camera_top');
  w.writeString(msg.format);
  w.writeUint8Array(msg.data);
  return w.toBytes();
}
