import * as THREE from 'three';

const EYE_OVERLAY_RE = /(目光|星目|ハイライト|highlight|eyelight|eye_light|star|glow|照れ|blush|tear|涙|泪)/i;
const EYE_BASE_RE = /(^目$|瞳|eye|iris|pupil)/i;
const SOFT_OVERLAY_RE = /(毛领2|毛領2|冰冠|氷冠|gauze|veil|glass|sparkle|effect|aura|体s$|裙s$|_s$|\+$)/i;

/**
 * Inspect a decoded texture image (HTMLImageElement, ImageBitmap, Canvas, or DataTexture)
 * on a small offscreen canvas to detect alpha transparency and black-background additive overlays.
 */
function analyzeTexturePixels(tex) {
  try {
    const img = tex?.image;
    if (!img) return { hasAlpha: false, hasSoftAlpha: false, isDarkBgAdditive: false, avgLuma: 255 };

    let data = null;
    let w = 0;
    let h = 0;

    if (img.data && img.width && img.height) {
      // DataTexture (e.g. TGALoader)
      data = img.data;
      w = img.width;
      h = img.height;
    } else if (img.width > 0 && img.height > 0) {
      const size = Math.min(96, Math.max(img.width, img.height));
      const scale = size / Math.max(img.width, img.height);
      w = Math.max(1, Math.round(img.width * scale));
      h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      data = ctx.getImageData(0, 0, w, h).data;
    }

    if (!data || data.length < 4) {
      return { hasAlpha: false, hasSoftAlpha: false, isDarkBgAdditive: false, avgLuma: 255 };
    }

    const total = Math.floor(data.length / 4);
    const step = Math.max(1, Math.floor(total / 2500));
    let sampled = 0;
    let transparentCount = 0;
    let softAlphaCount = 0;
    let nearBlackCount = 0;
    let brightCount = 0;
    let lumaSum = 0;

    for (let i = 0; i < total; i += step) {
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const a = data[p + 3];
      sampled++;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      lumaSum += luma;
      if (a < 250) transparentCount++;
      if (a > 12 && a < 244) softAlphaCount++;
      if (luma < 14) nearBlackCount++;
      if (luma > 90) brightCount++;
    }

    const hasAlpha = transparentCount > 0;
    const hasSoftAlpha = softAlphaCount > Math.max(2, sampled * 0.005);
    const isDarkBgAdditive = !hasAlpha && nearBlackCount > sampled * 0.55 && brightCount > 0;
    const avgLuma = sampled > 0 ? lumaSum / sampled : 255;

    return { hasAlpha, hasSoftAlpha, isDarkBgAdditive, avgLuma };
  } catch {
    return { hasAlpha: false, hasSoftAlpha: false, isDarkBgAdditive: false, avgLuma: 255 };
  }
}

/**
 * Smart texture & material binder for Unity / HoYoverse / AssetStudio / MMD / general 3D ZIP packs.
 * Automatically resolves Diffuse, Normal, Alpha, MatCap, CullMode, and async MMD PNG alpha transparency.
 */
export class MaterialBinder {
  constructor(renderer, bundle, baseDir = '', onRecordsUpdated = null) {
    this.renderer = renderer;
    this.bundle = bundle;
    this.baseDir = baseDir;
    this.onRecordsUpdated = onRecordsUpdated;
    this.textureLoader = new THREE.TextureLoader();
    this.textureCache = new Map();
    this.maxAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    this.boundRecords = [];
    this.nativeMaterials = new WeakMap();
    this._updateTimer = null;
  }

  _scheduleNotify() {
    if (!this.onRecordsUpdated) return;
    clearTimeout(this._updateTimer);
    this._updateTimer = setTimeout(() => {
      this.onRecordsUpdated?.(this.boundRecords);
    }, 80);
  }

  _loadMmdFallbackTex(texEntry, onReady) {
    if (!texEntry) return null;
    const key = `mmd|${texEntry.path}`;
    if (this.textureCache.has(key)) {
      const cached = this.textureCache.get(key);
      if (onReady && cached.image) onReady(cached);
      return cached;
    }
    const url = this.bundle.getBlobUrl(texEntry.path);
    if (!url) return null;
    const tex = this.textureLoader.load(url, (t) => {
      t.flipY = false;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      t.needsUpdate = true;
      onReady?.(t);
    });
    tex.flipY = false;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    this.textureCache.set(key, tex);
    return tex;
  }

  _findMmdEyeFallback(isStarOverlay = false) {
    if (isStarOverlay) {
      return (
        this.bundle.findTexture('L2.png', this.baseDir) ||
        this.bundle.findTexture('star.png', this.baseDir) ||
        null
      );
    }
    const direct =
      this.bundle.findTexture('L.png', this.baseDir) ||
      this.bundle.findTexture('eye.png', this.baseDir) ||
      this.bundle.findTexture('iris.png', this.baseDir) ||
      this.bundle.findTexture('瞳.png', this.baseDir) ||
      this.bundle.findTexture('眼.png', this.baseDir);
    if (direct) return direct;
    return (
      this.bundle.textures.find((t) => {
        const s = t.stem.toLowerCase();
        if (s.includes('mask') || s.endsWith('_s') || s === '目光' || s === 'l2' || s === 'l3') return false;
        return /^(eye|iris|pupil|hitomi|瞳|眼|目)/i.test(s);
      }) || null
    );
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

      if (!this.nativeMaterials.has(obj)) {
        this.nativeMaterials.set(obj, obj.material);
      }
      const origRaw = this.nativeMaterials.get(obj);
      const origList = Array.isArray(origRaw) ? origRaw : [origRaw];

      if (isMMD && shadingMode === 'anime') {
        const cleanMats = origList.map((origMat, idx) => {
          const matName = origMat?.name || `${obj.name || 'MMD'}_${idx}`;
          const cacheKey = `mmd-anime|${matName}|${origMat?.uuid || idx}`;
          if (seenMat.has(cacheKey)) return seenMat.get(cacheKey);

          let tex = origMat?.map || null;
          const rawMatcap = origMat?.matcap || null;
          const matcapCombine = origMat?.matcapCombine ?? THREE.MultiplyOperation;
          const mapFileName = origMat?.userData?.MMD?.mapFileName || '';
          const matcapFileName = origMat?.userData?.MMD?.matcapFileName || '';
          let matchedEntry = mapFileName ? this.bundle.findTexture(mapFileName, this.baseDir) : null;
          const matchedMatcap = matcapFileName ? this.bundle.findTexture(matcapFileName, this.baseDir) : null;
          // Never apply a missing matcap (its fallback WHITE_1X1_PNG would blow out Add blending to pure white!)
          const matcap = (rawMatcap && (!matcapFileName || matchedMatcap)) ? rawMatcap : null;

          const opacity = origMat?.opacity ?? 1.0;
          const isSemiTransparent = opacity < 0.99;
          const isEyeOverlay = EYE_OVERLAY_RE.test(matName);
          const isEyeBase = EYE_BASE_RE.test(matName);
          const isStarOverlay = /(星目|star)/i.test(matName);
          const isSoftOverlay = SOFT_OVERLAY_RE.test(matName) || /(^|[/\\])(sp|spa\d*)\.|_s\./i.test(mapFileName);
          const isMissingMap = Boolean(mapFileName && !matchedEntry);
          let fallbackLoaded = false;
          let hideBrokenOverlay = false;

          let pendingFallbackEntry = null;
          if (isMissingMap && isEyeBase) {
            pendingFallbackEntry = this._findMmdEyeFallback(false);
          } else if (isMissingMap && isEyeOverlay) {
            pendingFallbackEntry = isStarOverlay ? this._findMmdEyeFallback(true) : null;
            if (!pendingFallbackEntry) hideBrokenOverlay = true;
          }

          if (pendingFallbackEntry) {
            matchedEntry = pendingFallbackEntry;
            fallbackLoaded = true;
          }

          const initialTransparent = isSemiTransparent || Boolean(origMat?.transparent) || isEyeOverlay || hideBrokenOverlay;

          const baseColor = tex
            ? new THREE.Color(0xffffff)
            : (origMat?.color ? origMat.color.clone() : new THREE.Color(0xffffff));

          const built = new THREE.MeshStandardMaterial({
            name: matName,
            color: baseColor,
            map: tex,
            emissive: tex ? new THREE.Color(0xffffff) : baseColor.clone(),
            emissiveMap: tex,
            emissiveIntensity: isEyeOverlay ? 0.35 : (isEyeBase ? 0.22 : (tex ? 0.14 : 0.10)),
            roughness: 0.96,
            metalness: 0.0,
            envMapIntensity: 0.0,
            side: origMat?.side ?? THREE.DoubleSide,
            transparent: initialTransparent,
            opacity: hideBrokenOverlay ? 0.0 : opacity,
            alphaTest: 0.0,
            depthWrite: !(isSemiTransparent || isEyeOverlay || hideBrokenOverlay),
            visible: !hideBrokenOverlay,
          });

          // Preserve PMX sphere/matcap maps (envFlag 1 = Multiply, envFlag 2 = Add) only when present in ZIP
          if (matcap) {
            const fixMatcap = (t) => {
              t.colorSpace = THREE.SRGBColorSpace;
              t.needsUpdate = true;
            };
            fixMatcap(matcap);
            if (Array.isArray(matcap.readyCallbacks)) matcap.readyCallbacks.push(fixMatcap);

            const isMul = matcapCombine === THREE.MultiplyOperation;
            const matcapStrength = isMul
              ? 1.0
              : (isEyeBase || isEyeOverlay ? 0.85 : 0.22);

            built.onBeforeCompile = (shader) => {
              shader.uniforms.uMmdMatcap = { value: matcap };
              shader.uniforms.uMmdMatcapMode = { value: isMul ? 1 : 2 };
              shader.uniforms.uMmdMatcapStrength = { value: matcapStrength };
              shader.fragmentShader =
                `uniform sampler2D uMmdMatcap;
uniform int uMmdMatcapMode;
uniform float uMmdMatcapStrength;
` +
                shader.fragmentShader.replace(
                  '#include <opaque_fragment>',
                  `
                  {
                    vec3 mmdViewDir = normalize( vViewPosition );
                    vec3 mmdX = normalize( vec3( mmdViewDir.z, 0.0, -mmdViewDir.x ) );
                    vec3 mmdY = cross( mmdViewDir, mmdX );
                    vec2 mmdUv = vec2( dot( mmdX, normal ), -dot( mmdY, normal ) ) * 0.495 + 0.5;
                    vec4 mmdMc = texture2D( uMmdMatcap, mmdUv );
                    if ( uMmdMatcapMode == 1 ) {
                      outgoingLight *= mix( vec3( 1.0 ), mmdMc.rgb, uMmdMatcapStrength );
                    } else if ( uMmdMatcapMode == 2 ) {
                      outgoingLight += mmdMc.rgb * uMmdMatcapStrength;
                    }
                  }
                  #include <opaque_fragment>
                  `
                );
            };
            built.customProgramCacheKey = () => `mmd-matcap-${isMul ? 'mul' : 'add'}`;
          }

          const rec = {
            materialName: matName,
            material: built,
            param: null,
            diffuse: tex
              ? {
                  name: matchedEntry ? matchedEntry.name : (mapFileName || 'Texture'),
                  requested: mapFileName,
                  missing: Boolean(mapFileName && !matchedEntry),
                }
              : null,
            matcap: matcap
              ? {
                  name: matchedMatcap ? matchedMatcap.name : (matcapFileName || 'MatCap'),
                  mode: matcapCombine === THREE.MultiplyOperation ? 'Mul' : 'Add',
                }
              : null,
            normal: null,
            alpha: initialTransparent ? { name: 'Alpha' } : null,
            transparent: built.transparent,
            doubleSide: built.side === THREE.DoubleSide,
            meshCount: 0,
          };

          if (tex || pendingFallbackEntry) {
            const syncTextureAndAlpha = (t) => {
              t.colorSpace = THREE.SRGBColorSpace;
              t.needsUpdate = true;

              const info = analyzeTexturePixels(t);
              // Respect MMDLoader's per-UV transparency check (origMat.transparent) for body/dress/skirt
              // so shared texture atlases with empty transparent margins never turn opaque clothing see-through!
              const isUvTransparent = Boolean(origMat?.transparent);

              if (info.isDarkBgAdditive && isEyeOverlay) {
                built.transparent = true;
                built.blending = THREE.AdditiveBlending;
                built.depthWrite = false;
                built.alphaTest = 0.0;
                rec.alpha = { name: 'Additive' };
                rec.transparent = true;
              } else if (isSemiTransparent || isEyeOverlay || (isSoftOverlay && (isUvTransparent || info.hasAlpha))) {
                // Genuine soft-alpha overlay (eye highlights, blush, ice crown, fur overlay, _s effect layers)
                built.transparent = true;
                built.alphaTest = 0.0;
                built.depthWrite = false;
                rec.alpha = { name: 'Alpha' };
                rec.transparent = true;
              } else if (isUvTransparent) {
                // Solid clothing / accessories / lashes with alpha-cutout UVs: keep depthWrite=true so back layers never bleed through!
                built.transparent = false;
                built.alphaTest = 0.35;
                built.depthWrite = true;
                rec.alpha = { name: 'Cutout' };
                rec.transparent = false;
              }

              built.needsUpdate = true;
              this._scheduleNotify();
            };

            if (pendingFallbackEntry) {
              const fbTex = this._loadMmdFallbackTex(pendingFallbackEntry, syncTextureAndAlpha);
              if (fbTex) {
                built.map = fbTex;
                built.emissiveMap = fbTex;
                built.needsUpdate = true;
              }
            } else if (tex.image && (tex.image.width > 0 || tex.image.data)) {
              syncTextureAndAlpha(tex);
            } else {
              tex.colorSpace = THREE.SRGBColorSpace;
              tex.needsUpdate = true;
              if (Array.isArray(tex.readyCallbacks)) {
                tex.readyCallbacks.push(syncTextureAndAlpha);
              }
            }
          }

          seenMat.set(cacheKey, built);
          this.boundRecords.push(rec);
          return built;
        });

        obj.material = Array.isArray(origRaw) ? cleanMats : cleanMats[0];
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        for (const m of cleanMats) {
          const rec = this.boundRecords.find((r) => r.material === m);
          if (rec) rec.meshCount++;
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
        let diffuseEntry = param?.mainTex ? this.bundle.findTexture(param.mainTex, this.baseDir) : null;
        if (!diffuseEntry && !origMat?.map) diffuseEntry = this._heuristicFindDiffuse(matName);

        let normalEntry = param?.bumpMap ? this.bundle.findTexture(param.bumpMap, this.baseDir) : null;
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
          diffuse: diffuseEntry || (diffuseTex ? { name: origMat?.userData?.MMD?.mapFileName || 'Bound' } : null),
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
    clearTimeout(this._updateTimer);
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
    this.boundRecords = [];
  }
}
