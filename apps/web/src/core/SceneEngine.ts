import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PointCloudLayer } from './PointCloudLayer';
import {
  detectRobotModelId,
  getRobotModelSpec,
  type RobotModelId,
} from './RobotRegistry';
import { TfTreeLayer } from './TfTreeLayer';
import { UrdfRig } from './UrdfRig';
import type { TimelineBuffer } from './TimelineBuffer';

export type CameraPreset = 'isometric' | 'front' | 'side' | 'top';

export interface SceneMetrics {
  fps: number;
  drawCalls: number;
}

/**
 * Pure TS Three.js scene engine decoupled from React.
 * Manages WebGLRenderer, OrbitControls, studio lighting, ResizeObserver,
 * UrdfRig, and rolling FPS telemetry.
 */
export class SceneEngine {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  public readonly rig: UrdfRig;
  public readonly pointCloud: PointCloudLayer;
  public readonly tfTree: TfTreeLayer;

  private floorMat: THREE.MeshStandardMaterial | null = null;
  private pedestalMat: THREE.MeshStandardMaterial | null = null;
  private gridHelper: THREE.GridHelper | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private activeRobotModel: RobotModelId = 'panda';

  private readonly resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private disposed = false;

  // Rolling FPS tracker (1Hz callback so React never re-renders at 60Hz)
  private frameCounter = 0;
  private lastFpsSampleMs = performance.now();
  private onMetricsCb: ((metrics: SceneMetrics) => void) | null = null;

  constructor(container: HTMLElement, onMetrics?: (metrics: SceneMetrics) => void) {
    this.container = container;
    this.onMetricsCb = onMetrics ?? null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0d12);
    this.scene.fog = new THREE.Fog(0x0b0d12, 3.8, 9.5);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.02, 40);
    this.camera.position.set(1.25, 0.95, 1.35);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0.15, 0.42, 0.0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.35;
    this.controls.maxDistance = 5.5;
    this.controls.maxPolarAngle = Math.PI / 2 + 0.05;
    this.controls.update();

    this.setupEnvironment();

    this.rig = new UrdfRig();
    this.pointCloud = new PointCloudLayer();
    this.tfTree = new TfTreeLayer();
    this.scene.add(this.rig.robotRoot);
    this.scene.add(this.rig.trailGroup);
    this.scene.add(this.pointCloud.root);
    this.scene.add(this.tfTree.root);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);

    this.startRenderLoop();
  }

  private setupEnvironment(): void {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.hemiLight = hemi;
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
    keyLight.position.set(2.2, 3.6, 2.4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.2;
    keyLight.shadow.camera.far = 10;
    const d = 1.6;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x8b5cf6, 0.55);
    rimLight.position.set(-2.5, 1.8, -1.8);
    this.scene.add(rimLight);

    // Robotics lab floor + Rerun/Foxglove precision grid
    const floorGeo = new THREE.PlaneGeometry(10, 10);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0e1016,
      roughness: 0.92,
      metalness: 0.08,
    });
    this.floorMat = floorMat;
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.001;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(4, 24, 0x2a2f3e, 0x171a23);
    this.gridHelper = grid;
    this.scene.add(grid);

    // Subtle world origin triad
    const axes = new THREE.AxesHelper(0.22);
    axes.position.set(0, 0.002, 0);
    this.scene.add(axes);

    // Tabletop pick-and-place target pedestal visual cue
    const pedestalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
    this.pedestalMat = pedestalMat;
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.012, 0.18), pedestalMat);
    pedestal.position.set(0.45, 0.006, 0.0);
    pedestal.receiveShadow = true;
    this.scene.add(pedestal);
  }

  public setTheme(theme: 'dark' | 'light'): void {
    const isLight = theme === 'light';
    const bgHex = isLight ? 0xeef2f7 : 0x0b0d12;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.Fog(bgHex, 4.2, 10.5);
    if (this.floorMat) {
      this.floorMat.color.setHex(isLight ? 0xe4eaf3 : 0x0e1016);
    }
    if (this.pedestalMat) {
      this.pedestalMat.color.setHex(isLight ? 0xcbd5e1 : 0x1e293b);
    }
    if (this.hemiLight) {
      this.hemiLight.intensity = isLight ? 1.15 : 0.85;
    }
    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
    }
    this.gridHelper = new THREE.GridHelper(
      4,
      24,
      isLight ? 0xb6c2d4 : 0x32394b,
      isLight ? 0xd4dde9 : 0x1b202c,
    );
    this.scene.add(this.gridHelper);
  }

  public async loadEpisodeRobot(
    buffer: TimelineBuffer,
    localMeshUrls?: Record<string, string>,
    urdfOverrideUrl?: string,
  ): Promise<void> {
    const resolvedUrl = urdfOverrideUrl || buffer.payload.urdfUrl;
    const nextModel = detectRobotModelId(resolvedUrl, undefined, buffer.payload.jointNames);
    const modelChanged = nextModel !== this.activeRobotModel;
    this.activeRobotModel = nextModel;

    await this.rig.loadUrdf(resolvedUrl, localMeshUrls);
    this.rig.bindJointNames(buffer.payload.jointNames);
    this.rig.bakeEefTrajectory(buffer);
    this.tfTree.attachRobot(this.rig.getRobot());

    if (modelChanged) {
      this.setCameraPreset('isometric');
    }
  }

  public applyPoseAndSyncTf(angles: Float32Array): void {
    this.rig.applyJointAngles(angles);
    this.rig.robotRoot.updateMatrixWorld(true);
    this.tfTree.syncTransforms();
  }

  public setCameraPreset(preset: CameraPreset): void {
    const spec = getRobotModelSpec(this.activeRobotModel);
    const [tx, ty, tz] = spec.cameraTarget;
    const s = spec.cameraScale;
    this.controls.target.set(tx, ty, tz);
    switch (preset) {
      case 'front':
        this.camera.position.set(tx + 1.5 * s, ty + 0.14 * s, tz);
        break;
      case 'side':
        this.camera.position.set(tx + 0.05 * s, ty + 0.14 * s, tz + 1.65 * s);
        break;
      case 'top':
        this.camera.position.set(tx + 0.05 * s, ty + 1.65 * s, tz + 0.01);
        break;
      case 'isometric':
      default:
        this.camera.position.set(tx + 1.1 * s, ty + 0.55 * s, tz + 1.35 * s);
        break;
    }
    this.controls.update();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
  };

  private startRenderLoop(): void {
    const loop = (nowMs: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(loop);

      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      this.frameCounter++;
      const elapsed = nowMs - this.lastFpsSampleMs;
      if (elapsed >= 1000) {
        const fps = Math.round((this.frameCounter * 1000) / elapsed);
        this.frameCounter = 0;
        this.lastFpsSampleMs = nowMs;
        this.onMetricsCb?.({
          fps,
          drawCalls: this.renderer.info.render.calls,
        });
      }
    };
    this.rafId = requestAnimationFrame(loop);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.controls.dispose();
    this.tfTree.dispose();
    this.pointCloud.dispose();
    this.rig.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
