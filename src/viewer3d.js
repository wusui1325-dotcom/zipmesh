import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { MMDLoader } from 'three/examples/jsm/loaders/MMDLoader.js';
import { MMDAnimationHelper } from 'three/examples/jsm/animation/MMDAnimationHelper.js';
import { MaterialBinder } from './materialBinder.js';

// Clean 1x1 white PNG for missing MMD default toon textures (toon01.bmp .. toon10.bmp)
const WHITE_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

export class Viewer3D {
  constructor(canvas, onStats) {
    this.canvas = canvas;
    this.onStats = onStats;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.02, 200);
    this.camera.position.set(0, 1.35, 3.6);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 1.1;
    this.controls.panSpeed = 0.85;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 30;
    this.controls.target.set(0, 1.05, 0);

    this.hemiLight = new THREE.HemisphereLight(0xf8faff, 0x2a2f45, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfffaf2, 1.65);
    this.keyLight.position.set(2.5, 4.5, 3.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xc7dcff, 0.65);
    this.fillLight.position.set(-3.2, 2.2, 1.8);
    this.scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight(0xd8b4fe, 0.85);
    this.rimLight.position.set(0.2, 3.0, -3.6);
    this.scene.add(this.rimLight);

    this.gridHelper = new THREE.GridHelper(6, 24, 0x3b4261, 0x1e2235);
    this.gridHelper.material.transparent = true;
    this.gridHelper.material.opacity = 0.55;
    this.scene.add(this.gridHelper);

    const shadowGeo = new THREE.CircleGeometry(2.6, 48);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.28 });
    this.shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.shadowPlane.position.y = 0.001;
    this.shadowPlane.receiveShadow = true;
    this.scene.add(this.shadowPlane);

    this.modelRoot = null;
    this.innerMesh = null;
    this.skeletonHelper = null;
    this.binder = null;
    this.bundle = null;
    this.isMMD = false;
    this.mixer = null;
    this.mmdHelper = null;
    this.animations = [];
    this.activeAction = null;
    this.isPlayingAnim = true;
    this.shadingMode = 'anime';
    this.autoRotate = false;
    this.showSkeleton = false;
    this.showGrid = true;
    this.modelMetrics = null;
    this.meshList = [];
    this.onMaterialsUpdated = null;

    this.clock = new THREE.Clock();
    this._frames = 0;
    this._fpsTime = performance.now();
    this._fps = 60;
    this._rafId = null;

    this._onResize = this.resize.bind(this);
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.canvas.parentElement);
    }
    this.resize();
    this._loop();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || window.innerWidth;
    const h = parent.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _loop() {
    this._rafId = requestAnimationFrame(() => this._loop());
    const dt = Math.min(this.clock.getDelta(), 0.1);

    if (this.isPlayingAnim) {
      if (this.mmdHelper) this.mmdHelper.update(dt);
      if (this.mixer) this.mixer.update(dt);
    }
    this.controls.autoRotate = this.autoRotate;
    this.controls.autoRotateSpeed = 1.6;
    this.controls.update();

    this.renderer.render(this.scene, this.camera);

    this._frames++;
    const now = performance.now();
    if (now - this._fpsTime >= 500) {
      this._fps = Math.round((this._frames * 1000) / (now - this._fpsTime));
      this._frames = 0;
      this._fpsTime = now;
      this.onStats?.({
        fps: this._fps,
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
      });
    }
  }

  clearModel() {
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose?.();
      this.skeletonHelper = null;
    }
    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      this.modelRoot.traverse((obj) => {
        if (obj.isMesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => m?.dispose?.());
        }
      });
      this.modelRoot = null;
    }
    if (this.binder) {
      this.binder.dispose();
      this.binder = null;
    }
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.mmdHelper = null;
    this.innerMesh = null;
    this.isMMD = false;
    this.animations = [];
    this.activeAction = null;
    this.meshList = [];
  }

  _createLoadingManager(bundle, baseDir = '') {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (url.startsWith('data:')) return url;
      if (url.startsWith('blob:') && !url.includes('__zip__/')) return url;
      let clean = url.replace(/^.*__zip__\//, '');
      try { clean = decodeURIComponent(clean); } catch {}
      const hit = bundle.findTexture(clean, baseDir);
      if (hit) return bundle.getBlobUrl(hit.path);
      return WHITE_1X1_PNG;
    });

    // Smart .tga handler: only invoke TGALoader if the resolved ZIP file is genuinely a .tga.
    // Otherwise (matched .png/.bmp or missing fallback WHITE_1X1_PNG), use TextureLoader so TGALoader never crashes to pitch-black.
    const tgaLoader = new TGALoader(manager);
    const texLoader = new THREE.TextureLoader(manager);
    texLoader.setCrossOrigin('anonymous');
    manager.addHandler(/\.tga$/i, {
      load(url, onLoad, onProgress, onError) {
        let clean = url.replace(/^.*__zip__\//, '');
        try { clean = decodeURIComponent(clean); } catch {}
        const hit = bundle.findTexture(clean, baseDir);
        if (hit && hit.ext === 'tga') {
          return tgaLoader.load(url, onLoad, onProgress, onError);
        }
        return texLoader.load(url, onLoad, onProgress, onError);
      },
    });

    return manager;
  }

  async loadModelFromBundle(bundle, modelEntry) {
    const t0 = performance.now();
    this.clearModel();
    this.bundle = bundle;

    const bytes = bundle.getBytes(modelEntry.path);
    if (!bytes) throw new Error(`Model file not found: ${modelEntry.path}`);

    const baseDir = modelEntry.dir || '';
    const manager = this._createLoadingManager(bundle, baseDir);
    const ext = modelEntry.ext;
    let root = null;
    let animations = [];
    this.isMMD = ext === 'pmx' || ext === 'pmd';

    if (this.isMMD) {
      const mmdLoader = new MMDLoader(manager);
      mmdLoader.setResourcePath('__zip__/');
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const parser = mmdLoader._getParser();
      const data = ext === 'pmd' ? parser.parsePmd(ab, true) : parser.parsePmx(ab, true);
      root = mmdLoader.meshBuilder.setCrossOrigin('anonymous').build(data, '__zip__/');
    } else if (ext === 'fbx') {
      const loader = new FBXLoader(manager);
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      root = loader.parse(ab, '');
      animations = root.animations || [];
    } else if (ext === 'dae') {
      const loader = new ColladaLoader(manager);
      const text = new TextDecoder('utf-8').decode(bytes);
      const parsed = loader.parse(text, '');
      root = parsed.scene;
      animations = parsed.scene.animations || [];
    } else if (ext === 'glb' || ext === 'gltf') {
      const loader = new GLTFLoader(manager);
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const parsed = await new Promise((resolve, reject) => {
        loader.parse(ab, '', resolve, reject);
      });
      root = parsed.scene;
      animations = parsed.animations || [];
    } else if (ext === 'obj') {
      const text = new TextDecoder('utf-8').decode(bytes);
      const objLoader = new OBJLoader(manager);
      const mtlMatch = text.match(/^mtllib\s+(.+)$/m);
      if (mtlMatch) {
        const mtlName = mtlMatch[1].trim().split(/[\\/]/).pop().toLowerCase();
        const mtlPath = bundle.mtlFiles.get(mtlName);
        if (mtlPath) {
          const mtlLoader = new MTLLoader(manager);
          const materials = mtlLoader.parse(bundle.getText(mtlPath), '');
          materials.preload();
          objLoader.setMaterials(materials);
        }
      }
      root = objLoader.parse(text);
    } else if (ext === 'stl') {
      const loader = new STLLoader(manager);
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const geo = loader.parse(ab);
      geo.computeVertexNormals();
      root = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.45, metalness: 0.2 }));
    } else {
      throw new Error(`Unsupported format: .${ext}`);
    }

    this.innerMesh = root;
    const wrapper = new THREE.Group();
    wrapper.name = modelEntry.name;
    wrapper.add(root);

    wrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const targetHeight = 2.2;
    const scale = targetHeight / maxDim;
    root.scale.multiplyScalar(scale);

    wrapper.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(root);
    const center = scaledBox.getCenter(new THREE.Vector3());
    root.position.x -= center.x;
    root.position.z -= center.z;
    root.position.y -= scaledBox.min.y;

    this.modelRoot = wrapper;
    this.scene.add(wrapper);

    this.applyToneAndLightForMode();
    this.binder = new MaterialBinder(this.renderer, bundle, baseDir, (recs) => {
      this.onMaterialsUpdated?.(recs);
    });
    const boundMaterials = this.binder.bindScene(wrapper, this.shadingMode, this.isMMD);

    let vertices = 0;
    let triangles = 0;
    let bones = 0;
    this.meshList = [];

    wrapper.traverse((obj) => {
      if (obj.isMesh && obj.geometry) {
        obj.frustumCulled = false;
        const pos = obj.geometry.attributes.position;
        if (pos) vertices += pos.count;
        if (obj.geometry.index) triangles += obj.geometry.index.count / 3;
        else if (pos) triangles += pos.count / 3;
        this.meshList.push({
          uuid: obj.uuid,
          name: obj.name || `Mesh_${this.meshList.length + 1}`,
          visible: obj.visible,
          mesh: obj,
          materialNames: (Array.isArray(obj.material) ? obj.material : [obj.material])
            .map((m) => m?.name || 'Material'),
        });
      }
      if (obj.isBone) bones++;
    });

    if (bones > 0) {
      this.skeletonHelper = new THREE.SkeletonHelper(root);
      this.skeletonHelper.visible = this.showSkeleton;
      this.scene.add(this.skeletonHelper);
    }

    this.animations = animations;
    if (animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(root);
      this.playAnimation(0);
    }

    this.frameCamera('front');

    const loadMs = Math.round(performance.now() - t0);
    this.modelMetrics = {
      vertices: Math.round(vertices),
      triangles: Math.round(triangles),
      meshes: this.meshList.length,
      materials: boundMaterials.length,
      bones,
      animations: animations.length + (this.isMMD ? bundle.motions.length : 0),
      loadMs,
    };

    return {
      metrics: this.modelMetrics,
      boundMaterials,
      meshes: this.meshList,
      isMMD: this.isMMD,
      animations: animations.map((a, i) => ({ index: i, type: 'clip', name: a.name || `Clip ${i + 1}`, duration: a.duration })),
      motions: this.isMMD ? bundle.motions : [],
    };
  }

  async playVmdMotion(motionEntry) {
    if (!this.isMMD || !this.innerMesh || !this.bundle) return;
    const manager = this._createLoadingManager(this.bundle);
    const mmdLoader = new MMDLoader(manager);
    const vmdUrl = this.bundle.getBlobUrl(motionEntry.path);
    const clip = await new Promise((resolve, reject) => {
      mmdLoader.loadAnimation(vmdUrl, this.innerMesh, resolve, undefined, reject);
    });
    this.mmdHelper = new MMDAnimationHelper({ afterglow: 2.0 });
    this.mmdHelper.add(this.innerMesh, { animation: clip, physics: false });
    this.isPlayingAnim = true;
  }

  setShadingMode(mode) {
    this.shadingMode = mode;
    this.applyToneAndLightForMode();
    if (this.modelRoot && this.binder) {
      return this.binder.bindScene(this.modelRoot, mode, this.isMMD);
    }
    return [];
  }

  applyToneAndLightForMode(preset = this._lightingPreset || 'anime') {
    this._lightingPreset = preset;
    const isMMDAnime = this.isMMD && this.shadingMode === 'anime';
    this.renderer.toneMapping = isMMDAnime ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
    this.setLightingPreset(preset);
  }

  setLightingPreset(preset) {
    this._lightingPreset = preset;
    const isMMDAnime = this.isMMD && this.shadingMode === 'anime';

    if (isMMDAnime) {
      if (preset === 'dramatic') {
        this.hemiLight.intensity = 0.42;
        this.keyLight.intensity = 0.95;
        this.keyLight.color.setHex(0xfff1e0);
        this.fillLight.intensity = 0.12;
        this.rimLight.intensity = 0.65;
        this.renderer.toneMappingExposure = 1.0;
      } else if (preset === 'studio') {
        this.hemiLight.intensity = 0.65;
        this.keyLight.intensity = 0.72;
        this.keyLight.color.setHex(0xfffaf2);
        this.fillLight.intensity = 0.18;
        this.rimLight.intensity = 0.22;
        this.renderer.toneMappingExposure = 1.0;
      } else {
        this.hemiLight.color.setHex(0xffffff);
        this.hemiLight.groundColor.setHex(0x9aa4b8);
        this.hemiLight.intensity = 0.65;
        this.keyLight.intensity = 0.90;
        this.keyLight.color.setHex(0xfffcf8);
        this.fillLight.intensity = 0.25;
        this.rimLight.intensity = 0.18;
        this.renderer.toneMappingExposure = 0.92;
      }
      return;
    }

    if (preset === 'anime') {
      this.hemiLight.intensity = 1.15;
      this.keyLight.intensity = 1.35;
      this.keyLight.color.setHex(0xffffff);
      this.fillLight.intensity = 0.7;
      this.rimLight.intensity = 0.75;
      this.renderer.toneMappingExposure = 1.06;
    } else if (preset === 'dramatic') {
      this.hemiLight.intensity = 0.45;
      this.keyLight.intensity = 2.4;
      this.keyLight.color.setHex(0xffe4c4);
      this.fillLight.intensity = 0.35;
      this.rimLight.intensity = 1.85;
      this.renderer.toneMappingExposure = 1.05;
    } else {
      this.hemiLight.intensity = 1.0;
      this.keyLight.intensity = 1.55;
      this.keyLight.color.setHex(0xfffaf2);
      this.fillLight.intensity = 0.6;
      this.rimLight.intensity = 0.8;
      this.renderer.toneMappingExposure = 1.05;
    }
  }

  setExposure(val) {
    this.renderer.toneMappingExposure = val;
  }

  setAutoRotate(enabled) {
    this.autoRotate = enabled;
  }

  setShowSkeleton(enabled) {
    this.showSkeleton = enabled;
    if (this.skeletonHelper) this.skeletonHelper.visible = enabled;
  }

  setShowGrid(enabled) {
    this.showGrid = enabled;
    this.gridHelper.visible = enabled;
    this.shadowPlane.visible = enabled;
  }

  setMeshVisibility(uuid, visible) {
    const item = this.meshList.find((m) => m.uuid === uuid);
    if (item) {
      item.visible = visible;
      item.mesh.visible = visible;
    }
  }

  playAnimation(index) {
    if (!this.mixer || !this.animations[index]) return;
    if (this.activeAction) this.activeAction.stop();
    this.activeAction = this.mixer.clipAction(this.animations[index]);
    this.activeAction.play();
    this.isPlayingAnim = true;
  }

  toggleAnimation() {
    this.isPlayingAnim = !this.isPlayingAnim;
    return this.isPlayingAnim;
  }

  frameCamera(view = 'front') {
    if (!this.modelRoot) return;
    const box = new THREE.Box3().setFromObject(this.modelRoot);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z) * 0.6;
    const dist = Math.max(radius / Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * 1.18, 1.5);

    this.controls.target.copy(center);

    switch (view) {
      case 'back':
        this.camera.position.set(center.x, center.y + size.y * 0.08, center.z - dist);
        break;
      case 'left':
        this.camera.position.set(center.x - dist, center.y + size.y * 0.08, center.z);
        break;
      case 'right':
        this.camera.position.set(center.x + dist, center.y + size.y * 0.08, center.z);
        break;
      case 'top':
        this.camera.position.set(center.x, center.y + dist * 1.15, center.z + 0.01);
        break;
      case 'face':
        this.controls.target.set(center.x, box.max.y - size.y * 0.14, center.z);
        this.camera.position.set(center.x, box.max.y - size.y * 0.12, center.z + size.y * 0.42);
        break;
      default:
        this.camera.position.set(center.x, center.y + size.y * 0.06, center.z + dist);
        break;
    }
    this.controls.update();
  }

  captureScreenshot(transparent = false) {
    const prevGrid = this.gridHelper.visible;
    const prevShadow = this.shadowPlane.visible;
    if (transparent) {
      this.gridHelper.visible = false;
      this.shadowPlane.visible = false;
    }
    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.canvas.toDataURL('image/png');
    this.gridHelper.visible = prevGrid;
    this.shadowPlane.visible = prevShadow;
    return dataUrl;
  }

  dispose() {
    cancelAnimationFrame(this._rafId);
    window.removeEventListener('resize', this._onResize);
    this._resizeObserver?.disconnect();
    this.clearModel();
    this.envRT?.dispose();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
