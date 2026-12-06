import * as THREE from 'three';

export type PointCloudColorMode = 'height' | 'distance' | 'rgb';

/**
 * High-performance ROS PointCloud2 renderer using THREE.Points + BufferGeometry.
 * Mounted inside a Z-up -> Y-up (-Math.PI / 2) root container so ROS XYZ coordinates
 * align 1:1 with the URDF robot workspace.
 */
export class PointCloudLayer {
  public readonly root = new THREE.Group();
  private pointsMesh: THREE.Points | null = null;
  private rawXyz: Float32Array | null = null;
  private rawRgb: Uint8Array | null = null;
  private colorMode: PointCloudColorMode = 'height';
  private visible = false;

  constructor() {
    this.root.name = 'PointCloud2Layer_ZupToYup';
    this.root.rotation.x = -Math.PI / 2;
    this.root.visible = false;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.visible = visible;
    if (visible && !this.pointsMesh) {
      this.loadWorkspaceSampleCloud();
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setColorMode(mode: PointCloudColorMode): void {
    this.colorMode = mode;
    if (this.rawXyz) {
      this.rebuildGeometry(this.rawXyz, this.rawRgb);
    }
  }

  public getPointCount(): number {
    return this.rawXyz ? Math.floor(this.rawXyz.length / 3) : 0;
  }

  /**
   * Accepts real PointCloud2 XYZ float32 buffer (ROS Z-up meters) and optional RGB uint8 buffer.
   */
  public setPointCloud(xyz: Float32Array, rgb?: Uint8Array | null): void {
    this.rawXyz = xyz;
    this.rawRgb = rgb ?? null;
    this.rebuildGeometry(xyz, this.rawRgb);
  }

  /**
   * Generates a realistic ~16,000-point RGB-D tabletop scene aligned with the Panda workspace
   * (table plane, pick cube, bin container, depth sensor scan noise) for immediate inspection.
   */
  public loadWorkspaceSampleCloud(): void {
    const count = 16000;
    const xyz = new Float32Array(count * 3);
    const rgb = new Uint8Array(count * 3);
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    let idx = 0;
    const pushPt = (x: number, y: number, z: number, r: number, g: number, b: number) => {
      if (idx >= count) return;
      xyz[idx * 3] = x;
      xyz[idx * 3 + 1] = y;
      xyz[idx * 3 + 2] = z;
      rgb[idx * 3] = r;
      rgb[idx * 3 + 1] = g;
      rgb[idx * 3 + 2] = b;
      idx++;
    };

    // 1. Tabletop depth plane (x: 0.15..0.85, y: -0.45..0.45, z ≈ 0.005)
    for (let i = 0; i < 9500; i++) {
      const x = 0.15 + rand() * 0.72;
      const y = -0.45 + rand() * 0.9;
      const z = 0.004 + (rand() - 0.5) * 0.006;
      pushPt(x, y, z, 55, 68, 92);
    }

    // 2. Target manipulation cube around (0.45, 0.0, 0.04)
    for (let i = 0; i < 2400; i++) {
      const face = Math.floor(rand() * 5);
      let x = 0.45 + (rand() - 0.5) * 0.07;
      let y = 0.0 + (rand() - 0.5) * 0.07;
      let z = 0.01 + rand() * 0.07;
      if (face === 0) z = 0.08;
      else if (face === 1) x = 0.415;
      else if (face === 2) x = 0.485;
      else if (face === 3) y = -0.035;
      else y = 0.035;
      pushPt(x, y, z, 249, 115, 22);
    }

    // 3. Placement bin walls around (0.46, 0.24, 0..0.11)
    for (let i = 0; i < 2800; i++) {
      const wall = Math.floor(rand() * 4);
      const u = (rand() - 0.5) * 0.18;
      const h = 0.01 + rand() * 0.1;
      const x = wall < 2 ? 0.46 + (wall === 0 ? -0.09 : 0.09) : 0.46 + u;
      const y = wall >= 2 ? 0.24 + (wall === 2 ? -0.09 : 0.09) : 0.24 + u;
      pushPt(x, y, h, 56, 189, 248);
    }

    // 4. Cylindrical obstacle / peg fixture around (0.38, -0.22, 0..0.18)
    for (let i = 0; i < 1300; i++) {
      const angle = rand() * Math.PI * 2;
      const radius = 0.045 + (rand() - 0.5) * 0.004;
      const h = 0.01 + rand() * 0.17;
      pushPt(0.38 + Math.cos(angle) * radius, -0.22 + Math.sin(angle) * radius, h, 167, 139, 250);
    }

    this.setPointCloud(xyz.subarray(0, idx * 3), rgb.subarray(0, idx * 3));
  }

  private rebuildGeometry(xyz: Float32Array, rgb: Uint8Array | null): void {
    this.disposeMesh();
    const n = Math.floor(xyz.length / 3);
    const colors = new Float32Array(n * 3);
    const tmpColor = new THREE.Color();

    for (let i = 0; i < n; i++) {
      const x = xyz[i * 3];
      const y = xyz[i * 3 + 1];
      const z = xyz[i * 3 + 2];

      if (this.colorMode === 'rgb' && rgb) {
        colors[i * 3] = rgb[i * 3] / 255;
        colors[i * 3 + 1] = rgb[i * 3 + 1] / 255;
        colors[i * 3 + 2] = rgb[i * 3 + 2] / 255;
      } else if (this.colorMode === 'distance') {
        const dist = Math.min(Math.sqrt(x * x + y * y + z * z) / 1.1, 1);
        tmpColor.setHSL(0.66 - dist * 0.58, 0.85, 0.58);
        colors[i * 3] = tmpColor.r;
        colors[i * 3 + 1] = tmpColor.g;
        colors[i * 3 + 2] = tmpColor.b;
      } else {
        // Height rainbow (Foxglove Turbo-like Z coloring)
        const hNorm = Math.min(Math.max(z / 0.2, 0), 1);
        tmpColor.setHSL(0.68 - hNorm * 0.62, 0.85, 0.56);
        colors[i * 3] = tmpColor.r;
        colors[i * 3 + 1] = tmpColor.g;
        colors[i * 3 + 2] = tmpColor.b;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
      size: 0.0085,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      sizeAttenuation: true,
    });

    this.pointsMesh = new THREE.Points(geometry, material);
    this.root.add(this.pointsMesh);
  }

  private disposeMesh(): void {
    if (!this.pointsMesh) return;
    this.root.remove(this.pointsMesh);
    this.pointsMesh.geometry.dispose();
    (this.pointsMesh.material as THREE.Material).dispose();
    this.pointsMesh = null;
  }

  public dispose(): void {
    this.disposeMesh();
    this.rawXyz = null;
    this.rawRgb = null;
  }
}
