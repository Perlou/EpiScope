export type RobotModelId = 'panda' | 'aloha' | 'ur5e' | 'so100' | 'g1';

export interface RobotModelSpec {
  id: RobotModelId;
  label: string;
  shortLabel: string;
  urdfUrl: string;
  dof: number;
  /** Three.js Y-up OrbitControls look-at target */
  cameraTarget: [number, number, number];
  /** Scale multiplier for camera presets relative to standard 1m tabletop arm */
  cameraScale: number;
}

export const ROBOT_MODELS: readonly RobotModelSpec[] = [
  {
    id: 'panda',
    label: 'Franka Panda 7-DOF',
    shortLabel: 'Franka 7-DOF',
    urdfUrl: '/robots/panda/panda_primitive.urdf',
    dof: 8,
    cameraTarget: [0.15, 0.42, 0.0],
    cameraScale: 1.0,
  },
  {
    id: 'aloha',
    label: 'ALOHA 14-DoF 双臂',
    shortLabel: 'ALOHA 14-DoF',
    urdfUrl: '/robots/aloha/aloha_bimanual.urdf',
    dof: 14,
    cameraTarget: [0.12, 0.36, 0.0],
    cameraScale: 1.05,
  },
  {
    id: 'ur5e',
    label: 'UR5e 6-DOF 工业臂',
    shortLabel: 'UR5e 7-DoF',
    urdfUrl: '/robots/ur5e/ur5e_gripper.urdf',
    dof: 7,
    cameraTarget: [0.05, 0.56, 0.0],
    cameraScale: 1.22,
  },
  {
    id: 'so100',
    label: 'LeRobot SO-100 6-DOF',
    shortLabel: 'SO-100 6-DoF',
    urdfUrl: '/robots/so100/so100_arm.urdf',
    dof: 6,
    cameraTarget: [0.12, 0.2, 0.0],
    cameraScale: 0.55,
  },
  {
    id: 'g1',
    label: 'Unitree G1 17-DoF 人形',
    shortLabel: 'Unitree G1 17-DoF',
    urdfUrl: '/robots/g1/unitree_g1_upper.urdf',
    dof: 17,
    cameraTarget: [0.05, 0.92, 0.0],
    cameraScale: 1.45,
  },
] as const;

const BY_ID: Record<RobotModelId, RobotModelSpec> = Object.fromEntries(
  ROBOT_MODELS.map((m) => [m.id, m]),
) as Record<RobotModelId, RobotModelSpec>;

export function getRobotModelSpec(id: RobotModelId): RobotModelSpec {
  return BY_ID[id];
}

export function detectRobotModelId(
  urdfUrl?: string | null,
  robotType?: string | null,
  jointNames?: string[] | null,
): RobotModelId {
  const haystack = `${urdfUrl ?? ''} ${robotType ?? ''}`.toLowerCase();
  const names = (jointNames ?? []).map((n) => n.toLowerCase());

  if (
    haystack.includes('unitree') ||
    haystack.includes('g1') ||
    names.some((n) => n.includes('waist_yaw_joint') || n.includes('left_shoulder_pitch_joint'))
  ) {
    return 'g1';
  }
  if (
    haystack.includes('ur5') ||
    haystack.includes('ur10') ||
    names.some((n) => n === 'shoulder_pan_joint' || n === 'wrist_1_joint')
  ) {
    return 'ur5e';
  }
  if (
    haystack.includes('so100') ||
    haystack.includes('so-100') ||
    haystack.includes('so101') ||
    names.some((n) => n === 'elbow_flex' || n === 'wrist_flex')
  ) {
    return 'so100';
  }
  if (
    haystack.includes('aloha') ||
    names.some((n) => n === 'left_waist' || n === 'right_waist') ||
    names.length >= 12
  ) {
    return 'aloha';
  }
  return 'panda';
}
