import * as THREE from 'three';

/**
 * Smart texture & material binder for Unity / HoYoverse / AssetStudio / MMD / general 3D ZIP packs.
 * Automatically resolves Diffuse, Normal, Alpha, MatCap, CullMode, and preserves native MMDToonMaterial.
 */
export class MaterialBinder {
  constructor(renderer, bundle) {
    this.renderer = renderer;
    this.bundle = bundle;
    this.textureLoader = new THREE.TextureLoader();
    this.textureCache = new Map();
    this.maxAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    this.boundRecords = [];
    this.nativeMaterials = new WeakMap(); // mesh -> original material(s) from loader
  }

  _loadTex(texEntry, isSRGB = false) {
    if (!texEntry) return null;
    const key = `${texEntry.path}|${isSRGB ? 'srgb' : 'lin'}`;
    if (this.textureCache.has(key)) return this.textureCache.get(key);

    const url = this.bundle.getBlobUrl(texEntry.path);
    if (!url) return null;

    const tex = this.textureLoader.load(url);
    tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = true;
    tex.needsUpdate = true;

    this.textureCache.set(key, tex);
    return tex;
  }

  _heuristicFindDiffuse(matName) {
    const clean = (matName || '').toLowerCase();
    const match = clean.match(/mat[_-]([a-z0-9]+)/i);
    const token = match ? match[1] : clean.replace(/[^a-z0-9]/g, '');

    if (!token) return null;

    const diffuses = this.bundle.textures.filter((t) => t.category === 'diffuse');
    for (const tex of diffuses) {
      const s = tex.stem.toLowerCase();
      if (s.includes(`_${token}_diffuse`) || s.includes(`_${token}01_diffuse`) || s.endsWith(`_${token}`)) {
        return tex;
      }
    }
    if (token.includes('brow') || token.includes('lash')) {
      return diffuses.find((t) => t.stem.toLowerCase().includes('face')) || null;
    }
    if (token.includes('pupil') || token.includes('eye')) {
      return diffuses.find((t) => t.stem.toLowerCase().includes('pupil') || t.stem.toLowerCase().includes('eye')) || null;
    }
    for (const tex of diffuses) {
      if (tex.stem.toLowerCase().includes(token)) return tex;
    }
    return null;
  }

  _heuristicFindNormal(diffuseEntry) {
    if (!diffuseEntry) return null;
    const base = diffuseEntry.stem.replace(/_diffuse$/i, '');
    return (
      this.bundle.findTexture(`${base}_Normalmap`) ||
      this.bundle.findTexture(`${base}_Normal`) ||
      this.bundle.findTexture(`${base}_Bump`) ||
      null
    );
  }

  bindScene(root, shadingMode = 'anime', isMMD = false) {
    this.boundRecords = [];
    const seenMat = new Map();

    root.traverse((obj) => {
      if (!obj.isMesh) return;

      // Preserve loader's original materials on first bind
      if (!this.nativeMaterials.has(obj)) {
        this.nativeMaterials.set(obj, obj.material);
      }
      const origRaw = this.nativeMaterials.get(obj);
      const origList = Array.isArray(origRaw) ? origRaw : [origRaw];

      // In anime mode for MMD, keep MMDLoader's native MMDToonMaterial (supports toon, sphere maps, outline, skinning)
      if (isMMD && shadingMode === 'anime') {
        obj.material = origRaw;
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        for (const m of origList) {
          if (m) {
            if (m.blending === THREE.CustomBlending) {
              m.blending = THREE.NormalBlending;
            }
            // Fix Three.js r170 MMDLoader ColorManagement bugs:
            // 1. gradientMap must be linear (NoColorSpace), not SRGB, or shadows crush dark.
            // Hook readyCallbacks so our colorSpace runs AFTER MMDLoader's async texture onLoad.
            if (m.gradientMap) {
              const fixGrad = (t) => { t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; };
              fixGrad(m.gradientMap);
              if (Array.isArray(m.gradientMap.readyCallbacks)) m.gradientMap.readyCallbacks.push(fixGrad);
            }
            // 2. Multiply matcaps (.sph) in Genshin/MME PMX packs are shader masks that turn hair/eyes black in WebGL.
            if (m.matcap && m.matcapCombine === THREE.MultiplyOperation) {
              m.matcap = null;
            } else if (m.matcap) {
              const fixMc = (t) => { t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; };
              fixMc(m.matcap);
              if (Array.isArray(m.matcap.readyCallbacks)) m.matcap.readyCallbacks.push(fixMc);
            }
            // 3. Ensure diffuse map updates after async flipY/colorSpace change (especially TGA).
            if (m.map) {
              const fixMap = (t) => { t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; };
              fixMap(m.map);
              if (Array.isArray(m.map.readyCallbacks)) m.map.readyCallbacks.push(fixMap);
            }
            // 4. Keep opaque MMD layers depth-sorted cleanly so eye/hair layers don't overlap incorrectly.
            if (m.opacity >= 0.99 && m.transparent) {
              m.alphaTest = Math.max(m.alphaTest || 0, 0.08);
              m.depthWrite = true;
            }
            // 5. Prevent MMD ambient/emissive from washing out light skin/dress textures.
            if (m.emissive && m.map) {
              m.emissiveIntensity = 0.25;
            }
            m.needsUpdate = true;
          }
          const matName = m?.name || obj.name || 'MMD Material';
          let rec = this.boundRecords.find((r) => r.material === m);
          if (!rec) {
            rec = {
              materialName: matName,
              material: m,
              param: null,
              diffuse: m?.map ? { name: 'Embedded/Bound' } : null,
              normal: m?.normalMap ? { name: 'Normal' } : null,
              alpha: m?.transparent ? { name: 'Alpha' } : null,
              transparent: Boolean(m?.transparent),
              doubleSide: m?.side === THREE.DoubleSide,
              meshCount: 0,
            };
            this.boundRecords.push(rec);
          }
          rec.meshCount++;
        }
        return;
      }

      const newMats = origList.map((origMat, idx) => {
        const matName = origMat?.name || `${obj.name || 'Material'}_${idx}`;
        const cacheKey = `${matName}|${shadingMode}|${origMat?.uuid || idx}`;
        if (seenMat.has(cacheKey)) {
          return seenMat.get(cacheKey);
        }

        const param = this.bundle.findMaterialParam(matName);
        let diffuseEntry = param?.mainTex ? this.bundle.findTexture(param.mainTex) : null;
        if (!diffuseEntry && !origMat?.map) diffuseEntry = this._heuristicFindDiffuse(matName);

        let normalEntry = param?.bumpMap ? this.bundle.findTexture(param.bumpMap) : null;
        if (!normalEntry && diffuseEntry) normalEntry = this._heuristicFindNormal(diffuseEntry);

        const lowerName = matName.toLowerCase();
        const isGauze = lowerName.includes('gauze') || lowerName.includes('veil') || lowerName.includes('glass');
        const isCrystal = lowerName.includes('crystal') || lowerName.includes('gem');
        const isShell = lowerName.includes('shell');
        const isBrow = lowerName.includes('brow') || lowerName.includes('lash');
        const isFace = lowerName.includes('face');
        const isHair = lowerName.includes('hair');

        const usesBlend = param ? (param.dstBlend === 10 || param.dstBlend === 1) : false;
        const usesAlpha = isGauze || (usesBlend && !isFace && !isHair);
        const alphaEntry = usesAlpha && diffuseEntry ? this.bundle.findAlphaTextureFor(diffuseEntry.stem) : null;

        const doubleSide =
          origMat?.side === THREE.DoubleSide ||
          param?.cullMode === 0 ||
          isHair ||
          isGauze ||
          isShell ||
          lowerName.includes('dress') ||
          lowerName.includes('cape') ||
          lowerName.includes('ribbon');

        const diffuseTex = origMat?.map || this._loadTex(diffuseEntry, true) || null;
        if (diffuseTex) {
          diffuseTex.colorSpace = THREE.SRGBColorSpace;
        }
        const normalTex = isFace || isBrow ? null : (origMat?.normalMap || this._loadTex(normalEntry, false));
        const alphaTex = this._loadTex(alphaEntry, false);

        const built = this._buildMaterial({
          matName,
          shadingMode,
          diffuseTex,
          normalTex,
          alphaTex,
          doubleSide,
          isGauze,
          isCrystal,
          isFace,
          isBrow,
          isShell,
          origMat,
        });

        seenMat.set(cacheKey, built);
        this.boundRecords.push({
          materialName: matName,
          material: built,
          param,
          diffuse: diffuseEntry || (diffuseTex ? { name: 'Bound' } : null),
          normal: normalEntry || (normalTex ? { name: 'Normal' } : null),
          alpha: alphaEntry,
          transparent: built.transparent,
          doubleSide,
          meshCount: 0,
        });
        return built;
      });

      obj.material = Array.isArray(origRaw) ? newMats : newMats[0];
      obj.castShadow = true;
      obj.receiveShadow = true;

      for (const m of newMats) {
        const rec = this.boundRecords.find((r) => r.material === m);
        if (rec) rec.meshCount++;
      }
    });

    return this.boundRecords;
  }

  _buildMaterial({
    matName,
    shadingMode,
    diffuseTex,
    normalTex,
    alphaTex,
    doubleSide,
    isGauze,
    isCrystal,
    isFace,
    isBrow,
    isShell,
    origMat,
  }) {
    const side = doubleSide ? THREE.DoubleSide : THREE.FrontSide;

    if (shadingMode === 'wireframe') {
      return new THREE.MeshBasicMaterial({
        name: matName,
        color: 0x7dd3fc,
        wireframe: true,
        transparent: true,
        opacity: 0.72,
      });
    }

    if (shadingMode === 'normal') {
      return new THREE.MeshNormalMaterial({
        name: matName,
        side,
        flatShading: false,
      });
    }

    if (shadingMode === 'clay') {
      return new THREE.MeshStandardMaterial({
        name: matName,
        color: 0xd8dce8,
        roughness: 0.62,
        metalness: 0.05,
        normalMap: normalTex,
        normalScale: new THREE.Vector2(0.45, 0.45),
        side,
      });
    }

    const baseColor = new THREE.Color(0xffffff);
    if (!diffuseTex && origMat?.color) {
      baseColor.copy(origMat.color);
    }

    const isTransparent = Boolean(alphaTex) || Boolean(origMat?.transparent) || isGauze || (isShell && !diffuseTex);

    if (shadingMode === 'anime') {
      const mat = new THREE.MeshStandardMaterial({
        name: matName,
        color: baseColor,
        map: diffuseTex,
        normalMap: normalTex,
        normalScale: new THREE.Vector2(0.45, 0.45),
        alphaMap: alphaTex,
        transparent: isTransparent,
        opacity: isGauze && !alphaTex ? 0.58 : (origMat?.opacity ?? 1.0),
        alphaTest: isBrow ? 0.35 : (isTransparent && !isGauze ? 0.1 : 0.0),
        depthWrite: !isGauze,
        side,
        roughness: isCrystal ? 0.18 : isFace ? 0.88 : 0.72,
        metalness: isCrystal ? 0.35 : 0.04,
        envMapIntensity: isCrystal ? 1.2 : 0.45,
      });

      if (diffuseTex && !isGauze) {
        mat.emissive = new THREE.Color(0xffffff);
        mat.emissiveMap = diffuseTex;
        mat.emissiveIntensity = isFace || isBrow ? 0.28 : 0.18;
      }
      return mat;
    }

    return new THREE.MeshStandardMaterial({
      name: matName,
      color: baseColor,
      map: diffuseTex,
      normalMap: normalTex,
      normalScale: new THREE.Vector2(0.65, 0.65),
      alphaMap: alphaTex,
      transparent: isTransparent,
      opacity: isGauze && !alphaTex ? 0.55 : (origMat?.opacity ?? 1.0),
      alphaTest: isBrow ? 0.35 : 0.0,
      depthWrite: !isGauze,
      side,
      roughness: isCrystal ? 0.15 : isFace ? 0.78 : 0.58,
      metalness: isCrystal ? 0.45 : 0.1,
      envMapIntensity: isCrystal ? 1.4 : 0.75,
    });
  }

  dispose() {
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
    this.boundRecords = [];
  }
}
