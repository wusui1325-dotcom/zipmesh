import { unzip } from 'fflate';

const MODEL_EXTS = ['glb', 'gltf', 'fbx', 'dae', 'obj', 'stl'];
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tga']);
const RENDER_PATTERNS = [/^_?render\./i, /^preview\./i, /^thumb(nail)?\./i, /^cover\./i];

const MIME_MAP = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
  tga: 'image/x-tga',
  txt: 'text/plain',
  json: 'application/json',
  fbx: 'application/octet-stream',
  dae: 'model/vnd.collada+xml',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  obj: 'text/plain',
  mtl: 'text/plain',
  stl: 'model/stl',
};

function getExt(path) {
  const idx = path.lastIndexOf('.');
  return idx >= 0 ? path.slice(idx + 1).toLowerCase() : '';
}

function getBaseName(path) {
  const parts = path.split('/');
  return parts[parts.length - 1];
}

function getStem(filename) {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(0, idx) : filename;
}

function classifyTexture(name) {
  const lower = name.toLowerCase();
  if (lower.includes('_diffuse_a') || lower.endsWith('_a.png') || lower.includes('alpha') || lower.includes('opacity')) return 'alpha';
  if (lower.includes('diffuse') || lower.includes('albedo') || lower.includes('basecolor') || lower.includes('color') || lower.includes('maintex')) return 'diffuse';
  if (lower.includes('normal') || lower.includes('bump')) return 'normal';
  if (lower.includes('lightmap') || lower.includes('shadow') || lower.includes('ao')) return 'lightmap';
  if (lower.includes('ramp')) return 'ramp';
  if (lower.includes('matcap') || lower.includes('metal') || lower.includes('reflect')) return 'matcap';
  return 'other';
}

function parseMaterialParam(rawText) {
  try {
    const json = JSON.parse(rawText);
    const sp = json.m_SavedProperties;
    if (!sp) return null;

    const texEnvs = sp.m_TexEnvs || {};
    const floats = sp.m_Floats || {};
    const colors = sp.m_Colors || {};

    const getTexName = (key) => {
      const entry = texEnvs[key];
      if (!entry || !entry.m_Texture || entry.m_Texture.IsNull) return null;
      return entry.m_Texture.Name || null;
    };

    const textures = {};
    for (const [k, v] of Object.entries(texEnvs)) {
      if (v?.m_Texture && !v.m_Texture.IsNull && v.m_Texture.Name) {
        textures[k] = v.m_Texture.Name;
      }
    }

    return {
      mainTex: getTexName('_MainTex') || getTexName('_BaseMap'),
      bumpMap: getTexName('_BumpMap') || getTexName('_NormalMap'),
      lightMap: getTexName('_LightMapTex'),
      matCap: getTexName('_MatCap') || getTexName('_BaseMatcapTex'),
      shadowRamp: getTexName('_PackedShadowRampTex'),
      cullMode: floats._CullMode ?? floats._Cull ?? null,
      srcBlend: floats._SrcBlendMode ?? floats._SrcBlend ?? null,
      dstBlend: floats._DstBlendMode ?? floats._DstBlend ?? null,
      alphaTest: floats._AlphaTest ?? floats._UseAlphaTest ?? 0,
      cutoff: floats._Cutoff ?? floats._AlphaClipThreshold ?? 0.5,
      alpha: floats._Alpha ?? floats._Opaqueness ?? 1.0,
      emissionScaler: floats._EmissionScaler ?? 0,
      color: colors._Color || colors._BaseColor || null,
      textures,
      floats,
      colors,
      raw: json,
    };
  } catch {
    return null;
  }
}

export class ZipAssetBundle {
  constructor(zipName, zipSize, filesMap) {
    this.name = zipName;
    this.size = zipSize;
    this.files = filesMap; // Map<path, Uint8Array>
    this.blobUrls = new Map();

    this.models = [];      // { path, name, ext, size }
    this.textures = [];    // { path, name, stem, ext, size, category }
    this.renders = [];     // { path, name, size }
    this.materials = new Map(); // normalizedMatName -> parsed param object
    this.materialFiles = [];    // { path, name, matName, data }
    this.mtlFiles = new Map();  // lowerName -> path
    this.allEntries = [];       // { path, name, ext, size }

    // Fast lookup maps for textures
    this.texByPath = new Map();
    this.texByBase = new Map();
    this.texByStem = new Map();

    this._index();
  }

  _index() {
    const decoder = new TextDecoder('utf-8');

    for (const [rawPath, bytes] of this.files.entries()) {
      // Skip macOS metadata and empty directories
      if (rawPath.startsWith('__MACOSX/') || rawPath.endsWith('/')) continue;
      const path = rawPath.replace(/\\/g, '/');
      const name = getBaseName(path);
      const ext = getExt(name);
      const stem = getStem(name);
      const size = bytes.byteLength;

      this.allEntries.push({ path, name, ext, size });

      if (MODEL_EXTS.includes(ext)) {
        this.models.push({ path, name, ext, size });
      } else if (IMAGE_EXTS.has(ext)) {
        const isRender = RENDER_PATTERNS.some((re) => re.test(name));
        if (isRender) {
          this.renders.push({ path, name, size });
        }
        const category = isRender ? 'render' : classifyTexture(name);
        const texEntry = { path, name, stem, ext, size, category };
        this.textures.push(texEntry);

        this.texByPath.set(path.toLowerCase(), texEntry);
        this.texByBase.set(name.toLowerCase(), texEntry);
        // Prefer root textures over Parameters/ split channel textures if stem collides
        const stemKey = stem.toLowerCase();
        if (!this.texByStem.has(stemKey) || !path.toLowerCase().startsWith('parameters/')) {
          this.texByStem.set(stemKey, texEntry);
        }
      } else if (ext === 'mtl') {
        this.mtlFiles.set(name.toLowerCase(), path);
      } else if (ext === 'txt' || ext === 'json') {
        // Attempt to parse Unity / AssetStudio material parameter JSON
        if (bytes.byteLength > 20 && bytes.byteLength < 500_000) {
          const head = decoder.decode(bytes.subarray(0, 64)).trimStart();
          if (head.startsWith('{')) {
            const text = decoder.decode(bytes);
            const parsed = parseMaterialParam(text);
            if (parsed) {
              const matName = stem;
              this.materials.set(matName.toLowerCase(), parsed);
              this.materialFiles.push({ path, name, matName, data: parsed });
            }
          }
        }
      }
    }

    // Sort models by optimal loading speed & fidelity
    this.models.sort((a, b) => {
      const pa = MODEL_EXTS.indexOf(a.ext);
      const pb = MODEL_EXTS.indexOf(b.ext);
      if (pa !== pb) return pa - pb;
      return a.size - b.size;
    });

    this.textures.sort((a, b) => a.name.localeCompare(b.name));
    this.materialFiles.sort((a, b) => a.matName.localeCompare(b.matName));
  }

  getBytes(path) {
    return this.files.get(path) || null;
  }

  getText(path) {
    const bytes = this.files.get(path);
    return bytes ? new TextDecoder('utf-8').decode(bytes) : '';
  }

  getBlobUrl(path) {
    if (!path) return null;
    if (this.blobUrls.has(path)) return this.blobUrls.get(path);
    const bytes = this.files.get(path);
    if (!bytes) return null;
    const ext = getExt(path);
    const blob = new Blob([bytes], { type: MIME_MAP[ext] || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    this.blobUrls.set(path, url);
    return url;
  }

  findTexture(query) {
    if (!query) return null;
    const clean = query.replace(/\\/g, '/').replace(/^\.\//, '');
    const lower = clean.toLowerCase();
    if (this.texByPath.has(lower)) return this.texByPath.get(lower);

    const base = getBaseName(clean).toLowerCase();
    if (this.texByBase.has(base)) return this.texByBase.get(base);

    const stem = getStem(getBaseName(clean)).toLowerCase();
    if (this.texByStem.has(stem)) return this.texByStem.get(stem);

    // Handle DAE ids like Foo_Tex_Body_Diffuse_png
    const daeStem = stem.replace(/_(png|jpg|jpeg|tga|webp)$/i, '');
    if (this.texByStem.has(daeStem)) return this.texByStem.get(daeStem);

    return null;
  }

  findAlphaTextureFor(diffuseStem) {
    if (!diffuseStem) return null;
    const candidates = [
      `${diffuseStem}_a`,
      `${diffuseStem}_alpha`,
      `${diffuseStem}_opacity`,
    ];
    for (const c of candidates) {
      const hit = this.texByStem.get(c.toLowerCase());
      if (hit) return hit;
    }
    return null;
  }

  findMaterialParam(matName) {
    if (!matName) return null;
    const lower = matName.toLowerCase().trim();
    if (this.materials.has(lower)) return this.materials.get(lower);

    // Strip common FBX/DAE suffixes like " (Instance)", ".001", "-material"
    const cleaned = lower
      .replace(/\s*\(instance\)$/i, '')
      .replace(/\.0*\d+$/, '')
      .replace(/[-_]?material$/i, '');
    if (this.materials.has(cleaned)) return this.materials.get(cleaned);

    for (const [key, val] of this.materials.entries()) {
      if (key.endsWith(cleaned) || cleaned.endsWith(key)) return val;
    }
    return null;
  }

  dispose() {
    for (const url of this.blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
    this.files.clear();
  }
}

export async function extractZipFile(file, onProgress) {
  const t0 = performance.now();
  onProgress?.('Reading archive...', 15);
  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);

  onProgress?.('Decompressing with fflate...', 45);
  const unzipped = await new Promise((resolve, reject) => {
    unzip(data, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });

  onProgress?.('Indexing 3D models & materials...', 80);
  const filesMap = new Map(Object.entries(unzipped));
  const bundle = new ZipAssetBundle(file.name, file.size, filesMap);
  const elapsed = Math.round(performance.now() - t0);
  onProgress?.(`Ready (${elapsed} ms)`, 100);
  return { bundle, extractMs: elapsed };
}
