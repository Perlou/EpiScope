import { McapWriter } from '@mcap/core';
import { describe, expect, it } from 'vitest';
import { FoxgloveLiveClient } from '@/core/FoxgloveLiveClient';
import { LiveMcapRecorder } from '@/core/LiveMcapRecorder';
import { parseMcapBytes } from '@/core/McapParser';
import { detectRobotModelId, ROBOT_MODELS } from '@/core/RobotRegistry';
import { resolveJointBindingNames } from '@/core/UrdfRig';
import { formatCompactJointLabel } from '@/components/panels/JointCurvePanel';
import {
  decodeRos2CompressedImage,
  decodeRos2JointState,
  decodeRos2PointCloud2,
  encodeRos2CompressedImage,
  encodeRos2JointState,
  encodeRos2PointCloud2,
} from '@/core/Ros2CdrDecoder';

describe('Track A — ROS 2 CDR Binary Codec & MCAP PointCloud2', () => {
  it('round-trips ROS 2 CDR JointState, PointCloud2 (XYZ+RGB), and CompressedImage', () => {
    const jsBytes = encodeRos2JointState({
      stampSec: 12.345,
      frameId: 'panda_link0',
      names: ['panda_joint1', 'panda_joint2', 'panda_joint3'],
      positions: [0.15, -0.42, 1.25],
      velocities: [0.01, -0.02, 0.03],
    });
    const js = decodeRos2JointState(jsBytes);
    expect(js.frameId).toBe('panda_link0');
    expect(js.names).toEqual(['panda_joint1', 'panda_joint2', 'panda_joint3']);
    expect(js.positions[0]).toBeCloseTo(0.15, 5);
    expect(js.positions[2]).toBeCloseTo(1.25, 5);

    const xyz = new Float32Array([0.45, 0.12, 0.08, 0.5, -0.1, 0.02]);
    const rgb = new Uint8Array([249, 115, 22, 56, 189, 248]);
    const pcBytes = encodeRos2PointCloud2({
      stampSec: 1.5,
      frameId: 'camera_depth_optical_frame',
      xyz,
      rgb,
    });
    const pc = decodeRos2PointCloud2(pcBytes);
    expect(pc.pointCount).toBe(2);
    expect(pc.xyz[0]).toBeCloseTo(0.45, 4);
    expect(pc.xyz[5]).toBeCloseTo(0.02, 4);
    expect(pc.rgb).not.toBeNull();
    expect(pc.rgb![0]).toBe(249);
    expect(pc.rgb![5]).toBe(248);

    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const imgBytes = encodeRos2CompressedImage({
      stampSec: 2.0,
      frameId: 'camera_top',
      format: 'jpeg',
      data: fakeJpeg,
    });
    const img = decodeRos2CompressedImage(imgBytes);
    expect(img.format).toBe('jpeg');
    expect(Array.from(img.data)).toEqual([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  });

  it('parses a genuine ROS 2 CDR binary .mcap containing JointState + PointCloud2', async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const writer = new McapWriter({
      writable: {
        position: () => BigInt(total),
        write: async (slice: Uint8Array) => {
          const cp = new Uint8Array(slice.byteLength);
          cp.set(slice);
          chunks.push(cp);
          total += cp.byteLength;
        },
      },
      useStatistics: true,
    });
    await writer.start({ profile: 'ros2', library: 'vitest' });
    const enc = new TextEncoder();

    const jsSchema = await writer.registerSchema({
      name: 'sensor_msgs/msg/JointState',
      encoding: 'ros2msg',
      data: enc.encode(''),
    });
    const pcSchema = await writer.registerSchema({
      name: 'sensor_msgs/msg/PointCloud2',
      encoding: 'ros2msg',
      data: enc.encode(''),
    });
    const jsCh = await writer.registerChannel({
      schemaId: jsSchema,
      topic: '/joint_states',
      messageEncoding: 'cdr',
      metadata: new Map(),
    });
    const pcCh = await writer.registerChannel({
      schemaId: pcSchema,
      topic: '/camera/depth/points',
      messageEncoding: 'cdr',
      metadata: new Map(),
    });

    const baseNs = BigInt(1700000000) * BigInt(1_000_000_000);
    for (let i = 0; i < 10; i++) {
      const ns = baseNs + BigInt(i * 33_333_333);
      await writer.addMessage({
        channelId: jsCh,
        sequence: i,
        logTime: ns,
        publishTime: ns,
        data: encodeRos2JointState({
          stampSec: i / 30,
          names: ['panda_joint1', 'panda_joint2'],
          positions: [0.1 * i, -0.2 * i],
        }),
      });
    }
    await writer.addMessage({
      channelId: pcCh,
      sequence: 0,
      logTime: baseNs,
      publishTime: baseNs,
      data: encodeRos2PointCloud2({
        stampSec: 0,
        frameId: 'panda_link0',
        xyz: new Float32Array([0.3, 0.1, 0.05, 0.4, -0.1, 0.09, 0.5, 0.0, 0.12]),
        rgb: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]),
      }),
    });
    await writer.end();

    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }

    const parsed = parseMcapBytes('ros2_cdr_robot.mcap', merged.buffer);
    expect(parsed.payload.numFrames).toBe(10);
    expect(parsed.payload.jointNames).toEqual(['panda_joint1', 'panda_joint2']);
    expect(parsed.pointCloud).not.toBeNull();
    expect(parsed.pointCloud!.pointCount).toBe(3);
    expect(parsed.pointCloud!.topic).toBe('/camera/depth/points');
    expect(parsed.topics.some((t) => t.encoding === 'cdr' && t.kind === 'pointcloud')).toBe(true);
  });

  it('decodes Foxglove WebSocket v1 binary opcode 0x01 carrying ROS 2 CDR & /rosout', () => {
    let jointsLen = 0;
    let pcCount = 0;
    let camBytes = 0;
    let logLevel = '';

    const client = new FoxgloveLiveClient({
      onStateChange: () => {},
      onTopics: () => {},
      onFrame: (f) => {
        jointsLen = f.joints.length;
      },
      onPointCloud: (pc) => {
        pcCount = pc.pointCount;
      },
      onCameraFrame: (cam) => {
        camBytes = cam.image.data.byteLength;
      },
      onDiagnostic: (entry) => {
        logLevel = entry.level;
      },
    });

    // Simulate server advertise control frame directly into private handler
    const internal = client as unknown as { handleJsonControlMessage: (s: string) => void };
    internal.handleJsonControlMessage(
      JSON.stringify({
        op: 'advertise',
        channels: [
          { id: 1, topic: '/joint_states', encoding: 'cdr', schemaName: 'sensor_msgs/msg/JointState' },
          { id: 2, topic: '/camera/depth/points', encoding: 'cdr', schemaName: 'sensor_msgs/msg/PointCloud2' },
          { id: 3, topic: '/camera/top/image_raw/compressed', encoding: 'cdr', schemaName: 'sensor_msgs/msg/CompressedImage' },
          { id: 4, topic: '/rosout', encoding: 'json', schemaName: 'rcl_interfaces/msg/Log' },
        ],
      }),
    );

    const wrap = (subId: number, payload: Uint8Array): ArrayBuffer => {
      const buf = new ArrayBuffer(13 + payload.byteLength);
      const dv = new DataView(buf);
      dv.setUint8(0, 0x01);
      dv.setUint32(1, subId, true);
      new Uint8Array(buf, 13).set(payload);
      return buf;
    };

    client.handleBinaryMessage(
      wrap(
        1,
        encodeRos2JointState({
          stampSec: 1.0,
          names: ['panda_joint1', 'panda_joint2'],
          positions: [0.25, -0.5],
        }),
      ),
    );
    client.handleBinaryMessage(
      wrap(
        2,
        encodeRos2PointCloud2({
          stampSec: 1.0,
          xyz: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
          rgb: new Uint8Array([255, 0, 0, 0, 255, 0]),
        }),
      ),
    );
    client.handleBinaryMessage(
      wrap(
        3,
        encodeRos2CompressedImage({
          stampSec: 1.0,
          format: 'png',
          data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        }),
      ),
    );
    client.handleBinaryMessage(
      wrap(
        4,
        new TextEncoder().encode(
          JSON.stringify({ level: 'ERROR', name: '/safety_monitor', msg: 'torque spike' }),
        ),
      ),
    );

    expect(jointsLen).toBe(2);
    expect(pcCount).toBe(2);
    expect(camBytes).toBe(4);
    expect(logLevel).toBe('ERROR');
  });

  it('records live ROS 2 CDR stream via LiveMcapRecorder and round-trips through parseMcapBytes', async () => {
    const recorder = new LiveMcapRecorder();
    recorder.start();
    const baseNs = BigInt(1700000000) * BigInt(1_000_000_000);

    for (let i = 0; i < 6; i++) {
      const tsNs = baseNs + BigInt(i * 33_333_333);
      recorder.capture({
        topic: '/joint_states',
        schemaName: 'sensor_msgs/msg/JointState',
        encoding: 'cdr',
        logTimeNs: tsNs,
        data: encodeRos2JointState({
          stampSec: i / 30,
          names: ['panda_joint1', 'panda_joint2', 'panda_joint3'],
          positions: [0.1 * i, -0.2 * i, 0.05 * i],
        }),
      });
    }
    recorder.capture({
      topic: '/camera/depth/points',
      schemaName: 'sensor_msgs/msg/PointCloud2',
      encoding: 'cdr',
      logTimeNs: baseNs,
      data: encodeRos2PointCloud2({
        stampSec: 0,
        xyz: new Float32Array([0.2, 0.1, 0.05, 0.3, -0.1, 0.08]),
        rgb: new Uint8Array([16, 185, 129, 139, 92, 246]),
      }),
    });

    const stats = recorder.getStats();
    expect(stats.active).toBe(true);
    expect(stats.jointFrameCount).toBe(6);
    expect(stats.msgCount).toBe(7);

    const artifact = await recorder.stop();
    expect(artifact).not.toBeNull();
    expect(artifact!.filename.endsWith('.mcap')).toBe(true);
    expect(artifact!.jointFrameCount).toBe(6);
    expect(artifact!.topics).toEqual(['/camera/depth/points', '/joint_states']);

    const copy = new Uint8Array(artifact!.bytes.byteLength);
    copy.set(artifact!.bytes);
    const parsed = parseMcapBytes(artifact!.filename, copy.buffer);
    expect(parsed.payload.numFrames).toBe(6);
    expect(parsed.payload.jointNames).toEqual(['panda_joint1', 'panda_joint2', 'panda_joint3']);
    expect(parsed.pointCloud).not.toBeNull();
    expect(parsed.pointCloud!.pointCount).toBe(2);
  });

  it('binds 14-DoF HuggingFace ALOHA, cross-robot Panda aliases, and generic joint_i fallback', () => {
    const aloha14 = [
      'left_waist',
      'left_shoulder',
      'left_elbow',
      'left_forearm_roll',
      'left_wrist_angle',
      'left_wrist_rotate',
      'left_gripper',
      'right_waist',
      'right_shoulder',
      'right_elbow',
      'right_forearm_roll',
      'right_wrist_angle',
      'right_wrist_rotate',
      'right_gripper',
    ];
    // Exact 14-DoF ALOHA -> 14/14 1-to-1 match
    expect(resolveJointBindingNames(aloha14, aloha14)).toEqual(aloha14);

    // Cross-robot preview: 8-DoF Panda data on ALOHA URDF
    const panda8 = [
      'panda_joint1',
      'panda_joint2',
      'panda_joint3',
      'panda_joint4',
      'panda_joint5',
      'panda_joint6',
      'panda_joint7',
      'panda_finger_joint1',
    ];
    const cross = resolveJointBindingNames(panda8, aloha14);
    expect(cross[0]).toBe('left_waist');
    expect(cross[3]).toBe('right_waist');
    expect(cross[7]).toBe('left_gripper');
    expect(cross.every((x) => x !== null)).toBe(true);

    // Generic dataset joint_0..3 positional fallback onto Panda URDF
    const generic = resolveJointBindingNames(['joint_0', 'joint_1', 'joint_2', 'joint_3'], panda8);
    expect(generic).toEqual(['panda_joint1', 'panda_joint2', 'panda_joint3', 'panda_joint4']);
  });

  it('formats compact joint labels cleanly for all 5 robot families', () => {
    expect(formatCompactJointLabel('left_waist', 0)).toBe('L腰');
    expect(formatCompactJointLabel('left_gripper', 6)).toBe('L爪');
    expect(formatCompactJointLabel('right_elbow', 9)).toBe('R肘');
    expect(formatCompactJointLabel('right_gripper', 13)).toBe('R爪');
    expect(formatCompactJointLabel('panda_joint3', 2)).toBe('J3');
    expect(formatCompactJointLabel('panda_finger_joint1', 7)).toBe('夹爪');
    expect(formatCompactJointLabel('shoulder_pan_joint', 0)).toBe('盘');
    expect(formatCompactJointLabel('wrist_3_joint', 5)).toBe('腕3');
    expect(formatCompactJointLabel('elbow_flex', 2)).toBe('肘');
    expect(formatCompactJointLabel('waist_yaw_joint', 0)).toBe('腰偏');
    expect(formatCompactJointLabel('left_shoulder_pitch_joint', 3)).toBe('L肩俯');
    expect(formatCompactJointLabel('right_elbow_joint', 13)).toBe('R肘');
    expect(formatCompactJointLabel('joint_0', 0)).toBe('J1');
  });

  it('detects all 5 built-in URDF robot families and resolves cross-robot bindings', () => {
    expect(ROBOT_MODELS.map((m) => m.id)).toEqual(['panda', 'aloha', 'ur5e', 'so100', 'g1']);
    expect(detectRobotModelId('/robots/ur5e/ur5e_gripper.urdf', 'ur5e')).toBe('ur5e');
    expect(detectRobotModelId('/robots/so100/so100_arm.urdf', 'so100')).toBe('so100');
    expect(detectRobotModelId('/robots/g1/unitree_g1_upper.urdf', 'unitree_g1')).toBe('g1');
    expect(detectRobotModelId('', '', ['waist_yaw_joint', 'left_shoulder_pitch_joint'])).toBe('g1');
    expect(detectRobotModelId('', '', ['shoulder_pan', 'elbow_flex', 'wrist_flex'])).toBe('so100');

    // Cross-robot preview: 6-DoF SO-100 data onto 7-DoF UR5e URDF
    const ur5eJoints = [
      'shoulder_pan_joint',
      'shoulder_lift_joint',
      'elbow_joint',
      'wrist_1_joint',
      'wrist_2_joint',
      'wrist_3_joint',
      'gripper_joint',
    ];
    const so100Joints = [
      'shoulder_pan',
      'shoulder_lift',
      'elbow_flex',
      'wrist_flex',
      'wrist_roll',
      'gripper',
    ];
    expect(resolveJointBindingNames(so100Joints, ur5eJoints)).toEqual([
      'shoulder_pan_joint',
      'shoulder_lift_joint',
      'elbow_joint',
      'wrist_1_joint',
      'wrist_3_joint',
      'gripper_joint',
    ]);
  });
});
