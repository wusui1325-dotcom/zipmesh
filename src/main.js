import './styles.css';
import { extractZipFile, ZipAssetBundle } from './zipEngine.js';
import { Viewer3D } from './viewer3d.js';

const I18N = {
  zh: {
    openZip: '開啟 ZIP',
    refRender: '參考圖',
    heroTitle: '極速預覽 3D 模型壓縮包',
    heroSub: '拖放 <code>.zip</code> 模型包到此處，100% 本地瀏覽器零上傳解壓，自動綁定貼圖與 AssetStudio / Unity 材質參數。',
    pickFile: '選擇 ZIP 或 3D 模型檔',
    loadUrl: '載入連結',
    featLocal: 'fflate 毫秒本地解壓',
    featAuto: '自動解析 Parameters/*.txt',
    featPwa: 'PWA 離線 / Android 可安裝',
    dropNow: '放開以立即預覽模型壓縮包',
    viewFront: '正面',
    viewFace: '特寫',
    viewBack: '背面',
    viewLeft: '側面',
    viewTop: '頂視',
    tabScene: '場景',
    tabMaterials: '材質',
    tabTextures: '貼圖',
    tabFiles: '檔案',
    lighting: '燈光預設',
    lightAnime: '二次元柔光',
    lightStudio: '攝影棚',
    lightDramatic: '輪廓逆光',
    exposure: '曝光強度',
    background: '背景主題',
    animations: '內建動畫',
    modelStats: '模型資訊',
    statVerts: '頂點',
    statTris: '三角面',
    statMeshes: '網格數',
    statMats: '材質數',
    statBones: '骨骼數',
    statTime: '載入耗時',
    meshParts: '網格部件開關',
  },
  en: {
    openZip: 'Open ZIP',
    refRender: 'Ref Render',
    heroTitle: 'Instant 3D Model ZIP Previewer',
    heroSub: 'Drop a <code>.zip</code> model pack here. 100% client-side with zero uploads — auto-binds textures & AssetStudio / Unity material parameters.',
    pickFile: 'Choose ZIP or 3D Model',
    loadUrl: 'Load URL',
    featLocal: 'Millisecond fflate Unzip',
    featAuto: 'Auto Parameters/*.txt Binding',
    featPwa: 'Offline PWA / Android Ready',
    dropNow: 'Drop to preview 3D model archive',
    viewFront: 'Front',
    viewFace: 'Face',
    viewBack: 'Back',
    viewLeft: 'Side',
    viewTop: 'Top',
    tabScene: 'Scene',
    tabMaterials: 'Materials',
    tabTextures: 'Textures',
    tabFiles: 'Files',
    lighting: 'Lighting Preset',
    lightAnime: 'Anime Soft',
    lightStudio: 'Studio',
    lightDramatic: 'Rim Light',
    exposure: 'Exposure',
    background: 'Background',
    animations: 'Animations',
    modelStats: 'Model Info',
    statVerts: 'Vertices',
    statTris: 'Triangles',
    statMeshes: 'Meshes',
    statMats: 'Materials',
    statBones: 'Bones',
    statTime: 'Load Time',
    meshParts: 'Mesh Parts',
  },
};

let lang = 'zh';
let currentBundle = null;
let currentExtractMs = 0;

const $ = (id) => document.getElementById(id);

const canvas = $('gl-canvas');
const viewer = new Viewer3D(canvas, ({ fps, triangles }) => {
  $('fps-val').textContent = fps;
  $('tri-val').textContent = formatCount(triangles) + ' tris';
});
viewer.onMaterialsUpdated = (recs) => renderMaterials(recs);

function formatCount(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}

function formatBytes(b) {
  if (b >= 1_048_576) return (b / 1_048_576).toFixed(2) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}

function applyLang() {
  const dict = I18N[lang];
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (dict[key]) el.innerHTML = dict[key];
  });
  $('btn-lang').textContent = lang === 'zh' ? 'EN' : '繁中';
}

function showLoader(text, pct) {
  $('loader-overlay').classList.remove('hidden');
  $('loader-text').textContent = text;
  $('loader-bar').style.width = `${Math.min(100, Math.max(0, pct))}%`;
}

function hideLoader() {
  $('loader-overlay').classList.add('hidden');
}

function openModal(title, contentEl, downloadUrl, downloadName) {
  $('modal-title').textContent = title;
  const body = $('modal-body');
  body.innerHTML = '';
  body.appendChild(contentEl);
  const dl = $('modal-download');
  if (downloadUrl) {
    dl.href = downloadUrl;
    dl.download = downloadName || title;
    dl.classList.remove('hidden');
  } else {
    dl.classList.add('hidden');
  }
  $('modal').classList.remove('hidden');
}

function closeModal() {
  $('modal').classList.add('hidden');
}

async function handleFile(file) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();

  if (ext === 'vmd' && viewer.isMMD && currentBundle) {
    try {
      showLoader(`Loading motion ${file.name}...`, 60);
      const buf = new Uint8Array(await file.arrayBuffer());
      const path = `__dropped__/${file.name}`;
      currentBundle.files.set(path, buf);
      const motionEntry = { path, name: file.name, ext: 'vmd', size: buf.byteLength };
      currentBundle.motions.push(motionEntry);
      await viewer.playVmdMotion(motionEntry);
      hideLoader();
    } catch (err) {
      hideLoader();
      alert(`VMD 載入失敗 / Motion failed: ${err.message}`);
    }
    return;
  }

  try {
    if (currentBundle) {
      currentBundle.dispose();
      currentBundle = null;
    }

    if (ext === 'zip') {
      const { bundle, extractMs } = await extractZipFile(file, showLoader);
      currentBundle = bundle;
      currentExtractMs = extractMs;
    } else {
      showLoader(`Loading ${file.name}...`, 40);
      const t0 = performance.now();
      const buf = new Uint8Array(await file.arrayBuffer());
      const map = new Map([[file.name, buf]]);
      currentBundle = new ZipAssetBundle(file.name, file.size, map);
      currentExtractMs = Math.round(performance.now() - t0);
    }

    if (currentBundle.models.length === 0) {
      hideLoader();
      alert(lang === 'zh'
        ? '壓縮包內未找到支援的 3D 模型（FBX / DAE / GLB / GLTF / OBJ / STL），已為您開啟貼圖與檔案瀏覽。'
        : 'No supported 3D model found in archive. Opening texture & file browser.');
      onBundleLoaded();
      $('inspector').classList.remove('collapsed');
      switchTab('textures');
      return;
    }

    onBundleLoaded();
    await loadModelByIndex(0);
  } catch (err) {
    console.error(err);
    hideLoader();
    alert(`載入失敗 / Load failed: ${err.message}`);
  }
}

function onBundleLoaded() {
  const bundle = currentBundle;
  $('drop-overlay').classList.add('hidden');
  $('bottom-bar').classList.remove('hidden');
  $('perf-pill').classList.remove('hidden');
  $('btn-screenshot').classList.remove('hidden');

  const badge = $('zip-badge');
  badge.textContent = `${bundle.name} (${formatBytes(bundle.size)})`;
  badge.classList.remove('hidden');

  // Model selector
  const sel = $('model-select');
  sel.innerHTML = '';
  bundle.models.forEach((m, idx) => {
    const opt = document.createElement('option');
    opt.value = idx;
    opt.textContent = `${m.name} (${formatBytes(m.size)})`;
    sel.appendChild(opt);
  });
  $('model-switcher-wrap').classList.toggle('hidden', bundle.models.length === 0);

  // Reference _Render.png
  if (bundle.renders.length > 0) {
    const r = bundle.renders[0];
    const url = bundle.getBlobUrl(r.path);
    $('pip-title').textContent = r.name;
    $('pip-img').src = url;
    $('pip-img').onclick = () => {
      const img = document.createElement('img');
      img.src = url;
      openModal(r.name, img, url, r.name);
    };
    $('btn-render-ref').classList.remove('hidden');
    $('render-pip').classList.remove('hidden');
  } else {
    $('btn-render-ref').classList.add('hidden');
    $('render-pip').classList.add('hidden');
  }

  renderTextures('all');
  renderFiles('');

  if (window.innerWidth > 960) {
    $('inspector').classList.remove('collapsed');
  }
}

async function loadModelByIndex(idx) {
  const modelEntry = currentBundle?.models[idx];
  if (!modelEntry) return;

  showLoader(`Parsing ${modelEntry.name}...`, 88);
  // Yield frame so spinner updates
  await new Promise((r) => setTimeout(r, 20));

  const res = await viewer.loadModelFromBundle(currentBundle, modelEntry);
  hideLoader();

  // Stats
  $('st-verts').textContent = formatCount(res.metrics.vertices);
  $('st-tris').textContent = formatCount(res.metrics.triangles);
  $('st-meshes').textContent = res.metrics.meshes;
  $('st-mats').textContent = res.metrics.materials;
  $('st-bones').textContent = res.metrics.bones;
  $('st-time').textContent = `${currentExtractMs + res.metrics.loadMs} ms`;
  const exp = viewer.renderer.toneMappingExposure;
  $('exposure-slider').value = exp.toFixed(2);
  $('exposure-val').textContent = exp.toFixed(2);

  // Animations & MMD VMD Motions
  const animSec = $('anim-section');
  const animSel = $('anim-select');
  animSel.innerHTML = '';
  const hasClips = res.animations.length > 0;
  const hasMotions = res.motions && res.motions.length > 0;
  if (hasClips || hasMotions) {
    animSec.classList.remove('hidden');
    if (hasMotions) {
      const noneOpt = document.createElement('option');
      noneOpt.value = '';
      noneOpt.textContent = lang === 'zh' ? '— 選擇 VMD 動作 —' : '— Select VMD Motion —';
      animSel.appendChild(noneOpt);
      res.motions.forEach((m, i) => {
        const opt = document.createElement('option');
        opt.value = `vmd:${i}`;
        opt.textContent = `💃 ${m.name}`;
        animSel.appendChild(opt);
      });
    }
    res.animations.forEach((a) => {
      const opt = document.createElement('option');
      opt.value = `clip:${a.index}`;
      opt.textContent = `${a.name} (${a.duration.toFixed(1)}s)`;
      animSel.appendChild(opt);
    });
  } else {
    animSec.classList.add('hidden');
  }

  renderMeshes(res.meshes);
  renderMaterials(res.boundMaterials);
}

function renderMeshes(meshes) {
  const list = $('mesh-list');
  list.innerHTML = '';
  meshes.forEach((m) => {
    const row = document.createElement('div');
    row.className = 'list-row';

    const main = document.createElement('div');
    main.className = 'list-row-main';
    main.innerHTML = `<div class="list-row-title" title="${m.name}">${m.name}</div>
      <div class="list-row-sub">${m.materialNames.slice(0, 2).map((n) => `<span class="tag">${n}</span>`).join('')}</div>`;

    const btn = document.createElement('button');
    btn.className = 'vis-btn';
    btn.textContent = '👁';
    btn.onclick = () => {
      const next = !m.visible;
      viewer.setMeshVisibility(m.uuid, next);
      btn.classList.toggle('off', !next);
    };

    row.append(main, btn);
    list.appendChild(row);
  });
}

function renderMaterials(records) {
  const list = $('mat-list');
  list.innerHTML = '';
  records.forEach((rec) => {
    const row = document.createElement('div');
    row.className = 'list-row';

    const tags = [];
    if (rec.diffuse) {
      if (rec.diffuse.missing) {
        tags.push(`<span class="tag amber" title="Missing: ${rec.diffuse.requested}">Missing: ${rec.diffuse.name}</span>`);
      } else {
        const label = rec.diffuse.name && rec.diffuse.name !== 'Texture' && rec.diffuse.name !== 'Bound'
          ? rec.diffuse.name
          : 'Diffuse';
        tags.push(`<span class="tag green" title="${rec.diffuse.requested || label}">${label}</span>`);
      }
    }
    if (rec.matcap) tags.push(`<span class="tag">${rec.matcap.mode}: ${rec.matcap.name}</span>`);
    if (rec.normal) tags.push('<span class="tag">Normal</span>');
    if (rec.alpha) tags.push(`<span class="tag amber">${rec.alpha.name || 'Alpha'}</span>`);
    if (rec.doubleSide) tags.push('<span class="tag">2-Side</span>');

    const main = document.createElement('div');
    main.className = 'list-row-main';
    main.innerHTML = `<div class="list-row-title" title="${rec.materialName}">${rec.materialName}</div>
      <div class="list-row-sub">${tags.join('') || '<span class="tag">Default</span>'}</div>`;

    row.appendChild(main);

    if (rec.param) {
      const btn = document.createElement('button');
      btn.className = 'vis-btn';
      btn.textContent = 'JSON';
      btn.onclick = () => {
        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(rec.param.raw, null, 2);
        openModal(`${rec.materialName}.txt`, pre, null, null);
      };
      row.appendChild(btn);
    }

    list.appendChild(row);
  });
}

function renderTextures(category) {
  const grid = $('tex-grid');
  grid.innerHTML = '';
  if (!currentBundle) return;

  const list = category === 'all'
    ? currentBundle.textures
    : currentBundle.textures.filter((t) => t.category === category);

  list.forEach((tex) => {
    const card = document.createElement('div');
    card.className = 'tex-card';
    const url = currentBundle.getBlobUrl(tex.path);

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = url;
    img.alt = tex.name;

    const meta = document.createElement('div');
    meta.className = 'tex-card-meta';
    meta.title = tex.path;
    meta.textContent = tex.name;

    card.append(img, meta);
    card.onclick = () => {
      const full = document.createElement('img');
      full.src = url;
      openModal(`${tex.name} (${formatBytes(tex.size)})`, full, url, tex.name);
    };
    grid.appendChild(card);
  });
}

function renderFiles(query) {
  const list = $('file-list');
  list.innerHTML = '';
  if (!currentBundle) return;

  const q = query.trim().toLowerCase();
  const entries = q
    ? currentBundle.allEntries.filter((e) => e.path.toLowerCase().includes(q))
    : currentBundle.allEntries;

  entries.slice(0, 200).forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'list-row';
    row.innerHTML = `<div class="list-row-main">
      <div class="list-row-title" title="${entry.path}">${entry.name}</div>
      <div class="list-row-sub"><span class="mono">${formatBytes(entry.size)}</span> · ${entry.path}</div>
    </div>`;

    const dl = document.createElement('button');
    dl.className = 'vis-btn';
    dl.textContent = '↓';
    dl.onclick = () => {
      const url = currentBundle.getBlobUrl(entry.path);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.name;
      a.click();
    };
    row.appendChild(dl);
    list.appendChild(row);
  });
}

function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${name}`));
}

// Event Listeners
$('btn-open').onclick = () => $('file-input').click();
$('btn-drop-pick').onclick = () => $('file-input').click();
$('file-input').onchange = (e) => {
  const file = e.target.files?.[0];
  if (file) handleFile(file);
  e.target.value = '';
};

$('model-select').onchange = (e) => loadModelByIndex(Number(e.target.value));

$('btn-load-url').onclick = async () => {
  const url = $('url-input').value.trim();
  if (!url) return;
  try {
    showLoader('Fetching archive from URL...', 15);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const name = url.split('/').pop().split('?')[0] || 'remote_model.zip';
    await handleFile(new File([blob], name));
  } catch (err) {
    hideLoader();
    alert(`URL 載入失敗 (請確認目標伺服器允許 CORS): ${err.message}`);
  }
};

// Drag & Drop anywhere
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  $('drag-mask').classList.remove('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) $('drag-mask').classList.add('hidden');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drag-mask').classList.add('hidden');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

// Shading modes
$('shading-group').onclick = (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  document.querySelectorAll('#shading-group .seg-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  const recs = viewer.setShadingMode(btn.dataset.mode);
  if (recs.length) renderMaterials(recs);
};

// Camera views
document.querySelectorAll('.cam-group .chip-btn').forEach((btn) => {
  btn.onclick = () => viewer.frameCamera(btn.dataset.view);
});

// Toggles
$('btn-rotate').onclick = (e) => {
  const active = e.currentTarget.classList.toggle('active');
  viewer.setAutoRotate(active);
};
$('btn-bones').onclick = (e) => {
  const active = e.currentTarget.classList.toggle('active');
  viewer.setShowSkeleton(active);
};
$('btn-grid').onclick = (e) => {
  const active = e.currentTarget.classList.toggle('active');
  viewer.setShowGrid(active);
};

// Reference render toggle
$('btn-render-ref').onclick = () => $('render-pip').classList.toggle('hidden');
$('pip-close').onclick = () => $('render-pip').classList.add('hidden');

// Screenshot
$('btn-screenshot').onclick = () => {
  const dataUrl = viewer.captureScreenshot(false);
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `${(currentBundle?.name || 'zipmesh').replace(/\.zip$/i, '')}_preview.png`;
  a.click();
};

// Inspector toggle & tabs
$('btn-toggle-panel').onclick = () => {
  $('inspector').classList.toggle('collapsed');
  setTimeout(() => viewer.resize(), 220);
};
document.querySelectorAll('.tab-btn').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

// Lighting, Exposure, Background
$('lighting-group').onclick = (e) => {
  const btn = e.target.closest('.chip-btn');
  if (!btn) return;
  document.querySelectorAll('#lighting-group .chip-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  viewer.setLightingPreset(btn.dataset.light);
};
$('exposure-slider').oninput = (e) => {
  const v = Number(e.target.value);
  $('exposure-val').textContent = v.toFixed(2);
  viewer.setExposure(v);
};
$('bg-group').onclick = (e) => {
  const btn = e.target.closest('.swatch-btn');
  if (!btn) return;
  document.querySelectorAll('#bg-group .swatch-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  document.body.className = btn.dataset.bg;
};

// Animation controls
$('anim-select').onchange = async (e) => {
  const val = e.target.value;
  if (!val) return;
  if (val.startsWith('vmd:')) {
    const m = currentBundle?.motions[Number(val.slice(4))];
    if (m) await viewer.playVmdMotion(m);
  } else if (val.startsWith('clip:')) {
    viewer.playAnimation(Number(val.slice(5)));
  }
};
$('btn-anim-play').onclick = () => {
  const playing = viewer.toggleAnimation();
  $('btn-anim-play').textContent = playing ? '⏸' : '▶';
};

// Texture filter & File search
$('tex-filters').onclick = (e) => {
  const btn = e.target.closest('.chip-btn');
  if (!btn) return;
  document.querySelectorAll('#tex-filters .chip-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  renderTextures(btn.dataset.cat);
};
$('file-search').oninput = (e) => renderFiles(e.target.value);

// Modal & Lang
$('modal-close').onclick = closeModal;
document.querySelector('.modal-backdrop').onclick = closeModal;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
  if (e.key === 'r' || e.key === 'R') viewer.frameCamera('front');
});

$('btn-lang').onclick = () => {
  lang = lang === 'zh' ? 'en' : 'zh';
  applyLang();
};

// Register PWA Service Worker with zero-cache update check & auto-refresh on new deploy
if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update().catch(() => {}))
    .catch(() => {});
}

// Auto-load ?url=... if provided
const params = new URLSearchParams(window.location.search);
if (params.get('url')) {
  $('url-input').value = params.get('url');
  $('btn-load-url').click();
}

applyLang();
