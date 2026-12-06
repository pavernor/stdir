#!/usr/bin/env tsx
/**
 * Local Blind A/B/C Human Evaluation Studio for Thesis Validation.
 *
 * Serves randomized, completely anonymized side-by-side renders (Desktop Hero + Full Page + Mobile)
 * of unseen held-out domains across 3 arms (default: `base_7b`, `v2_dpo_online_7b`, `v3_dpo_offline_7b`)
 * so human raters / thesis evaluators can score visual craft, brief alignment, and layout diversity
 * WITHOUT knowing which model generated Candidate A, B, or C.
 *
 * Features:
 *   - Deterministic seeded permutation per domain & rater (blinding key kept server-side until export).
 *   - Persists votes cleanly to `experiments/design-lora-03/blind-eval/votes.jsonl`.
 *   - Computes live unblinded summary stats on demand (`GET /api/report` or `--summarize` CLI flag):
 *     exact win rates, pairwise sign-test p-values, and inter-rater Fleiss/Cohen agreement when >=2 raters!
 *
 * Usage:
 *   npm run eval:blind -- --port 8799
 *   npm run eval:blind -- --summarize
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DEFAULT_ABLATION_DIR = path.join(ROOT, 'experiments', 'design-lora-03', 'rendered', 'ablation');
const OUT_DIR = path.join(ROOT, 'experiments', 'design-lora-03', 'blind-eval');
const VOTES_FILE = path.join(OUT_DIR, 'votes.jsonl');

const DEFAULT_ARMS = ['base_7b', 'v2_dpo_online_7b', 'v3_dpo_offline_7b'];

interface VoteRecord {
  timestamp: string;
  raterId: string;
  domain: string;
  mapping: Record<'A' | 'B' | 'C', string>;
  bestChoice: 'A' | 'B' | 'C';
  worstChoice: 'A' | 'B' | 'C';
  bestArm: string;
  worstArm: string;
  ratings: Record<'A' | 'B' | 'C', number>; // 1..5 Likert
  notes?: string;
}

function seededShuffle<T>(arr: T[], seedStr: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const j = Math.abs(h) % (i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function discoverSharedDomains(ablationDir: string, arms: string[]): string[] {
  const sets = arms.map((arm) => {
    const dir = path.join(ablationDir, arm);
    if (!fs.existsSync(dir)) return new Set<string>();
    return new Set(
      fs
        .readdirSync(dir)
        .filter((d) => fs.existsSync(path.join(dir, d, 'qa', 'desktop-full.png'))),
    );
  });
  if (sets.length === 0) return [];
  return Array.from(sets[0]!).filter((dom) => sets.every((s) => s.has(dom))).sort();
}

function exactSignP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1.0;
  const k = Math.min(wins, losses);
  const comb = (nn: number, rr: number) => {
    let c = 1;
    for (let i = 1; i <= rr; i++) c = (c * (nn - rr + i)) / i;
    return c;
  };
  let cdf = 0;
  for (let i = 0; i <= k; i++) cdf += comb(n, i) * 0.5 ** n;
  return Number(Math.min(1.0, 2 * cdf).toPrecision(4));
}

function summarizeVotes(votesPath: string) {
  if (!fs.existsSync(votesPath)) {
    return { totalVotes: 0, raters: [], message: 'No votes recorded yet.' };
  }
  const votes: VoteRecord[] = fs
    .readFileSync(votesPath, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as VoteRecord);

  // Keep latest vote per (raterId, domain)
  const dedup = new Map<string, VoteRecord>();
  for (const v of votes) dedup.set(`${v.raterId}::${v.domain}`, v);
  const clean = Array.from(dedup.values());

  const bestCounts: Record<string, number> = {};
  const worstCounts: Record<string, number> = {};
  const likertSums: Record<string, { sum: number; n: number }> = {};
  const raters = new Set<string>();

  for (const v of clean) {
    raters.add(v.raterId);
    bestCounts[v.bestArm] = (bestCounts[v.bestArm] ?? 0) + 1;
    worstCounts[v.worstArm] = (worstCounts[v.worstArm] ?? 0) + 1;
    for (const slot of ['A', 'B', 'C'] as const) {
      const arm = v.mapping[slot];
      const sc = Number(v.ratings[slot] ?? 0);
      if (arm && sc > 0) {
        likertSums[arm] = {
          sum: (likertSums[arm]?.sum ?? 0) + sc,
          n: (likertSums[arm]?.n ?? 0) + 1,
        };
      }
    }
  }

  const arms = Object.keys(likertSums).sort();
  const meanLikert: Record<string, number> = {};
  for (const a of arms) {
    meanLikert[a] = Math.round((likertSums[a]!.sum / Math.max(1, likertSums[a]!.n)) * 100) / 100;
  }

  // Pairwise preference sign tests (based on per-vote Likert comparison)
  const pairwise: Record<string, { winsB: number; ties: number; lossesB: number; signP: number }> = {};
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      const a = arms[i]!;
      const b = arms[j]!;
      let wB = 0;
      let lB = 0;
      let ties = 0;
      for (const v of clean) {
        const rev = Object.fromEntries(Object.entries(v.mapping).map(([slot, arm]) => [arm, slot])) as Record<string, 'A' | 'B' | 'C'>;
        const sa = v.ratings[rev[a]!] ?? 0;
        const sb = v.ratings[rev[b]!] ?? 0;
        if (sb > sa) wB++;
        else if (sb < sa) lB++;
        else ties++;
      }
      pairwise[`${b}_vs_${a}`] = { winsB: wB, ties, lossesB: lB, signP: exactSignP(wB, lB) };
    }
  }

  // Inter-rater exact agreement on bestArm when >= 2 raters evaluated the same domains
  const byDom = new Map<string, VoteRecord[]>();
  for (const v of clean) {
    const arr = byDom.get(v.domain) ?? [];
    arr.push(v);
    byDom.set(v.domain, arr);
  }
  let sharedPairs = 0;
  let agreedPairs = 0;
  for (const arr of byDom.values()) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        sharedPairs++;
        if (arr[i]!.bestArm === arr[j]!.bestArm) agreedPairs++;
      }
    }
  }
  const pObs = sharedPairs > 0 ? agreedPairs / sharedPairs : null;
  const pExp = 1 / Math.max(1, arms.length);
  const cohenKappa = pObs !== null ? Math.round(((pObs - pExp) / Math.max(1e-9, 1 - pExp)) * 1000) / 1000 : null;

  return {
    totalVotes: clean.length,
    raters: Array.from(raters),
    bestCounts,
    worstCounts,
    meanLikert1to5: meanLikert,
    pairwise,
    interRaterBestAgreementPct: pObs !== null ? Math.round(pObs * 1000) / 10 : null,
    cohenKappaApprox: cohenKappa,
  };
}

function buildAppHtml(arms: string[]): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Blind A/B/C Design Craft Evaluation Studio</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #eceef2; }
    header { position: sticky; top: 0; z-index: 20; background: #151821; border-bottom: 1px solid #262b38; padding: 14px 24px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
    .controls { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    input, select, button { background: #1e2330; color: #eceef2; border: 1px solid #32394a; border-radius: 6px; padding: 8px 12px; font-size: 13px; }
    button { cursor: pointer; font-weight: 600; }
    button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    button.active { background: #334155; border-color: #60a5fa; }
    main { max-width: 1680px; margin: 0 auto; padding: 20px 24px 60px; }
    .meta-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; padding: 12px 16px; background: #151821; border: 1px solid #262b38; border-radius: 8px; }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
    .card { background: #151821; border: 1px solid #262b38; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
    .card-head { padding: 12px 16px; border-bottom: 1px solid #262b38; display: flex; justify-content: space-between; align-items: center; }
    .card-head h2 { margin: 0; font-size: 16px; }
    .shot-wrap { height: 640px; overflow-y: auto; background: #090b0f; padding: 8px; }
    .shot-wrap img { width: 100%; height: auto; display: block; border-radius: 4px; }
    .shot-wrap.mobile img { max-width: 340px; margin: 0 auto; }
    .rate-bar { padding: 12px 16px; border-top: 1px solid #262b38; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .vote-panel { margin-top: 20px; padding: 16px 20px; background: #151821; border: 1px solid #262b38; border-radius: 10px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
    pre { background: #090b0f; border: 1px solid #262b38; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
    @media (max-width: 1080px) { .grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <header>
    <div><strong>Blind A/B/C Design Craft Evaluation</strong> <span style="opacity:.6;font-size:12px;">(${arms.length} blinded arms — labels hidden until export)</span></div>
    <div class="controls">
      <label>Rater ID: <input id="raterId" value="rater-1" style="width:110px" /></label>
      <button id="viewHero" class="active" onclick="setView('hero')">Desktop Hero</button>
      <button id="viewFull" onclick="setView('full')">Desktop Full</button>
      <button id="viewMob" onclick="setView('mobile')">Mobile 390px</button>
      <button onclick="showReport()">Unblind Summary</button>
    </div>
  </header>
  <main>
    <div class="meta-bar">
      <div><strong id="domTitle">Loading...</strong> <span id="progress" style="opacity:.7;margin-left:10px;"></span></div>
      <div class="controls">
        <button onclick="step(-1)">← Prev</button>
        <button onclick="step(1)">Next →</button>
      </div>
    </div>
    <div class="grid" id="cards"></div>
    <div class="vote-panel">
      <div class="controls">
        <label>Best Overall:
          <select id="bestChoice"><option value="A">Candidate A</option><option value="B">Candidate B</option><option value="C">Candidate C</option></select>
        </label>
        <label>Weakest Overall:
          <select id="worstChoice"><option value="C">Candidate C</option><option value="B">Candidate B</option><option value="A">Candidate A</option></select>
        </label>
        <input id="notes" placeholder="Optional design critique note..." style="width:280px" />
      </div>
      <div class="controls">
        <span id="statusMsg" style="font-size:13px;color:#4ade80;"></span>
        <button class="primary" onclick="submitVote()">Save Vote & Next →</button>
      </div>
    </div>
    <div id="reportBox" style="display:none;margin-top:20px;">
      <h3>Unblinded Evaluation Summary</h3>
      <pre id="reportPre"></pre>
    </div>
  </main>
  <script>
    let items = [];
    let idx = 0;
    let view = 'hero';
    const scores = { A: 4, B: 3, C: 3 };

    async function load() {
      const rater = encodeURIComponent(document.getElementById('raterId').value || 'rater-1');
      const res = await fetch('/api/tasks?rater=' + rater);
      const data = await res.json();
      items = data.tasks;
      idx = 0;
      render();
    }

    function setView(v) {
      view = v;
      for (const id of ['viewHero','viewFull','viewMob']) document.getElementById(id).classList.remove('active');
      document.getElementById(v === 'hero' ? 'viewHero' : v === 'full' ? 'viewFull' : 'viewMob').classList.add('active');
      render();
    }

    function step(d) {
      if (!items.length) return;
      idx = (idx + d + items.length) % items.length;
      document.getElementById('statusMsg').textContent = '';
      render();
    }

    function render() {
      if (!items.length) { document.getElementById('domTitle').textContent = 'No shared domains found.'; return; }
      const t = items[idx];
      document.getElementById('domTitle').textContent = 'Brief Domain: ' + t.domain;
      document.getElementById('progress').textContent = '(' + (idx + 1) + ' / ' + items.length + ')';
      const wrap = document.getElementById('cards');
      wrap.innerHTML = ['A','B','C'].map((slot) => {
        const imgUrl = '/api/image?token=' + encodeURIComponent(t.tokens[slot]) + '&view=' + view;
        return '<div class="card">' +
          '<div class="card-head"><h2>Candidate ' + slot + '</h2><span style="opacity:.6;font-size:12px;">Blinded</span></div>' +
          '<div class="shot-wrap ' + (view === 'mobile' ? 'mobile' : '') + '"><img src="' + imgUrl + '" alt="Candidate ' + slot + '" /></div>' +
          '<div class="rate-bar"><span>Design Craft (1–5):</span>' +
          '<select id="rate_' + slot + '">' + [1,2,3,4,5].map((n) => '<option value="' + n + '"' + (n===3?' selected':'') + '>' + n + '</option>').join('') + '</select>' +
          '</div></div>';
      }).join('');
    }

    async function submitVote() {
      const t = items[idx];
      const payload = {
        raterId: document.getElementById('raterId').value || 'rater-1',
        domain: t.domain,
        bestChoice: document.getElementById('bestChoice').value,
        worstChoice: document.getElementById('worstChoice').value,
        ratings: {
          A: Number(document.getElementById('rate_A').value),
          B: Number(document.getElementById('rate_B').value),
          C: Number(document.getElementById('rate_C').value),
        },
        notes: document.getElementById('notes').value,
      };
      const res = await fetch('/api/vote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (data.ok) {
        document.getElementById('notes').value = '';
        document.getElementById('statusMsg').textContent = 'Saved (' + data.totalVotes + ' votes)';
        setTimeout(() => step(1), 350);
      }
    }

    async function showReport() {
      const res = await fetch('/api/report');
      const data = await res.json();
      document.getElementById('reportBox').style.display = 'block';
      document.getElementById('reportPre').textContent = JSON.stringify(data, null, 2);
    }

    document.getElementById('raterId').addEventListener('change', load);
    load();
  </script>
</body>
</html>`;
}

function main() {
  const args = process.argv.slice(2);
  let port = 8799;
  let ablationDir = DEFAULT_ABLATION_DIR;
  let arms = DEFAULT_ARMS;
  let summarizeOnly = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--port' && args[i + 1]) port = Number(args[++i]);
    else if (a === '--ablation-dir' && args[i + 1]) ablationDir = path.resolve(args[++i]!);
    else if (a === '--arms' && args[i + 1]) arms = args[++i]!.split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--summarize') summarizeOnly = true;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (summarizeOnly) {
    console.log(JSON.stringify(summarizeVotes(VOTES_FILE), null, 2));
    return;
  }

  const domains = discoverSharedDomains(ablationDir, arms);
  if (domains.length === 0) {
    console.error(`No shared rendered domains found in ${ablationDir} for arms: ${arms.join(', ')}`);
    process.exit(1);
  }

  // Opaque token -> { arm, domain } so browser NEVER sees model arm names!
  const tokenMap = new Map<string, { arm: string; domain: string }>();
  const getMapping = (rater: string, domain: string): Record<'A' | 'B' | 'C', string> => {
    const perm = seededShuffle(arms.slice(0, 3), `${rater}::${domain}::blind2026`);
    return { A: perm[0]!, B: perm[1]!, C: perm[2]! };
  };

  const html = buildAppHtml(arms.slice(0, 3));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (u.pathname === '/api/tasks') {
      const rater = u.searchParams.get('rater') || 'rater-1';
      const tasks = domains.map((domain, idx) => {
        const m = getMapping(rater, domain);
        const tokens: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
        for (const slot of ['A', 'B', 'C'] as const) {
          const tok = Buffer.from(`${rater}:${idx}:${slot}`).toString('base64url');
          tokenMap.set(tok, { arm: m[slot], domain });
          tokens[slot] = tok;
        }
        return { domain, tokens };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ total: tasks.length, tasks }));
      return;
    }
    if (u.pathname === '/api/image') {
      const tok = u.searchParams.get('token') || '';
      const view = u.searchParams.get('view') || 'hero';
      const info = tokenMap.get(tok);
      if (!info) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel =
        view === 'hero'
          ? path.join('screenshots', 'step_0.0.png')
          : view === 'mobile'
            ? path.join('qa', 'mobile-full.png')
            : path.join('qa', 'desktop-full.png');
      const imgPath = path.join(ablationDir, info.arm, info.domain, rel);
      if (!fs.existsSync(imgPath)) {
        res.writeHead(404);
        res.end('Image missing');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      fs.createReadStream(imgPath).pipe(res);
      return;
    }
    if (u.pathname === '/api/vote' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const p = JSON.parse(body) as {
            raterId: string;
            domain: string;
            bestChoice: 'A' | 'B' | 'C';
            worstChoice: 'A' | 'B' | 'C';
            ratings: Record<'A' | 'B' | 'C', number>;
            notes?: string;
          };
          const mapping = getMapping(p.raterId, p.domain);
          const rec: VoteRecord = {
            timestamp: new Date().toISOString(),
            raterId: p.raterId,
            domain: p.domain,
            mapping,
            bestChoice: p.bestChoice,
            worstChoice: p.worstChoice,
            bestArm: mapping[p.bestChoice],
            worstArm: mapping[p.worstChoice],
            ratings: p.ratings,
            notes: p.notes || '',
          };
          fs.appendFileSync(VOTES_FILE, JSON.stringify(rec) + '\n', 'utf-8');
          const sum = summarizeVotes(VOTES_FILE);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, totalVotes: sum.totalVotes }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
        }
      });
      return;
    }
    if (u.pathname === '/api/report') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(summarizeVotes(VOTES_FILE), null, 2));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[blind-eval] Serving ${domains.length} blinded unseen domains across [${arms.slice(0, 3).join(', ')}]`);
    console.log(`[blind-eval] Open http://127.0.0.1:${port} in your browser to collect blind votes`);
    console.log(`[blind-eval] Votes stored at ${VOTES_FILE}`);
  });
}

main();
