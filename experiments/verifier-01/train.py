#!/usr/bin/env python3
"""verifier-01 — uji kelayakan verifier tata letak kecil. Protokol: PROTOCOL.md.

Lokal (debug):
    python3 train.py --pages <dir|zip> [...] --out <dir> --quick
Kaggle (script kernel, tanpa argumen): berkas dicari di /kaggle/input.
"""
import argparse
import glob
import json
import os
import random
import sys
import time
import zipfile
from urllib.parse import urlsplit

import numpy as np

MAX_ELEMENTS = 4  # viewport
N_MAX = 256
VIEWPORTS = 4.0
PRIMARY_VIEWPORT = (1440.0, 900.0)  # himpunan utama = satu pipeline, satu viewport
JITTER = 0.6
ROLES_TEXT = (0, 1, 2)
EPS = 1e-9

FEATURE_NAMES = None  # diisi di features()


# ───────────────────────────── data ─────────────────────────────

def _read_json(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def iter_page_files(sources):
    for source in sources:
        if os.path.isfile(source) and source.endswith(".zip"):
            with zipfile.ZipFile(source) as archive:
                for name in archive.namelist():
                    if name.endswith(".json") and not name.endswith("manifest.json"):
                        with archive.open(name) as handle:
                            yield json.loads(handle.read().decode("utf-8")), f"{source}!{name}"
        elif os.path.isfile(source):
            yield _read_json(source), source
        else:
            for path in sorted(glob.glob(os.path.join(source, "**", "*.json"), recursive=True)):
                if os.path.basename(path) == "manifest.json":
                    continue
                yield _read_json(path), path


def domain_of(url, slug):
    if (url or "").startswith(("http://127.0.0.1", "http://localhost", "file:")):
        return "control:" + (slug or url)
    host = urlsplit(url).netloc.lower().split(":")[0]
    host = host[4:] if host.startswith("www.") else host
    parts = host.split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in {"co", "com", "org", "net", "gov", "ac", "edu"}:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def load_pages(sources):
    best = {}
    for page, path in iter_page_files(sources):
        url = page.get("url")
        if not url:
            continue
        current = best.get(url)
        if current is None or (bool(page.get("settled")), page.get("n", 0)) > (bool(current.get("settled")), current.get("n", 0)):
            page["_path"] = path
            best[url] = page
    curated, control = [], []
    for page in best.values():
        page["rows"] = np.asarray(page["elements"], dtype=np.float64).reshape(-1, 13)
        page["vw"], page["vh"] = float(page["viewport"][0]), float(page["viewport"][1])
        if page.get("label") == "control":
            page["slug"] = os.path.basename(urlsplit(page["url"]).path).rsplit(".", 1)[0] or page["slug"]
        page["domain"] = domain_of(page["url"], page.get("slug"))
        page["key"] = page.get("id") or page["domain"]
        (control if page.get("label") == "control" else curated).append(page)
    curated.sort(key=lambda page: page["url"])
    control.sort(key=lambda page: page["slug"])
    for page in curated + control:
        page["rows"] = window(page["rows"], page["vw"], page["vh"])
    return curated, control


def window(rows, vw, vh):
    rows = rows[rows[:, 1] < VIEWPORTS * vh]
    if len(rows) > N_MAX:
        area = rows[:, 2] * rows[:, 3]
        keep = np.argsort(-area, kind="stable")[:N_MAX]
        rows = rows[keep]
    order = np.lexsort((rows[:, 0], rows[:, 1]))
    return rows[order]


# ─────────────────────── operator perturbasi ───────────────────────

def text_mask(rows):
    return (((np.floor(rows[:, 11]).astype(int) & 2)) > 0) | np.isin(rows[:, 8], ROLES_TEXT)


def op_type_flatten(rows, vw, vh, rng, strong):
    out = rows.copy()
    mask = text_mask(rows)
    if mask.sum() < 2:
        return out
    median = float(np.median(rows[mask, 4]))
    alpha = float(rng.uniform(0.30, 0.55)) if strong else float(rng.uniform(0.70, 0.85))
    out[mask, 4] = median + (rows[mask, 4] - median) * alpha
    return out


def op_snap_grid(rows, vw, vh, rng, strong):
    out = rows.copy()
    grid = int(rng.choice([8, 12, 16])) if strong else 4
    out[:, :4] = np.round(rows[:, :4] / grid) * grid
    return out


def find_rows(rows, vw, width_tol=None):
    """Baris ≥3 elemen serupa (peran, tinggi ±12%, tumpang vertikal ≥50%, tak tumpang horizontal)."""
    used, groups = set(), []
    for role in (2, 3, 4):
        index = [i for i in range(len(rows)) if rows[i, 8] == role and i not in used]
        index.sort(key=lambda i: (rows[i, 1], rows[i, 0]))
        for i in index:
            if i in used:
                continue
            top, height = rows[i, 1], rows[i, 3]
            members = [j for j in index if j not in used
                       if abs(rows[j, 3] - height) <= 0.12 * height
                       and min(rows[j, 1] + rows[j, 3], top + height) - max(rows[j, 1], top) >= 0.5 * min(rows[j, 3], height)]
            if len(members) < 3:
                continue
            members.sort(key=lambda j: rows[j, 0])
            if any(rows[a, 0] + rows[a, 2] > rows[b, 0] + 0.02 * vw for a, b in zip(members, members[1:])):
                continue
            if width_tol is not None and np.ptp(rows[members, 2]) > width_tol:
                continue
            groups.append(members)
            used.update(members)
    return groups


def op_even_rows(rows, vw, vh, rng, strong):
    out = rows.copy()
    for members in find_rows(rows, vw):
        width = float(np.median(rows[members, 2]))
        if strong:
            gap = float(rng.choice([24, 32]))
        else:
            gaps = rows[members[1:], 0] - (rows[members[:-1], 0] + rows[members[:-1], 2])
            gap = float(np.median(gaps)) if len(gaps) else 24.0
        count = len(members)
        total = count * width + (count - 1) * gap
        if total > vw - 16:
            continue
        start = (vw - total) / 2
        for position, member in enumerate(members):
            out[member, 2] = width
            out[member, 0] = start + position * (width + gap)
    return out


def op_center(rows, vw, vh, rng, strong):
    out = rows.copy()
    for i in range(len(rows)):
        if rows[i, 2] >= 0.8 * vw or rows[i, 1] >= 2 * vh:
            continue
        if rows[i, 8] == 0 or (strong and rows[i, 8] == 1 and (int(rows[i, 11]) & 2)):
            out[i, 0] = (vw - rows[i, 2]) / 2
    return out


def op_vertical_rhythm(rows, vw, vh, rng, strong):
    out = rows.copy()
    unit = int(rng.choice([48, 64])) if strong else 24
    out[:, 1] = np.round(rows[:, 1] / unit) * unit
    return out


def op_uniform_height(rows, vw, vh, rng, strong):
    out = rows.copy()
    rho = 1.0 if strong else 0.5
    for role in (3, 4):
        mask = rows[:, 8] == role
        if mask.sum() < 2:
            continue
        out[mask, 3] = rows[mask, 3] + (float(np.median(rows[mask, 3])) - rows[mask, 3]) * rho
    return out


OPERATORS = [
    ("type_flatten", op_type_flatten),
    ("snap_grid", op_snap_grid),
    ("even_rows", op_even_rows),
    ("center_content", op_center),
    ("vertical_rhythm", op_vertical_rhythm),
    ("uniform_height", op_uniform_height),
]
OP_NAMES = [name for name, _ in OPERATORS]


def perturb(rows, vw, vh, rng, strong=True, exclude=(), single=None):
    names = [single] if single else [name for name in OP_NAMES if name not in exclude]
    if single is None:
        count = int(rng.integers(1, min(4, len(names)) + 1))
        chosen = list(rng.choice(len(names), size=count, replace=False))
    else:
        chosen = list(range(len(names)))[:1]
    out = rows
    for position in chosen:
        out = dict(OPERATORS)[names[position]](out, vw, vh, rng, strong)
    return out


def jitter(rows, rng):
    out = rows.copy()
    out[:, :4] = rows[:, :4] + rng.uniform(-JITTER, JITTER, size=(len(rows), 4))
    # pembulatan kisi bisa membuat kotak 0px; jitter jangan sampai membuatnya negatif
    out[:, 2:4] = np.maximum(out[:, 2:4], 1.0)
    return out


# ───────────────────────────── fitur ─────────────────────────────

def onehot(values, size):
    return [np.asarray(values == k, dtype=np.float64) for k in range(size)]


def features(rows, vw, vh):
    global FEATURE_NAMES
    x, y, w, h = rows[:, 0], rows[:, 1], rows[:, 2], rows[:, 3]
    columns = [
        ("center_x", (x + w / 2) / vw - 0.5),
        ("top_y", np.clip(y / vh, 0, VIEWPORTS)),
        ("width", w / vw),
        ("height", h / vh),
        ("log_aspect", np.clip(np.log((w + 1) / (h + 1)), -3, 3)),
        ("log_area", np.clip(np.log10(w * h / (vw * vh) + 1e-5), -5, 1)),
        ("log_font", np.clip(np.log2(rows[:, 4] / 16.0), -2, 3)),
        ("font_weight", (rows[:, 5] - 400) / 300),
        ("text_luminance", np.where(rows[:, 6] < 0, 0.5, rows[:, 6])),
        ("bg_luminance", np.where(rows[:, 7] < 0, 0.5, rows[:, 7])),
        ("has_text", (((np.floor(rows[:, 11]).astype(int) & 2)) > 0).astype(np.float64)),
        ("text_length", np.minimum(rows[:, 10], 400) / 100.0),
    ]
    for k, name in enumerate(["role_heading", "role_typography", "role_button", "role_card", "role_media", "role_container"]):
        columns.append((name, onehot(rows[:, 8].astype(int), 6)[k]))
    for k, name in enumerate(["tag_heading", "tag_media", "tag_interactive", "tag_other"]):
        columns.append((name, onehot(rows[:, 9].astype(int), 4)[k]))
    columns.append(("fixed_or_sticky", (((np.floor(rows[:, 11]).astype(int) & 1)) > 0).astype(np.float64)))
    columns.append(("depth", np.minimum(rows[:, 12], 12) / 12.0))
    FEATURE_NAMES = [name for name, _ in columns]
    return np.stack([column for _, column in columns], axis=1).astype(np.float32)


HAND_NAMES = None


def hand_features(rows, vw, vh):
    global HAND_NAMES
    text = text_mask(rows)
    fs = rows[text, 4]
    heads = rows[rows[:, 8] == 0, 4]
    body = rows[text & (rows[:, 8] != 0), 4]
    out = {}
    out["type_range"] = float(np.log2(fs.max() / fs.min())) if len(fs) > 1 else 0.0
    out["head_body_ratio"] = float(np.log2(heads.max() / np.median(body))) if len(heads) and len(body) else 0.0
    rounded = np.round(fs * 2) / 2
    _, counts = np.unique(rounded, return_counts=True)
    prob = counts / counts.sum()
    out["font_entropy"] = float(-(prob * np.log(prob)).sum() / np.log(len(prob))) if len(prob) > 1 else 0.0
    out["log_font_variety"] = float(np.log(len(prob)))
    out["heading_scale"] = float(np.log2(heads.max() / 16.0)) if len(heads) else 0.0
    ink = text | (rows[:, 9] == 1)
    visible = np.clip(np.clip(rows[:, 1] + rows[:, 3], 0, vh) - np.clip(rows[:, 1], 0, vh), 0, None) * rows[:, 2]
    out["log_density_fold"] = float(np.log(visible[ink].sum() / (vw * vh) + 1e-3))
    select = ink & (rows[:, 1] < 2 * vh)
    mass, center = rows[select, 2] * rows[select, 3], rows[select, 0] + rows[select, 2] / 2
    total = mass.sum()
    out["asymmetry"] = float(abs(mass[center < vw / 2].sum() - mass[center >= vw / 2].sum()) / total) if total > 0 else 0.0
    out["centered_mass"] = float(mass[np.abs(center - vw / 2) < 0.04 * vw].sum() / total) if total > 0 else 0.0
    cards = np.isin(rows[:, 8], (3, 4))
    in_row = set()
    for members in find_rows(rows, vw, width_tol=2.0):
        in_row.update(members)
    out["equal_row_fraction"] = float(sum(1 for i in np.flatnonzero(cards) if i in in_row) / cards.sum()) if cards.any() else 0.0
    blocks = rows[(rows[:, 8] == 0) | ((rows[:, 8] == 1) & text & (rows[:, 2] > 0.15 * vw))]
    order = np.argsort(blocks[:, 1], kind="stable")
    tops, bottoms = blocks[order, 1], blocks[order, 1] + blocks[order, 3]
    gaps = tops[1:] - np.maximum.accumulate(bottoms[:-1])
    gaps = gaps[gaps > 0]
    out["gap_cv"] = float(gaps.std() / gaps.mean()) if len(gaps) > 1 and gaps.mean() > 0 else 0.0
    out["log_median_gap"] = float(np.log(gaps.mean() / vh + 1e-3)) if len(gaps) else 0.0
    out["y_on_grid8"] = float((np.abs(rows[:, 1] / 8 - np.round(rows[:, 1] / 8)) * 8 <= 1.0).mean())
    card_heights = rows[cards, 3]
    out["card_height_cv"] = float(card_heights.std() / card_heights.mean()) if len(card_heights) > 1 and card_heights.mean() > 0 else 0.0
    HAND_NAMES = list(out.keys())
    return np.asarray([out[name] for name in HAND_NAMES], dtype=np.float64)


# ───────────────────────────── sampel ─────────────────────────────

def pad(samples):
    """Sample = (rows, label, vw, vh). Fitur dinormalkan dengan viewport sampelnya sendiri."""
    batch = np.zeros((len(samples), N_MAX, len(FEATURE_NAMES)), dtype=np.float32)
    mask = np.zeros((len(samples), N_MAX), dtype=bool)
    for i, (rows, _, vw, vh) in enumerate(samples):
        values = features(rows, vw, vh)
        batch[i, :len(values)] = values
        mask[i, :len(values)] = True
    return batch, mask


def samples_for(page, rng, negatives, strong=True, exclude=(), single=None, with_positive=True):
    """Daftar (rows, label, vw, vh). Negatif dibuat segar setiap dipanggil."""
    rows, vw, vh = page["rows"], page["vw"], page["vh"]
    out = []
    if with_positive:
        out.append((jitter(rows, rng), 1, vw, vh))
    for _ in range(negatives):
        out.append((jitter(perturb(rows, vw, vh, rng, strong, exclude, single), rng), 0, vw, vh))
    return out


def labels_of(samples):
    return [label for _, label, _, _ in samples]


# ───────────────────────────── model ─────────────────────────────

def build_model(dim, hidden):
    import torch
    from torch import nn

    class DeepSets(nn.Module):
        def __init__(self):
            super().__init__()
            self.phi = nn.Sequential(nn.Linear(dim, hidden), nn.GELU(), nn.Linear(hidden, hidden), nn.GELU(), nn.LayerNorm(hidden))
            narrow = max(8, hidden // 2)
            self.rho = nn.Sequential(nn.Linear(3 * hidden, hidden), nn.GELU(), nn.Dropout(0.1), nn.Linear(hidden, narrow), nn.GELU(), nn.Linear(narrow, 1))

        def forward(self, x, mask):
            valid = mask.unsqueeze(-1).float()
            z = self.phi(x)
            count = valid.sum(1).clamp(min=1)
            mean = (z * valid).sum(1) / count
            top = z.masked_fill(~mask.unsqueeze(-1), -1e4).max(1).values
            spread = (((z - mean.unsqueeze(1)) ** 2) * valid).sum(1) / count
            return self.rho(torch.cat([mean, top, spread.sqrt()], dim=1)).squeeze(1)

    return DeepSets()


def auc_score(labels, scores):
    from sklearn.metrics import roc_auc_score

    labels = np.asarray(labels)
    if len(np.unique(labels)) < 2:
        return float("nan")
    return float(roc_auc_score(labels, scores))


def train_deepsets(train_pages, val_pages, dim, hidden, seed, device, exclude=(), epochs=400, patience=60, log=None, model=None):
    import torch

    torch.manual_seed(seed)
    random.seed(seed)
    if model is None:
        model = build_model(dim, hidden)
    model = model.to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=1e-3, weight_decay=1e-4)
    loss_fn = torch.nn.BCEWithLogitsLoss()
    rng = np.random.default_rng([seed, 7])
    val_rng = np.random.default_rng([seed, 11])
    val_samples = []
    for page in val_pages:
        val_samples.extend(samples_for(page, val_rng, 16))
    val_labels = labels_of(val_samples)
    best_auc, best_state, stale = -1.0, None, 0
    for epoch in range(epochs):
        model.train()
        order = rng.permutation(len(train_pages))
        for start in range(0, len(order), 8):
            samples = []
            for index in order[start:start + 8]:
                samples.extend(samples_for(train_pages[index], rng, 4, exclude=exclude))
            batch, mask = pad(samples)
            optimizer.zero_grad()
            logits = model(torch.from_numpy(batch).to(device), torch.from_numpy(mask).to(device))
            loss = loss_fn(logits, torch.tensor(labels_of(samples), dtype=torch.float32, device=device))
            loss.backward()
            optimizer.step()
        model.eval()
        score = auc_score(val_labels, predict(model, val_samples, device))
        if score > best_auc + 1e-4:
            best_auc, stale = score, 0
            best_state = {key: value.detach().clone() for key, value in model.state_dict().items()}
        else:
            stale += 1
            if stale >= patience:
                break
        if log and epoch % 10 == 0:
            log(f"      epoch {epoch} val_auc={score:.3f}")
    if best_state is not None:
        model.load_state_dict(best_state)
    return model, best_auc


def predict(model, samples, device, batch=64):
    import torch

    model.eval()
    out = []
    with torch.no_grad():
        for start in range(0, len(samples), batch):
            features_batch, mask = pad(samples[start:start + batch])
            logits = model(torch.from_numpy(features_batch).to(device), torch.from_numpy(mask).to(device))
            out.extend(torch.sigmoid(logits).cpu().numpy().tolist())
    return np.asarray(out)


def gradient_sensitivity(model, samples, device, limit=96):
    import torch

    model.eval()
    batch, mask = pad(samples[:limit])
    x = torch.from_numpy(batch).to(device).requires_grad_(True)
    model(x, torch.from_numpy(mask).to(device)).sum().backward()
    grads = x.grad.abs().cpu().numpy()
    grads[~mask] = 0
    per_feature = grads.sum(axis=(0, 1)) / mask.sum()
    total = per_feature.sum() or 1.0
    return {name: float(value / total) for name, value in zip(FEATURE_NAMES, per_feature)}


# ─────────────────────── pembanding regresi logistik ───────────────────────

def fit_hand_baseline(train_pages, seed, exclude=()):
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler

    rng = np.random.default_rng([seed, 23])
    matrix, labels = [], []
    for page in train_pages:
        for rows, label, vw, vh in samples_for(page, rng, 16, exclude=exclude):
            matrix.append(hand_features(rows, vw, vh))
            labels.append(label)
    model = make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=5000, class_weight="balanced"))
    model.fit(np.asarray(matrix), np.asarray(labels))
    return model


def hand_predict(model, samples):
    return model.predict_proba(np.stack([hand_features(rows, vw, vh) for rows, _, vw, vh in samples]))[:, 1]


def evaluate(model, baseline, pages, seed_key, device, negatives=16, strong=True, single=None):
    """Uji pada halaman: 1 positif + N negatif per halaman. Mengembalikan metrik + sampelnya."""
    rng = np.random.default_rng(seed_key)
    samples = []
    for page in pages:
        samples.extend(samples_for(page, rng, negatives, strong=strong, single=single))
    labels = np.asarray(labels_of(samples))
    deep, hand = predict(model, samples, device), hand_predict(baseline, samples)
    positive = labels == 1
    return {
        "samples": samples,
        "deepsets": {"auc": auc_score(labels, deep), "acc": float(((deep >= 0.5) == labels).mean()),
                     "mean_curated": float(deep[positive].mean()), "mean_negative": float(deep[~positive].mean())},
        "hand": {"auc": auc_score(labels, hand), "acc": float(((hand >= 0.5) == labels).mean()),
                 "mean_curated": float(hand[positive].mean()), "mean_negative": float(hand[~positive].mean())},
    }


def split_fold(pages, seed, folds, fold):
    """Latih / validasi / uji, semuanya terpisah menurut domain."""
    test_index = make_folds(pages, folds, seed)[fold]
    train_index = [i for i in range(len(pages)) if i not in set(test_index)]
    val_split = make_folds([pages[i] for i in train_index], 7, seed + 100 + fold)
    val_pages = [pages[train_index[p]] for p in set(val_split[0])]
    val_set = {id(page) for page in val_pages}
    train_pages = [pages[i] for i in train_index if id(pages[i]) not in val_set]
    return train_pages, val_pages, [pages[i] for i in test_index]


def hand_coefficients(model):
    scaler, regression = model.named_steps["standardscaler"], model.named_steps["logisticregression"]
    return dict(zip(HAND_NAMES, (scaler.scale_ * regression.coef_[0]).tolist()))


# ───────────────────────────── evaluasi ─────────────────────────────

def make_folds(pages, folds, seed):
    domains = sorted({page["domain"] for page in pages})
    rng = np.random.default_rng([seed, 3])
    order = rng.permutation(len(domains))
    buckets = [[] for _ in range(folds)]
    for position, index in enumerate(order):
        buckets[position % folds].append(domains[index])
    split = []
    for bucket in buckets:
        members = set(bucket)
        split.append([i for i, page in enumerate(pages) if page["domain"] in members])
    return split


def auc_or_nan(labels, scores):
    return auc_score(labels, scores)


def summarize(values):
    values = np.asarray([value for value in values if value == value], dtype=np.float64)
    return {"mean": float(values.mean()) if len(values) else None, "std": float(values.std()) if len(values) else None, "n": int(len(values))}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pages", nargs="*", default=None)
    parser.add_argument("--out", default=None)
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--seeds", type=int, nargs="*", default=[0, 1, 2])
    parser.add_argument("--hidden", type=int, nargs="*", default=[64, 128, 256])
    parser.add_argument("--looo", type=int, default=1)
    parser.add_argument("--epochs", type=int, default=400)
    args = parser.parse_args()
    if args.quick:
        args.folds, args.seeds, args.hidden, args.epochs = 3, [0], [64], 40
        args.looo = 1
    args.out = args.out or ("/kaggle/working/out" if os.path.isdir("/kaggle/working") else "out")
    sources = args.pages
    if not sources:
        sources = sorted(glob.glob("/kaggle/input/**/pages.zip", recursive=True)) or sorted(glob.glob("/kaggle/input"))
    os.makedirs(args.out, exist_ok=True)
    started = time.time()
    log_lines = []

    def log(message):
        print(message, flush=True)
        log_lines.append(message)

    import torch

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    curated, control = load_pages(sources)
    features(curated[0]["rows"], curated[0]["vw"], curated[0]["vh"])
    hand_features(curated[0]["rows"], curated[0]["vw"], curated[0]["vh"])
    log(f"perangkat: {device} {torch.cuda.get_device_name(0) if device.type == 'cuda' else ''}")
    log(f"halaman kurasi: {len(curated)} | domain: {len({p['domain'] for p in curated})} | kontrol: {len(control)}")
    groups = {}
    for page in curated:
        groups.setdefault(page["domain"], []).append(page["slug"])
    multi = {key: value for key, value in groups.items() if len(value) > 1}
    log(f"domain dengan >1 halaman: {multi}")

    primary = [page for page in curated if page["settled"] and (page["vw"], page["vh"]) == PRIMARY_VIEWPORT]
    primary_ids = {id(page) for page in primary}
    transfer = [page for page in curated if id(page) not in primary_ids]
    viewports = {}
    for page in curated:
        key = f"{page['vw']:.0f}x{page['vh']:.0f}"
        viewports[key] = viewports.get(key, 0) + 1
    log(f"himpunan utama (settle + 1440x900): {len(primary)} halaman, {len({p['domain'] for p in primary})} domain | uji perpindahan: {len(transfer)} halaman")
    log(f"viewport: {viewports}")
    dim = len(FEATURE_NAMES)
    results = {"device": str(device), "gpu": torch.cuda.get_device_name(0) if device.type == "cuda" else None,
               "torch": torch.__version__, "n_curated": len(curated), "n_primary": len(primary), "n_transfer": len(transfer),
               "viewports": viewports, "n_control": len(control),
               "n_domains": len(groups), "multi_page_domains": multi, "feature_names": FEATURE_NAMES,
               "hand_names": HAND_NAMES, "window_elements": [int(len(p["rows"])) for p in curated],
               "control_elements": {p["slug"]: int(len(p["rows"])) for p in control}, "sizes": {}}

    # ── CV utama per ukuran (himpunan utama saja) ──
    main_hidden = 128 if 128 in args.hidden else args.hidden[len(args.hidden) // 2]
    control_scores = {}
    for hidden in args.hidden:
        rows_result = {"params": int(sum(p.numel() for p in build_model(dim, hidden).parameters())), "folds": []}
        for seed in args.seeds:
            for fold in range(args.folds):
                train_pages, val_pages, test_pages = split_fold(primary, seed, args.folds, fold)
                model, val_auc = train_deepsets(train_pages, val_pages, dim, hidden, seed * 1000 + fold, device, epochs=args.epochs)
                baseline = fit_hand_baseline(train_pages, seed)
                strong = evaluate(model, baseline, test_pages, [seed, fold, 99], device)
                mild = evaluate(model, baseline, test_pages, [seed, fold, 98], device, strong=False)
                entry = {
                    "seed": seed, "fold": fold, "n_train": len(train_pages), "n_val": len(val_pages), "n_test": len(test_pages),
                    "val_auc": val_auc, "mix_strong": {"deepsets": strong["deepsets"], "hand": strong["hand"]},
                    "mix_mild": {"deepsets": mild["deepsets"], "hand": mild["hand"]}, "hand_coef": hand_coefficients(baseline),
                }
                if hidden == main_hidden:
                    moved = evaluate(model, baseline, transfer, [seed, fold, 97], device)
                    entry["transfer"] = {"deepsets": moved["deepsets"], "hand": moved["hand"]}
                    entry["sensitivity"] = gradient_sensitivity(model, strong["samples"], device)
                    ctrl = predict(model, [(page["rows"], 1, page["vw"], page["vh"]) for page in control], device)
                    for page, value in zip(control, ctrl):
                        control_scores.setdefault(page["slug"], []).append(float(value))
                rows_result["folds"].append(entry)
                d, h, t = strong["deepsets"], strong["hand"], entry.get("transfer")
                log(f"  hidden={hidden} seed={seed} fold={fold} n_test={len(test_pages)} | deepsets AUC={d['auc']:.3f} acc={d['acc']:.3f}"
                    f"{' transfer=' + format(t['deepsets']['auc'], '.3f') if t else ''} | hand AUC={h['auc']:.3f}")
        def collect(group, model_name, field):
            return summarize([fold[group][model_name][field] for fold in rows_result["folds"] if group in fold])
        rows_result["summary"] = {
            group: {model_name: {field: collect(group, model_name, field) for field in ("auc", "acc", "mean_curated", "mean_negative")}
                    for model_name in ("deepsets", "hand")}
            for group in ("mix_strong", "mix_mild", "transfer")
        }
        sens = [fold["sensitivity"] for fold in rows_result["folds"] if "sensitivity" in fold]
        if sens:
            rows_result["summary"]["sensitivity"] = {name: float(np.mean([item[name] for item in sens])) for name in FEATURE_NAMES}
            coefs = [fold["hand_coef"] for fold in rows_result["folds"]]
            rows_result["summary"]["hand_coef"] = {name: float(np.mean([c[name] for c in coefs])) for name in HAND_NAMES}
        results["sizes"][str(hidden)] = rows_result

    # ── leave-one-operator-out (model utama): latih tanpa operator k, uji pada negatif tunggal-k ──
    if args.looo:
        looo = {}
        for seed in args.seeds:
            for fold in range(args.folds):
                train_pages, val_pages, test_pages = split_fold(primary, seed, args.folds, fold)
                for name in OP_NAMES:
                    model, _ = train_deepsets(train_pages, val_pages, dim, main_hidden, seed * 1000 + fold, device, exclude=(name,), epochs=args.epochs)
                    baseline = fit_hand_baseline(train_pages, seed, exclude=(name,))
                    result = evaluate(model, baseline, test_pages, [seed, fold, 555, OP_NAMES.index(name)], device, negatives=4, single=name)
                    looo.setdefault(name, {"deepsets": [], "hand": [], "coef": []})
                    looo[name]["coef"].append(hand_coefficients(baseline))
                    looo[name]["deepsets"].append(result["deepsets"]["auc"])
                    looo[name]["hand"].append(result["hand"]["auc"])
                    log(f"  looo {name:16s} seed={seed} fold={fold} | deepsets AUC={result['deepsets']['auc']:.3f} | hand AUC={result['hand']['auc']:.3f}")
        results["looo"] = {name: {"deepsets": summarize(values["deepsets"]), "hand": summarize(values["hand"]),
                                  "hand_coef": {feature: float(np.mean([c[feature] for c in values["coef"]])) for feature in HAND_NAMES}}
                          for name, values in looo.items()}
        results["looo_hidden"] = main_hidden

    results["control_scores"] = {slug: summarize(values) for slug, values in control_scores.items()}
    results["elapsed_s"] = round(time.time() - started, 1)
    results["args"] = {key: (value if not isinstance(value, list) else list(value)) for key, value in vars(args).items()}
    with open(os.path.join(args.out, "results.json"), "w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=1, default=float)
    report = render_report(results)
    with open(os.path.join(args.out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write(report)
    log("\n" + report)


def render_report(results):
    lines = ["# verifier-01 — hasil", "", f"Perangkat: {results['device']} {results.get('gpu') or ''} · torch {results['torch']} · {results['elapsed_s']} s", "",
             f"Halaman kurasi: {results['n_curated']} ({results['n_domains']} domain) · himpunan utama: {results['n_primary']} · uji perpindahan: {results['n_transfer']} ({results['viewports']}) · kontrol generik: {len(results['control_elements'])}", ""]
    main_hidden = "128" if "128" in results["sizes"] else sorted(results["sizes"], key=int)[len(results["sizes"]) // 2]
    main = results["sizes"][main_hidden]["summary"]
    fmt = lambda s: f"{s['mean']:.3f} ± {s['std']:.3f}" if s and s["mean"] is not None else "n/a"
    lines += ["## CV utama (lipatan menurut domain, halaman uji tak terlihat)", "",
              "| hidden | parameter | DeepSets AUC kuat | akurasi | AUC ringan | Metrik tesis AUC kuat | akurasi | AUC ringan | AUC perpindahan (DeepSets / metrik tesis) |", "|---|---|---|---|---|---|---|---|---|"]
    for hidden, size in sorted(results["sizes"].items(), key=lambda kv: int(kv[0])):
        s, h, t = size["summary"]["mix_strong"]["deepsets"], size["summary"]["mix_strong"]["hand"], size["summary"]["transfer"]
        moved = f"{fmt(t['deepsets']['auc'])} / {fmt(t['hand']['auc'])}" if t["deepsets"]["auc"]["n"] else "—"
        lines.append(f"| {hidden} | {size['params']:,} | {fmt(s['auc'])} | {fmt(s['acc'])} | {fmt(size['summary']['mix_mild']['deepsets']['auc'])} | {fmt(h['auc'])} | {fmt(h['acc'])} | {fmt(size['summary']['mix_mild']['hand']['auc'])} | {moved} |")
    lines += ["", f"Model utama (hidden {main_hidden}): skor rata-rata kurasi = {fmt(main['mix_strong']['deepsets']['mean_curated'])}, negatif kuat = {fmt(main['mix_strong']['deepsets']['mean_negative'])}.", ""]
    if "looo" in results:
        lines += ["## Leave-one-operator-out (latih tanpa operator, uji pada operator itu)", "", "| operator | DeepSets AUC | Metrik tesis AUC |", "|---|---|---|"]
        for name, values in results["looo"].items():
            lines.append(f"| {name} | {fmt(values['deepsets'])} | {fmt(values['hand'])} |")
        lines.append("")
    lines += ["## Kontrol generik (tak pernah dilatih): skor 'kurasi'", "", "| halaman | elemen | skor |", "|---|---|---|"]
    for slug, values in results.get("control_scores", {}).items():
        lines.append(f"| {slug} | {results['control_elements'].get(slug, '?')} | {fmt(values)} |")
    lines.append("")
    sens = main.get("sensitivity") or {}
    if sens:
        lines += ["## Kotak putih", "", "Sensitivitas DeepSets (|∂skor/∂fitur|, dinormalkan):", ""]
        lines += [f"- {name}: {value:.3f}" for name, value in sorted(sens.items(), key=lambda kv: -kv[1])]
        lines += ["", "Koefisien terstandar regresi logistik:", ""]
        lines += [f"- {name}: {value:+.2f}" for name, value in sorted(main["hand_coef"].items(), key=lambda kv: -abs(kv[1]))]
        lines.append("")
    return "\n".join(lines)


if __name__ == "__main__":
    main()
