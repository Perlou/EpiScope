import * as THREE from 'three';
import type { URDFRobot } from 'urdf-loader';

/**
 * Renders live ROS TF coordinate axes (X-red, Y-green, Z-blue) and parent-child
 * kinematic link connectors along every link of the loaded URDF robot.
 */
export class TfTreeLayer {
  public readonly root = new THREE.Group();
  private readonly linkAxes: Array<{ link: THREE.Object3D; helper: THREE.AxesHelper }> = [];
  private boneLines: THREE.LineSegments | null = null;
  private bonePairs: Array<[THREE.Object3D, THREE.Object3D]> = [];
  private bonePosArr: Float32Array = new Float32Array(0);
  private visible = false;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpPosB = new THREE.Vector3();

  constructor() {
    this.root.name = 'TfCoordinateTreeLayer';
    this.root.visible = false;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.visible = visible;
    if (visible) {
      this.syncTransforms();
    }
  }

  public attachRobot(robot: URDFRobot | null): void {
    this.clear();
    if (!robot) return;

    const links = Object.values(robot.links);
    for (const link of links) {
      const helper = new THREE.AxesHelper(0.085);
      this.root.add(helper);
      this.linkAxes.push({ link, helper });
    }

    // Build parent-child link pairs via joints
    for (const joint of Object.values(robot.joints)) {
      const parentObj = joint.parent;
      const childLink = joint.children.find((c) => (c as { isURDFLink?: boolean }).isURDFLink);
      if (parentObj && childLink) {
        this.bonePairs.push([parentObj, childLink]);
      }
    }

    if (this.bonePairs.length > 0) {
      this.bonePosArr = new Float32Array(this.bonePairs.length * 6);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(this.bonePosArr, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xfacc15,
        transparent: true,
        opacity: 0.72,
      });
      this.boneLines = new THREE.LineSegments(geo, mat);
      this.root.add(this.boneLines);
    }

    this.syncTransforms();
  }

  /**
   * 60 FPS zero-allocation transform update when TF Tree is visible.
   */
  public syncTransforms(): void {
    if (!this.visible || this.linkAxes.length === 0) return;

    for (let i = 0; i < this.linkAxes.length; i++) {
      const { link, helper } = this.linkAxes[i];
      link.getWorldPosition(this.tmpPos);
      link.getWorldQuaternion(this.tmpQuat);
      helper.position.copy(this.tmpPos);
      helper.quaternion.copy(this.tmpQuat);
    }

    if (this.boneLines) {
      for (let i = 0; i < this.bonePairs.length; i++) {
        const [a, b] = this.bonePairs[i];
        a.getWorldPosition(this.tmpPos);
        b.getWorldPosition(this.tmpPosB);
        const base = i * 6;
        this.bonePosArr[base] = this.tmpPos.x;
        this.bonePosArr[base + 1] = this.tmpPos.y;
        this.bonePosArr[base + 2] = this.tmpPos.z;
        this.bonePosArr[base + 3] = this.tmpPosB.x;
        this.bonePosArr[base + 4] = this.tmpPosB.y;
        this.bonePosArr[base + 5] = this.tmpPosB.z;
      }
      const attr = this.boneLines.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.needsUpdate = true;
    }
  }

  public clear(): void {
    for (const { helper } of this.linkAxes) {
      this.root.remove(helper);
      helper.dispose();
    }
    this.linkAxes.length = 0;
    this.bonePairs.length = 0;

    if (this.boneLines) {
      this.root.remove(this.boneLines);
      this.boneLines.geometry.dispose();
      (this.boneLines.material as THREE.Material).dispose();
      this.boneLines = null;
    }
  }

  public dispose(): void {
    this.clear();
  }
}
