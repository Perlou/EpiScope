import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import URDFLoader, { type URDFJoint, type URDFRobot } from 'urdf-loader';
import type { TimelineBuffer } from './TimelineBuffer';

const CROSS_ROBOT_ALIASES: Record<string, string[]> = {
  // Panda -> ALOHA / UR5e / SO-100 / Unitree G1
  panda_joint1: ['shoulder_pan_joint', 'shoulder_pan', 'left_waist', 'waist_yaw_joint'],
  panda_joint2: ['shoulder_lift_joint', 'shoulder_lift', 'left_shoulder', 'left_shoulder_pitch_joint'],
  panda_joint3: ['elbow_joint', 'elbow_flex', 'left_elbow', 'left_elbow_joint'],
  panda_joint4: ['wrist_1_joint', 'wrist_flex', 'right_waist', 'right_shoulder_pitch_joint'],
  panda_joint5: ['wrist_2_joint', 'wrist_roll', 'right_shoulder', 'right_elbow_joint'],
  panda_joint6: ['wrist_3_joint', 'right_elbow', 'left_wrist_pitch_joint'],
  panda_joint7: ['right_wrist_rotate', 'right_wrist_pitch_joint'],
  panda_finger_joint1: ['gripper_joint', 'gripper', 'left_gripper', 'right_gripper'],
  // ALOHA -> Panda / G1 / UR5e / SO-100
  left_waist: ['left_shoulder_yaw_joint', 'panda_joint1', 'shoulder_pan_joint', 'shoulder_pan'],
  left_shoulder: ['left_shoulder_pitch_joint', 'panda_joint2', 'shoulder_lift_joint', 'shoulder_lift'],
  left_elbow: ['left_elbow_joint', 'panda_joint3', 'elbow_joint', 'elbow_flex'],
  left_forearm_roll: ['left_wrist_roll_joint', 'panda_joint4', 'wrist_1_joint'],
  left_wrist_angle: ['left_wrist_pitch_joint', 'panda_joint5', 'wrist_2_joint', 'wrist_flex'],
  left_wrist_rotate: ['left_wrist_yaw_joint', 'panda_joint6', 'wrist_3_joint', 'wrist_roll'],
  left_gripper: ['panda_finger_joint1', 'gripper_joint', 'gripper'],
  right_waist: ['right_shoulder_yaw_joint', 'panda_joint1'],
  right_shoulder: ['right_shoulder_pitch_joint', 'panda_joint2'],
  right_elbow: ['right_elbow_joint', 'panda_joint3'],
  right_forearm_roll: ['right_wrist_roll_joint', 'panda_joint4'],
  right_wrist_angle: ['right_wrist_pitch_joint', 'panda_joint5'],
  right_wrist_rotate: ['right_wrist_yaw_joint', 'panda_joint7'],
  right_gripper: ['panda_finger_joint1', 'gripper_joint', 'gripper'],
  // UR5e -> Panda / SO-100 / ALOHA / G1
  shoulder_pan_joint: ['panda_joint1', 'shoulder_pan', 'left_waist', 'waist_yaw_joint'],
  shoulder_lift_joint: ['panda_joint2', 'shoulder_lift', 'left_shoulder', 'left_shoulder_pitch_joint'],
  elbow_joint: ['panda_joint3', 'elbow_flex', 'left_elbow', 'left_elbow_joint'],
  wrist_1_joint: ['panda_joint4', 'wrist_flex', 'left_wrist_angle', 'left_wrist_pitch_joint'],
  wrist_2_joint: ['panda_joint5', 'wrist_roll', 'left_wrist_rotate', 'left_wrist_yaw_joint'],
  wrist_3_joint: ['panda_joint6', 'left_forearm_roll', 'left_wrist_roll_joint'],
  gripper_joint: ['panda_finger_joint1', 'gripper', 'left_gripper'],
  // SO-100 -> Panda / UR5e / ALOHA
  shoulder_pan: ['shoulder_pan_joint', 'panda_joint1', 'left_waist'],
  shoulder_lift: ['shoulder_lift_joint', 'panda_joint2', 'left_shoulder'],
  elbow_flex: ['elbow_joint', 'panda_joint3', 'left_elbow'],
  wrist_flex: ['wrist_1_joint', 'panda_joint5', 'left_wrist_angle'],
  wrist_roll: ['wrist_3_joint', 'panda_joint6', 'left_wrist_rotate'],
  gripper: ['gripper_joint', 'panda_finger_joint1', 'left_gripper'],
  // Unitree G1 -> ALOHA / Panda / UR5e
  waist_yaw_joint: ['panda_joint1', 'shoulder_pan_joint'],
  left_shoulder_pitch_joint: ['left_shoulder', 'panda_joint2', 'shoulder_lift_joint'],
  left_elbow_joint: ['left_elbow', 'panda_joint3', 'elbow_joint'],
  right_shoulder_pitch_joint: ['right_shoulder', 'panda_joint4'],
  right_elbow_joint: ['right_elbow', 'panda_joint6'],
};

/**
 * Pure joint-binding resolver supporting:
 * 1. Exact URDF joint name match (e.g. HuggingFace ALOHA 14-DoF or Franka 8-DoF)
 * 2. Cross-robot semantic aliases (when user previews Franka data on ALOHA or vice versa)
 * 3. Positional fallback for generic `joint_0..N` datasets onto ordered movable URDF joints
 */
export function resolveJointBindingNames(
  dataJointNames: string[],
  movableUrdfJointNames: string[],
): Array<string | null> {
  const urdfSet = new Set(movableUrdfJointNames);
  const used = new Set<string>();
  const resolved: Array<string | null> = new Array(dataJointNames.length).fill(null);

  // Pass 1: exact matches
  for (let i = 0; i < dataJointNames.length; i++) {
    const name = dataJointNames[i];
    if (urdfSet.has(name) && !used.has(name)) {
      resolved[i] = name;
      used.add(name);
    }
  }

  // Pass 2: cross-robot semantic aliases
  for (let i = 0; i < dataJointNames.length; i++) {
    if (resolved[i]) continue;
    const aliases = CROSS_ROBOT_ALIASES[dataJointNames[i]] ?? [];
    for (const candidate of aliases) {
      if (urdfSet.has(candidate) && !used.has(candidate)) {
        resolved[i] = candidate;
        used.add(candidate);
        break;
      }
    }
  }

  // Pass 3: positional fallback onto remaining movable URDF joints
  const remainingUrdf = movableUrdfJointNames.filter((j) => !used.has(j));
  let cursor = 0;
  for (let i = 0; i < dataJointNames.length && cursor < remainingUrdf.length; i++) {
    if (!resolved[i]) {
      resolved[i] = remainingUrdf[cursor++];
    }
  }

  return resolved;
}

/**
 * Encapsulates a URDF robot inside Three.js with mandatory ROS Z-up -> Three.js Y-up
 * coordinate alignment (-Math.PI / 2 around X on robotRoot), joint highlighting,
 * and 3D End-Effector (EEF) trajectory ribbon pre-baking.
 */
export class UrdfRig {
  /** Root container enforcing Z-up -> Y-up transform */
  public readonly robotRoot = new THREE.Group();
  /** World-space (Y-up) EEF trajectory ribbon */
  public readonly trailGroup = new THREE.Group();

  private robot: URDFRobot | null = null;
  private boundJoints: Array<URDFJoint | null> = [];
  private fingerMirrorJoint: URDFJoint | null = null;
  private fingerMasterIndex = -1;
  private eefLink: THREE.Object3D | null = null;

  private eefMarker: THREE.Mesh;
  private trailLine: THREE.Line | null = null;
  private trailVisible = true;

  // Material restoration map for joint highlighting
  private highlightedJointName: string | null = null;
  private readonly savedMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private readonly highlightMaterial = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    emissive: 0xea580c,
    emissiveIntensity: 0.75,
    roughness: 0.3,
    metalness: 0.2,
  });

  private readonly tmpVec = new THREE.Vector3();

  constructor() {
    this.robotRoot.name = 'UrdfRobotRoot_ZupToYup';
    // ARCHITECTURAL RED LINE: ROS/URDF Z-up -> Three.js Y-up
    this.robotRoot.rotation.x = -Math.PI / 2;

    const markerGeo = new THREE.SphereGeometry(0.014, 16, 16);
    const markerMat = new THREE.MeshBasicMaterial({ color: 0xa78bfa });
    this.eefMarker = new THREE.Mesh(markerGeo, markerMat);
    this.eefMarker.visible = false;
    this.trailGroup.add(this.eefMarker);
  }

  public getRobot(): URDFRobot | null {
    return this.robot;
  }

  public async loadUrdf(
    urdfUrl: string,
    localMeshUrls?: Record<string, string>,
  ): Promise<void> {
    this.disposeRobot();

    const stlLoader = new STLLoader();
    const loader = new URDFLoader();
    loader.loadMeshCb = (path, _manager, done) => {
      const basename = path.split('/').pop() ?? path;
      const resolvedUrl = localMeshUrls?.[basename] ?? localMeshUrls?.[path] ?? path;
      if (resolvedUrl.toLowerCase().endsWith('.stl') || localMeshUrls?.[basename]) {
        stlLoader.load(
          resolvedUrl,
          (geometry) => {
            geometry.computeVertexNormals();
            const mesh = new THREE.Mesh(
              geometry,
              new THREE.MeshStandardMaterial({
                color: 0xdbe3ee,
                roughness: 0.45,
                metalness: 0.25,
              }),
            );
            done(mesh);
          },
          undefined,
          () => {
            const fallback = new THREE.Mesh(
              new THREE.BoxGeometry(0.04, 0.04, 0.04),
              new THREE.MeshStandardMaterial({ color: 0xf59e0b, wireframe: true }),
            );
            fallback.name = `fallback_mesh_${basename}`;
            done(fallback);
          },
        );
        return;
      }

      const fallback = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, 0.04, 0.04),
        new THREE.MeshStandardMaterial({ color: 0xf59e0b, wireframe: true }),
      );
      fallback.name = `fallback_mesh_${path}`;
      done(fallback);
    };

    const robot = await loader.loadAsync(urdfUrl);
    robot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    });

    this.robot = robot;
    this.robotRoot.add(robot);

    this.eefLink =
      robot.links['panda_eef'] ??
      robot.links['ur5e_eef'] ??
      robot.links['so100_eef'] ??
      robot.links['right_hand_eef'] ??
      robot.links['left_hand_eef'] ??
      robot.links['right_eef'] ??
      robot.links['left_eef'] ??
      robot.links['tool0'] ??
      robot.links['panda_hand'] ??
      robot.links['ee_link'] ??
      null;
    this.eefMarker.visible = this.eefLink !== null && this.trailVisible;
  }

  public bindJointNames(jointNames: string[]): void {
    this.boundJoints = [];
    this.fingerMirrorJoint = null;
    this.fingerMasterIndex = -1;
    if (!this.robot) return;

    const jointsMap = this.robot.joints;
    const movableNames = Object.entries(jointsMap)
      .filter(([, j]) => j.jointType !== 'fixed' && j.name !== 'panda_finger_joint2')
      .map(([k]) => k);
    const resolvedNames = resolveJointBindingNames(jointNames, movableNames);

    for (let i = 0; i < jointNames.length; i++) {
      const name = jointNames[i];
      const targetName = resolvedNames[i];
      const joint = targetName ? (jointsMap[targetName] ?? null) : null;
      this.boundJoints.push(joint);
      if (name === 'panda_finger_joint1' || name === 'gripper') {
        this.fingerMasterIndex = i;
        this.fingerMirrorJoint = jointsMap['panda_finger_joint2'] ?? null;
      }
    }
  }

  /**
   * High-frequency 60 FPS joint pose update (zero allocations).
   */
  public applyJointAngles(angles: Float32Array): void {
    if (!this.robot) return;
    const len = Math.min(this.boundJoints.length, angles.length);
    for (let i = 0; i < len; i++) {
      const joint = this.boundJoints[i];
      if (joint) {
        joint.setJointValue(angles[i]);
      }
    }
    if (this.fingerMirrorJoint && this.fingerMasterIndex >= 0 && this.fingerMasterIndex < angles.length) {
      this.fingerMirrorJoint.setJointValue(angles[this.fingerMasterIndex]);
    }
    if (this.eefLink && this.trailVisible) {
      this.robotRoot.updateMatrixWorld(true);
      this.eefLink.getWorldPosition(this.tmpVec);
      this.eefMarker.position.copy(this.tmpVec);
    }
  }

  /**
   * Pre-bake 3D End-Effector (EEF) world-space trajectory ribbon via FK sampling.
   */
  public bakeEefTrajectory(buffer: TimelineBuffer, maxSamples = 240): void {
    this.disposeTrailLine();
    if (!this.robot || !this.eefLink || buffer.numFrames === 0) return;

    const step = Math.max(1, Math.floor(buffer.numFrames / maxSamples));
    const sampleCount = Math.ceil(buffer.numFrames / step);
    const positions = new Float32Array(sampleCount * 3);
    const colors = new Float32Array(sampleCount * 3);
    const tmpJoints = new Float32Array(buffer.numJoints);
    const startColor = new THREE.Color(0x8b5cf6); // Foxglove violet
    const endColor = new THREE.Color(0x38bdf8);   // Rerun ice cyan
    const c = new THREE.Color();

    let writeIdx = 0;
    for (let i = 0; i < buffer.numFrames && writeIdx < sampleCount; i += step) {
      for (let j = 0; j < buffer.numJoints; j++) {
        tmpJoints[j] = buffer.payload.obsState[j * buffer.numFrames + i];
      }
      this.applyJointAngles(tmpJoints);
      this.robotRoot.updateMatrixWorld(true);
      this.eefLink.getWorldPosition(this.tmpVec);

      positions[writeIdx * 3] = this.tmpVec.x;
      positions[writeIdx * 3 + 1] = this.tmpVec.y;
      positions[writeIdx * 3 + 2] = this.tmpVec.z;

      const t = sampleCount > 1 ? writeIdx / (sampleCount - 1) : 0;
      c.lerpColors(startColor, endColor, t);
      colors[writeIdx * 3] = c.r;
      colors[writeIdx * 3 + 1] = c.g;
      colors[writeIdx * 3 + 2] = c.b;
      writeIdx++;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, writeIdx * 3), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors.subarray(0, writeIdx * 3), 3));

    const material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
    });

    this.trailLine = new THREE.Line(geometry, material);
    this.trailLine.visible = this.trailVisible;
    this.trailGroup.add(this.trailLine);
  }

  public setTrailVisible(visible: boolean): void {
    this.trailVisible = visible;
    if (this.trailLine) {
      this.trailLine.visible = visible;
    }
    this.eefMarker.visible = visible && this.eefLink !== null;
  }

  public highlightJoint(jointName: string | null): void {
    if (this.highlightedJointName === jointName) return;
    this.restoreMaterials();
    this.highlightedJointName = jointName;

    if (!jointName || !this.robot) return;
    const joint = this.robot.joints[jointName];
    if (!joint) return;

    // Highlight only direct child link meshes of this joint (do not descend past subsequent child joints)
    const visitLocalized = (node: THREE.Object3D, isRootChild: boolean) => {
      if (!isRootChild && (node as URDFJoint).isURDFJoint) return;
      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        if (!this.savedMaterials.has(mesh)) {
          this.savedMaterials.set(mesh, mesh.material);
        }
        mesh.material = this.highlightMaterial;
      }
      for (const grandChild of node.children) {
        visitLocalized(grandChild, false);
      }
    };

    for (const child of joint.children) {
      visitLocalized(child, true);
    }
  }

  private restoreMaterials(): void {
    for (const [mesh, mat] of this.savedMaterials.entries()) {
      mesh.material = mat;
    }
    this.savedMaterials.clear();
  }

  private disposeTrailLine(): void {
    if (!this.trailLine) return;
    this.trailGroup.remove(this.trailLine);
    this.trailLine.geometry.dispose();
    (this.trailLine.material as THREE.Material).dispose();
    this.trailLine = null;
  }

  private disposeRobot(): void {
    this.restoreMaterials();
    this.highlightedJointName = null;
    this.disposeTrailLine();
    if (!this.robot) return;
    this.robotRoot.remove(this.robot);
    this.robot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material?.dispose();
        }
      }
    });
    this.robot = null;
    this.boundJoints = [];
    this.eefLink = null;
  }

  public dispose(): void {
    this.disposeRobot();
    this.highlightMaterial.dispose();
    this.eefMarker.geometry.dispose();
    (this.eefMarker.material as THREE.Material).dispose();
  }
}
