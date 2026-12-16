import * as THREE from 'three';

/**
 * Smart texture & material binder for Unity / HoYoverse / AssetStudio / general 3D ZIP packs.
 * Automatically resolves Diffuse, Normal, Alpha, MatCap, CullMode, and BlendMode.
 */
export class MaterialBinder {
  constructor(renderer, bundle) {
    this.renderer = renderer;
    this.bundle = bundle;
    this.textureLoader = new THREE.TextureLoader();
    this.textureCache = new Map(); // path|srgb -> THREE.Texture
    this.maxAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    this.boundRecords = []; // { mesh, materialName, param, diffuse, normal, alpha, transparent, doubleSide, originalMat }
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
    // Extract suffix after _Mat_ (e.g., Avatar_Lady_Bow_Anastasya_Mat_Body01 -> body01)
    const match = clean.match(/mat[_-]([a-z0-9]+)/i);
    const token = match ? match[1] : clean.replace(/[^a-z0-9]/g, '');

    if (!token) return null;

    // Exact part match in diffuse textures
    const diffuses = this.bundle.textures.filter((t) => t.category === 'diffuse');
    for (const tex of diffuses) {
      const s = tex.stem.toLowerCase();
      if (s.includes(`_${token}_diffuse`) || s.includes(`_${token}01_diffuse`) || s.endsWith(`_${token}`)) {
        return tex;
      }
    }
    // Broader match (e.g. brow -> face, gauze -> dress)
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

  bindScene(root, shadingMode = 'anime') {
    this.boundRecords = [];
    const seenMat = new Map();

    root.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const newMats = mats.map((origMat) => {
        const matName = origMat?.name || obj.name || 'Material';
        const cacheKey = `${matName}|${shadingMode}`;
        if (seenMat.has(cacheKey)) {
          return seenMat.get(cacheKey);
        }

        const param = this.bundle.findMaterialParam(matName);
        let diffuseEntry = param?.mainTex ? this.bundle.findTexture(param.mainTex) : null;
        if (!diffuseEntry) diffuseEntry = this._heuristicFindDiffuse(matName);

        let normalEntry = param?.bumpMap ? this.bundle.findTexture(param.bumpMap) : null;
        if (!normalEntry && diffuseEntry) normalEntry = this._heuristicFindNormal(diffuseEntry);

        const lowerName = matName.toLowerCase();
        const isGauze = lowerName.includes('gauze') || lowerName.includes('veil') || lowerName.includes('glass');
        const isCrystal = lowerName.includes('crystal') || lowerName.includes('gem');
        const isShell = lowerName.includes('shell');
        const isBrow = lowerName.includes('brow') || lowerName.includes('lash');
        const isFace = lowerName.includes('face');
        const isHair = lowerName.includes('hair');

        // Determine transparency carefully:
        // In HoYoverse assets, _Diffuse_a is often an emission/skin mask on opaque body/hair,
        // NOT opacity. Only bind alphaMap when material explicitly uses alpha blending or is gauze/brow.
        const usesBlend = param ? (param.dstBlend === 10 || param.dstBlend === 1) : false;
        const usesAlpha = isGauze || (usesBlend && !isFace && !isHair);
        const alphaEntry = usesAlpha && diffuseEntry ? this.bundle.findAlphaTextureFor(diffuseEntry.stem) : null;

        // Double-sided check: Unity _CullMode 0 = Off (DoubleSide), 2 = Back (FrontSide)
        const doubleSide =
          param?.cullMode === 0 ||
          isHair ||
          isGauze ||
          isShell ||
          lowerName.includes('dress') ||
          lowerName.includes('cape') ||
          lowerName.includes('ribbon');

        const diffuseTex = this._loadTex(diffuseEntry, true) || origMat?.map || null;
        if (diffuseTex) {
          diffuseTex.colorSpace = THREE.SRGBColorSpace;
        }
        const normalTex = isFace || isBrow ? null : this._loadTex(normalEntry, false);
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
          param,
          origMat,
        });

        seenMat.set(cacheKey, built);
        this.boundRecords.push({
          materialName: matName,
          material: built,
          param,
          diffuse: diffuseEntry,
          normal: normalEntry,
          alpha: alphaEntry,
          transparent: built.transparent,
          doubleSide,
          meshCount: 0,
        });
        return built;
      });

      obj.material = Array.isArray(obj.material) ? newMats : newMats[0];
      obj.castShadow = true;
      obj.receiveShadow = true;

      // Count meshes per material record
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
    param,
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

    const isTransparent = Boolean(alphaTex) || isGauze || (isShell && !diffuseTex);

    if (shadingMode === 'anime') {
      // Vibrant, luminous anime-friendly PBR shading (high diffuse clarity, soft specular, crisp normals)
      const mat = new THREE.MeshStandardMaterial({
        name: matName,
        color: baseColor,
        map: diffuseTex,
        normalMap: normalTex,
        normalScale: new THREE.Vector2(0.45, 0.45),
        alphaMap: alphaTex,
        transparent: isTransparent,
        opacity: isGauze && !alphaTex ? 0.58 : 1.0,
        alphaTest: isBrow ? 0.35 : (isTransparent && !isGauze ? 0.1 : 0.0),
        depthWrite: !isGauze,
        side,
        roughness: isCrystal ? 0.18 : isFace ? 0.88 : 0.72,
        metalness: isCrystal ? 0.35 : 0.04,
        envMapIntensity: isCrystal ? 1.2 : 0.45,
      });

      // Subtle emissive lift so anime textures don't crush to dark gray in shadows
      if (diffuseTex && !isGauze) {
        mat.emissive = new THREE.Color(0xffffff);
        mat.emissiveMap = diffuseTex;
        mat.emissiveIntensity = isFace || isBrow ? 0.28 : 0.18;
      }
      return mat;
    }

    // Default: 'pbr' studio rendering
    return new THREE.MeshStandardMaterial({
      name: matName,
      color: baseColor,
      map: diffuseTex,
      normalMap: normalTex,
      normalScale: new THREE.Vector2(0.65, 0.65),
      alphaMap: alphaTex,
      transparent: isTransparent,
      opacity: isGauze && !alphaTex ? 0.55 : 1.0,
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
    for (const rec of this.boundRecords) {
      rec.material?.dispose?.();
    }
    this.boundRecords = [];
  }
}
