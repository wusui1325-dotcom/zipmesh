import { unzip } from 'fflate';

const MODEL_EXTS = ['glb', 'gltf', 'pmx', 'pmd', 'fbx', 'dae', 'obj', 'stl'];
const MOTION_EXTS = new Set(['vmd', 'vpd']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tga', 'sph', 'spa']);
const RENDER_PATTERNS = [/^_?render\./i, /^preview\./i, /^thumb(nail)?\./i, /^cover\./i];

// Extension priority for stem-based fallback lookup (never let a toon/sphere .bmp overwrite a diffuse .png)
const EXT_PRIORITY = {
  png: 9,
  webp: 8,
  jpg: 7,
  jpeg: 7,
  tga: 6,
  gif: 5,
  bmp: 2,
  sph: 1,
  spa: 1,
};

// CJK variant normalization (Japanese Shinjitai / Traditional / Simplified) for PMX texture matching
const CJK_VARIANTS = {
  '髪': '发', '髮': '发',
  '顔': '颜', '顏': '颜',
  '歯': '齿', '齒': '齿',
  '剣': '剑', '劍': '剑',
  '黒': '黑',
  '飾': '饰',
  '領': '领',
  '體': '体',
  '槍': '枪',
  '長': '长',
  '頭': '头',
  '風': '风',
  '氷': '冰',
  '藍': '蓝',
  '銀': '银',
  '絲': '丝',
  '麗': '丽',
  '華': '华',
  '葉': '叶',
  '鳥': '鸟',
  '龍': '龙',
  '夢': '梦',
  '桜': '樱', '櫻': '樱',
  '羽': '羽',
  '瞳': '瞳',
  '睫': '睫',
};

function normalizeCjk(str) {
  let out = '';
  for (const ch of str) {
    out += CJK_VARIANTS[ch] || ch;
  }
  return out;
}

const MIME_MAP = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
  tga: 'image/x-tga',
  sph: 'image/bmp',
  spa: 'image/bmp',
  txt: 'text/plain',
  json: 'application/json',
  fbx: 'application/octet-stream',
  dae: 'model/vnd.collada+xml',
  pmx: 'application/octet-stream',
  pmd: 'application/octet-stream',
  vmd: 'application/octet-stream',
  vpd: 'text/plain',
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

function getDirName(path) {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx + 1) : '';
}

function getStem(filename) {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(0, idx) : filename;
}

function normalizePath(p) {
  const parts = p.replace(/\\/g, '/').split('/');
  const stack = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

/**
 * Decode non-UTF8 ZIP Central Directory filenames (GBK / Shift-JIS) accurately.
 * Returns a Map<utf8OrBrokenName, decodedName> when any entry lacks the UTF-8 flag (0x800).
 */
function buildZipNameFixMap(u8) {
  const fixMap = new Map();
  try {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    const minPos = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return fixMap;

    const cdOffset = view.getUint32(eocd + 16, true);
    const cdSize = view.getUint32(eocd + 12, true);
    if (cdOffset + cdSize > u8.length) return fixMap;

    const utf8Strict = new TextDecoder('utf-8', { fatal: true });
    const utf8Loose = new TextDecoder('utf-8');
    const gbkDec = (() => { try { return new TextDecoder('gbk', { fatal: true }); } catch { return null; } })();
    const sjisDec = (() => { try { return new TextDecoder('shift-jis', { fatal: true }); } catch { return null; } })();

    // Pass 1: collect all non-UTF8-flagged entries with non-ASCII bytes
    const nonUtf8Entries = [];
    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;
    while (pos + 46 <= cdEnd) {
      if (view.getUint32(pos, true) !== 0x02014b50) break;
      const flags = view.getUint16(pos + 8, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const rawBytes = u8.subarray(pos + 46, pos + 46 + nameLen);

      if ((flags & 0x800) === 0) {
        let hasHighByte = false;
        for (let i = 0; i < rawBytes.length; i++) {
          if (rawBytes[i] >= 0x80) { hasHighByte = true; break; }
        }
        if (hasHighByte) nonUtf8Entries.push(rawBytes);
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }

    if (nonUtf8Entries.length === 0) return fixMap;

    // Determine archive-wide legacy encoding so 2-byte GBK chars (e.g. 目=C4 BF -> Ŀ, 裙=C8 B9 -> ȹ)
    // are NEVER mis-decoded as valid 2-byte UTF-8 when the archive is GBK/Shift-JIS!
    let utf8ValidCount = 0;
    let gbkValidCount = 0;
    let sjisValidCount = 0;
    for (const rawBytes of nonUtf8Entries) {
      try { utf8Strict.decode(rawBytes); utf8ValidCount++; } catch {}
      if (gbkDec) { try { gbkDec.decode(rawBytes); gbkValidCount++; } catch {} }
      if (sjisDec) { try { sjisDec.decode(rawBytes); sjisValidCount++; } catch {} }
    }

    const isAllUtf8 = utf8ValidCount === nonUtf8Entries.length;
    const preferGbk = !isAllUtf8 && gbkDec && gbkValidCount >= sjisValidCount;
    const preferSjis = !isAllUtf8 && sjisDec && sjisValidCount > gbkValidCount;

    // Pass 2: decode consistently with archive-wide encoding
    for (const rawBytes of nonUtf8Entries) {
      let latin1Name = '';
      for (let i = 0; i < rawBytes.length; i++) latin1Name += String.fromCharCode(rawBytes[i]);
      const utf8Name = utf8Loose.decode(rawBytes);

      let decoded = null;
      const order = preferGbk
        ? [gbkDec, sjisDec, utf8Strict]
        : preferSjis
          ? [sjisDec, gbkDec, utf8Strict]
          : [utf8Strict, gbkDec, sjisDec];

      for (const dec of order) {
        if (!dec) continue;
        try {
          decoded = dec.decode(rawBytes);
          break;
        } catch {}
      }

      if (decoded) {
        if (decoded !== latin1Name) fixMap.set(latin1Name, decoded);
        if (decoded !== utf8Name) fixMap.set(utf8Name, decoded);
      }
    }
  } catch {
    // Ignore malformed CD; fall back to fflate names
  }
  return fixMap;
}

function classifyTexture(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.sph') || lower.endsWith('.spa')) return 'matcap';
  if (lower.includes('_diffuse_a') || lower.endsWith('_a.png') || lower.includes('alpha') || lower.includes('opacity')) return 'alpha';
  if (lower.includes('diffuse') || lower.includes('albedo') || lower.includes('basecolor') || lower.includes('maintex') || lower.includes('tex_') || lower.includes('body') || lower.includes('face') || lower.includes('hair') || lower.includes('cloth')) return 'diffuse';
  if (lower.includes('normal') || lower.includes('bump')) return 'normal';
  if (lower.includes('lightmap') || lower.includes('shadow') || lower.includes('ao')) return 'lightmap';
  if (lower.includes('ramp') || lower.includes('toon')) return 'ramp';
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

    this.models = [];      // { path, dir, name, ext, size }
    this.motions = [];     // { path, name, ext, size }
    this.textures = [];    // { path, name, stem, ext, size, category }
    this.renders = [];     // { path, name, size }
    this.materials = new Map();
    this.materialFiles = [];
    this.mtlFiles = new Map();
    this.allEntries = [];

    this.texByPath = new Map();
    this.texByBase = new Map();
    this.texByStem = new Map();
    this.texByCjkBase = new Map();
    this.texByCjkStem = new Map();

    this._index();
  }

  _setPreferredStem(map, key, texEntry) {
    const prev = map.get(key);
    if (!prev) {
      map.set(key, texEntry);
      return;
    }
    const prevInParams = prev.path.toLowerCase().startsWith('parameters/');
    const curInParams = texEntry.path.toLowerCase().startsWith('parameters/');
    if (prevInParams && !curInParams) {
      map.set(key, texEntry);
      return;
    }
    const prevPrio = EXT_PRIORITY[prev.ext] || 0;
    const curPrio = EXT_PRIORITY[texEntry.ext] || 0;
    if (curPrio > prevPrio) {
      map.set(key, texEntry);
    }
  }

  _index() {
    const decoder = new TextDecoder('utf-8');

    for (const [rawPath, bytes] of this.files.entries()) {
      if (rawPath.startsWith('__MACOSX/') || rawPath.endsWith('/')) continue;
      const path = rawPath.replace(/\\/g, '/');
      const dir = getDirName(path);
      const name = getBaseName(path);
      const ext = getExt(name);
      const stem = getStem(name);
      const size = bytes.byteLength;

      this.allEntries.push({ path, name, ext, size });

      if (MODEL_EXTS.includes(ext)) {
        this.models.push({ path, dir, name, ext, size });
      } else if (MOTION_EXTS.has(ext)) {
        this.motions.push({ path, name, ext, size });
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
        this._setPreferredStem(this.texByStem, stem.toLowerCase(), texEntry);

        const cjkBase = normalizeCjk(name.toLowerCase());
        if (!this.texByCjkBase.has(cjkBase)) this.texByCjkBase.set(cjkBase, texEntry);
        this._setPreferredStem(this.texByCjkStem, normalizeCjk(stem.toLowerCase()), texEntry);
      } else if (ext === 'mtl') {
        this.mtlFiles.set(name.toLowerCase(), path);
      } else if (ext === 'txt' || ext === 'json') {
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

    this.models.sort((a, b) => {
      const pa = MODEL_EXTS.indexOf(a.ext);
      const pb = MODEL_EXTS.indexOf(b.ext);
      if (pa !== pb) return pa - pb;
      return b.size - a.size;
    });

    this.textures.sort((a, b) => a.name.localeCompare(b.name));
    this.motions.sort((a, b) => a.name.localeCompare(b.name));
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

  findTexture(query, baseDir = '') {
    if (!query) return null;
    const clean = normalizePath(query.replace(/^blob:[^/]+\//, '').trim());
    const lower = clean.toLowerCase();

    if (baseDir) {
      const rel = normalizePath(baseDir + clean).toLowerCase();
      if (this.texByPath.has(rel)) return this.texByPath.get(rel);
    }

    if (this.texByPath.has(lower)) return this.texByPath.get(lower);

    const base = getBaseName(clean).toLowerCase();
    if (this.texByBase.has(base)) return this.texByBase.get(base);

    const cjkBase = normalizeCjk(base);
    if (this.texByCjkBase.has(cjkBase)) return this.texByCjkBase.get(cjkBase);

    const stem = getStem(base).toLowerCase();
    if (this.texByStem.has(stem)) return this.texByStem.get(stem);

    const cjkStem = normalizeCjk(stem);
    if (this.texByCjkStem.has(cjkStem)) return this.texByCjkStem.get(cjkStem);

    // Handle DAE ids like Foo_Tex_Body_Diffuse_png
    const daeStem = stem.replace(/_(png|jpg|jpeg|tga|webp|bmp)$/i, '');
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
  const fixMap = buildZipNameFixMap(data);
  const unzipped = await new Promise((resolve, reject) => {
    unzip(data, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });

  onProgress?.('Indexing 3D models & materials...', 80);
  const filesMap = new Map();
  for (const [k, v] of Object.entries(unzipped)) {
    filesMap.set(fixMap.get(k) || k, v);
  }
  const bundle = new ZipAssetBundle(file.name, file.size, filesMap);
  const elapsed = Math.round(performance.now() - t0);
  onProgress?.(`Ready (${elapsed} ms)`, 100);
  return { bundle, extractMs: elapsed };
}
