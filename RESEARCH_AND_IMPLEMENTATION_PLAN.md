# Cetak Biru & Rencana Riset: Spatiotemporal UI Generation (ST-DIR & Playwright Probe)

Dokumen ini mendokumentasikan perencanaan arsitektur, metodologi teoretis, dan spesifikasi rekayasa untuk riset pembuatan antarmuka web modern (*Frontend/UI Generation*) berbasis AI dengan pendekatan **Neurosymbolic Synthesis**, instrumen sensor **Playwright/CDP**, dan **Spatiotemporal Declarative Intermediate Representation (ST-DIR v2)**.

---

## 1. Landasan Teoretis & Audit Empiris

### 1.1 Masalah Utama: Kesenjangan Visual-DOM (The Visual-DOM Gap)
Upaya generasi kode antarmuka web modern (landing page padat, dashboard dinamis, animasi berbasis scroll) oleh LLM/VLM saat ini menghadapi kegagalan mendasar yang diuraikan oleh tesis **Blender-VideoBench (BVB, 2026)**:
$$\text{Perceptual Alignment (Looking Right)} \not\Rightarrow \text{Spatiotemporal Fact Retention (Being Right)}$$

* **Looking Right (Persepsi Statis):** Tangkapan layar pada resolusi $1440 \times 900$ tampak identik secara visual ($<0.5\%$ pixel diff), tetapi menggunakan margin manual (`mt-[163px]`) atau posisi absolut yang rapuh.
* **Being Right (Fakta Spatiotemporal):**
  $$\text{ST-FR} = \alpha \cdot \text{Invariance}(\Delta W, \Delta H) + \beta \cdot \text{Kinematics}(s) + \gamma \cdot \text{Mechanism}(\mathbf{G}_{\text{DOM}})$$
  Saat viewport diubah ($1440 \to 1024 \to 390\text{px}$) atau discroll kontinu $s \in [0, 1]$, tata letak mengalami *text clipping*, *layout thrashing*, dan patahan fase animasi.

### 1.2 Audit Temuan Empiris Kritis (Lessons Learned from Prior Experiments)
Berdasarkan investigasi empiris mendalam pada repo ground truth, ditemukan fakta-fakta penting yang harus dipatuhi sistem:
1. **Kinetic Parsimony ≠ Kinetic Absence (F148, F221):** Situs web papan atas (*Awwwards*) tidak hanya memakai paralaks tunggal; mereka menggunakan multi-ratio parallax (hingga 6 rasio, termasuk kecepatan negatif $\{-2.64, -0.52, 0, 0.20, 0.88, 1.01\}$) dan rotasi halus. Elemen tampak diam saat $scrollY = 0$ karena berada dalam kondisi *identity transform*.
2. **Ancestor Affine Composition (F138, F148):** Pustaka modern (GSAP, Framer Motion) menerapkan animasi fade dan scale pada kontainer pembungkus (*ancestor wrapper*), bukan pada elemen daun (*leaf node*). Sensor harus menghitung perkalian affine kumulatif:
   $$\mathbf{M}_{\text{eff}}(e) = \prod_{a \in \text{Ancestors}(e)} \mathbf{M}(a), \quad \text{effOp}(e) = \prod_{a \in \text{Ancestors}(e)} \operatorname{opacity}(a)$$
3. **Coordinate Namespace Isolation (F38 Bug #1):** Menyatukan `{ y, ...rect }` menyebabkan `rect.y` (koordinat viewport) menimpa `y` (posisi scroll), merusak frame koordinat trajektori. Struktur data wajib memisahkan `scrollContext` dari `geometry`.
4. **Replicate Guard Gatekeeper (F219, F222):** Beberapa situs memiliki *unquenched preloader/loading wall* animasi. Setiap perekaman harus divalidasi dengan dua kali tangkapan independen ($Rep_1, Rep_2$):
   $$\Delta_{\text{rep}} \le 0.04523$$
   Jika melebihi ambang batas ini, situs ditolak karena mengandung *non-deterministic time loop*.
5. **Epistemological Limit of Visual Diff Loops (F28, F30):** Putaran umpan balik visual (*visual diff loop*) tidak mampu mendeteksi mekanisme layout tersembunyi (misal: `<br>` yang menyembunyikan lebar kontainer asli). Diperlukan **Structural Audit** langsung pada AST.
6. **Typographic Scale Range ($M_4 \ge 10.0\times$) & Asymmetry ($M_5$) (F260, F261):** Situs referensi manusia memiliki rasio skala tipografi $\ge 10.0\times$ (hingga $40.8\times$), sedangkan AI generik selalu runtuh pada "house UI syndrome" (rentang sempit $3.81\times$ dengan layout kartu 50/50 yang membosankan).

---

## 2. Arsitektur Sistem Menyeluruh

```
[Target URL / Website Referensi]
               │
               ▼
   [1. Playwright / CDP Sensory Probe]
       ├── Dual-Clock Decoupling (Freeze rAF, Quench Canvas/Video)
       ├── Replicate Guard (Δrep <= 0.04523)
       ├── Virtual Scroll Interception (Lenis / ScrollSmoother Direct Driver)
       ├── Dense Kinematic Scrubbing (Δy = 25px)
       ├── Ancestor Affine & Opacity Chain Product
       ├── Pin-Probe & Binding-Width Flood Probe
       └── Semantic DOM Pruning (120k -> 2.5k token SSL-Graph)
               │
               ▼
   [2. Pruned Spatiotemporal Snapshot]
               │
               ▼
   [3. Neurosymbolic Reasoning / Grammar-Constrained Decoder]
               │
               ▼
   [4. Recursive ST-DIR v2 (web-spec.v2.json)]
       ├── Theme & Typographic Scale Range (M4 >= 10.0x)
       ├── Recursive AST Nodes (Container Query @container Aware)
       └── Continuous Motion Timelines (Normalized Progress s ∈ [0, 1])
               │
               ▼
   [5. Deterministic Lowering Compiler]
       ├── React 19 JSX Synthesis
       ├── Fluid clamp() & Tailwind Utility Resolver
       └── GSAP 3 ScrollTrigger Optimizer (GPU Compositing Layer Only)
               │
               ▼
[Production Code: React + Tailwind + GSAP]
               │
               ▼
   [6. Closed-Loop Multi-Axis Evaluator]
       ├── KTF_win (Windowed Kinetic Timing Fidelity)
       ├── KVF (Kinetic Value Fidelity across trajectory)
       ├── RCI (Responsive Constraint Invariance via Multi-Viewport Probe)
       └── TCA (Typographic Scale & Asymmetry Metric)
```

---

## 3. Spesifikasi Skema ST-DIR v2 (`web-spec.v2.json`)

Format kontrak data antara LLM dan Kompiler bersifat rekursif dan *type-safe*:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "OpenCodeSpatiotemporalWebSpecV2",
  "type": "object",
  "required": ["version", "theme", "root", "kinetics"],
  "properties": {
    "version": { "type": "string", "enum": ["2.0"] },
    "theme": {
      "type": "object",
      "required": ["colors", "typography", "scaleRange"],
      "properties": {
        "colors": {
          "type": "object",
          "required": ["ground", "ink", "accent"],
          "properties": {
            "ground": { "type": "string" },
            "ink": { "type": "string" },
            "accent": { "type": "string" }
          }
        },
        "typography": {
          "type": "object",
          "required": ["displayFamily", "bodyFamily", "typeScale"],
          "properties": {
            "displayFamily": { "type": "string" },
            "bodyFamily": { "type": "string" },
            "typeScale": { "type": "array", "items": { "type": "number" } }
          }
        },
        "scaleRange": { "type": "number", "minimum": 10.0 }
      }
    },
    "root": { "$ref": "#/definitions/ASTNode" },
    "kinetics": {
      "type": "array",
      "items": { "$ref": "#/definitions/ScrollTimeline" }
    }
  },
  "definitions": {
    "ASTNode": {
      "type": "object",
      "required": ["id", "kind", "role"],
      "properties": {
        "id": { "type": "string" },
        "kind": { "type": "string", "enum": ["container", "leaf"] },
        "role": { "type": "string", "enum": ["section", "grid", "hero", "card", "text", "media", "button"] },
        "layout": {
          "type": "object",
          "properties": {
            "display": { "type": "string", "enum": ["flex", "grid", "flow"] },
            "direction": { "type": "string", "enum": ["row", "col"] },
            "columns": { "type": "string" },
            "gap": { "type": "string" },
            "align": { "type": "string", "enum": ["start", "center", "end", "stretch"] },
            "justify": { "type": "string", "enum": ["start", "center", "end", "between", "around"] }
          }
        },
        "sizing": {
          "type": "object",
          "properties": {
            "width": { "type": "string" },
            "maxWidth": { "type": "string" },
            "minHeight": { "type": "string" },
            "containerType": { "type": "string", "enum": ["inline-size", "normal"] }
          }
        },
        "typography": {
          "type": "object",
          "properties": {
            "fontRole": { "type": "string", "enum": ["display", "body", "mono"] },
            "fluidClamp": { "type": "string" },
            "fontWeight": { "type": "number" },
            "lineHeight": { "type": "number" }
          }
        },
        "content": { "type": "string" },
        "children": {
          "type": "array",
          "items": { "$ref": "#/definitions/ASTNode" }
        }
      }
    },
    "ScrollTimeline": {
      "type": "object",
      "required": ["id", "triggerId", "start", "end", "tracks"],
      "properties": {
        "id": { "type": "string" },
        "triggerId": { "type": "string" },
        "start": { "type": "string" },
        "end": { "type": "string" },
        "pin": { "type": "boolean" },
        "anticipatePin": { "type": "number" },
        "scrub": { "type": ["boolean", "number"] },
        "tracks": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["targetId", "property", "pivots"],
            "properties": {
              "targetId": { "type": "string" },
              "property": { "type": "string", "enum": ["translateY", "translateX", "scale", "opacity", "rotate"] },
              "pivots": {
                "type": "array",
                "items": {
                  "type": "object",
                  "required": ["progress", "value"],
                  "properties": {
                    "progress": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "value": { "type": ["number", "string"] },
                    "ease": { "type": "string" }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
```

---

## 4. Formula Metrik Evaluasi Spatiotemporal

Untuk mengukur apakah kode hasil generasi benar secara visual dan kinematis:

### 4.1 Windowed Kinetic Timing Fidelity ($KTF_{\text{win}}$)
Menghindari *false failure floor* dengan membatasi pencarian titik temu (*first-reach*) pada jendela lokal $\pm W = \max(200\text{px}, \Delta y)$ di sekitar pivot referensi:
$$KTF_{\text{win}} = \frac{1}{N_{\text{pivots}}} \sum_{i=1}^{N_{\text{pivots}}} \mathbb{I}\left( \min_{|y - y_{\text{ref}, i}| \le W} |V_{\text{cand}}(y) - V_{\text{ref}, i}| \le \tau_{\text{val}} \quad \land \quad |y_{\text{reach}} - y_{\text{ref}, i}| \le \tau_{\text{scroll}} \right)$$
*Toleransi standar:* $\tau_{\text{scroll}} = 60\text{px}$, $\tau_{\text{opacity}} = 0.08$, $\tau_{\text{pos}} = 14\text{px}$, $\tau_{\text{scale}} = 0.04$.

### 4.2 Kinetic Value Fidelity ($KVF$)
Mengukur kesesuaian nilai transformasi pada seluruh trajektori scroll padat ($\Delta y = 25\text{px}$):
$$KVF = \frac{1}{N_{\text{samples}}} \sum_{k=1}^{N_{\text{samples}}} \mathbb{I}\left( \left\| \mathbf{V}_{\text{cand}}(y_k) - \mathbf{V}_{\text{ref}}(y_k) \right\|_\infty \le \tau_{\text{val}} \right)$$

### 4.3 Responsive Constraint Invariance ($RCI$)
Diuji menggunakan multi-viewport sweep ($H \in \{700, 900, 1100\}\text{px}$) dan text-flood probe:
$$RCI = 1 - \frac{N_{\text{overflow}} + N_{\text{cliff\_flips}}}{N_{\text{tested\_nodes}}}$$

### 4.4 Typographic Scale & Composition Alignment ($TCA$)
$$TCA = \mathbb{I}\left( \frac{\max(\text{typeScale})}{\min(\text{typeScale})} \ge 10.0 \right) \times \mathbb{I}\left( \text{Asymmetry}_{\text{split}} \ge 0.038 \right)$$

---

## 5. Roadmap Implementasi 4 Fase

| Fase | Durasi | Target Utama | Indikator Keberhasilan |
|---|---|---|---|
| **Fase 1** | Minggu 1–2 | Playwright Sensory Probe, Pruning DOM ke SSL-Graph (~2.5k tok), Ancestor Affine Composer, Replicate Guard. | Trace JSON stabil ($\Delta_{\text{rep}} \le 0.04523$) dan ekstraksi multi-ratio parallax terekam tanpa tabrakan namespace. |
| **Fase 2** | Minggu 3–4 | Formalisasi skema ST-DIR v2 rekursif, grammar-constrained decoding LLM (Outlines/JSON Schema). | LLM menghasilkan ST-DIR v2 100% valid secara sintaksis dan memiliki $M_4 \ge 10.0\times$. |
| **Fase 3** | Minggu 5–6 | Deterministic Lowering Compiler ke React 19 + Tailwind + GSAP 3 (GPU compositing only, fluid clamp, container queries). | Kode ter-render di browser tanpa layout thrashing (60 FPS stabil) dan tanpa salah ketik tag JSX. |
| **Fase 4** | Minggu 7–8 | Eksekusi benchmark pada 93 situs nominasi Awwwards, pengujian $KTF_{\text{win}}$, $KVF$, $RCI$, dan $TCA$. Penulisan paper ilmiah. | Paper siap submit ke konferensi bereputasi (UIST/CHI/CVPR). |
