# ZipMesh — 3D Model ZIP Previewer

極速、純前端、零上傳的 3D 模型壓縮包預覽器（Web / PWA），專為 **PMX / PMD / VMD / FBX / DAE / GLB / GLTF / OBJ / STL** 模型包設計，並內建 **Unity / AssetStudio / HoYoverse（原神、崩鐵、絕區零等）** 材質與貼圖自動綁定引擎。

An ultra-fast, 100% client-side 3D model `.zip` archive previewer (Web / PWA) deployed on Cloudflare Pages, featuring automatic texture & Unity/AssetStudio `Parameters/*.txt` material binding.

## 核心特點 (Features)

- **極速本地解壓**：使用 `fflate` 進行非同步記憶體解壓，完全不需上傳至伺服器，零網路延遲、隱私安全。
- **多格式 3D 渲染**：自動識別壓縮包內的 `.pmx`、`.pmd`（含 `.vmd` 動作、`.tga` / `.bmp` / `.sph` / `.spa` 貼圖與 GBK/Shift-JIS 檔名解碼）、`.fbx`、`.dae`、`.glb`、`.gltf`、`.obj`（含 `.mtl`）、`.stl`，並優先選取載入最快的二進位格式（如 FBX 優先於 DAE），亦支援一鍵切換。
- **智慧材質自動綁定**：自動解析 `Parameters/*.txt`（Unity / AssetStudio 匯出的材質 JSON），精準配對 `_MainTex`（Diffuse）、`_BumpMap`（Normalmap）、`_CullMode`（雙面渲染）與透明遮罩（`_Diffuse_a.png`），並避免誤將發光/金屬遮罩套用為透明度。
- **多種著色與燈光模式**：內建 `Anime+`（二次元柔光）、`PBR`、`Clay`、`Normal`、`Wireframe` 著色模式，搭配多組攝影棚燈光、曝光調整與背景主題。
- **完整檢視工具**：
  - 網格部件（Mesh）獨立隱藏／顯示開關
  - 內建骨骼（SkeletonHelper）與動畫播放控制
  - 自動偵測壓縮包內的 `_Render.png` 參考圖並提供畫中畫（PiP）即時對比
  - 貼圖瀏覽器（依 Diffuse / Normal / Lightmap / Alpha / Ramp 分類）與單檔下載
  - 一鍵匯出 PNG 預覽截圖
- **PWA 離線安裝**：支援 Android / 桌面瀏覽器直接「加到主畫面」安裝為獨立應用程式，啟動極快。

## 本地開發 (Local Development)

```bash
npm install
npm run dev
```

## 建置與部署 (Build & Deploy)

```bash
npm run build
```

將 `dist/` 部署至 Cloudflare Pages 即可零設定上線。

## License

MIT License
