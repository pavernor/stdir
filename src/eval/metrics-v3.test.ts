import {
  buildSpatialGraph,
  computeEPR,
  computeStateDistance,
  computeSTDTW,
  defaultVector,
  evaluateSpatiotemporalV3,
  computeColorDistance,
  parseColor,
  parseFontSizePx,
  parseFontWeight,
  type KinematicVector11D,
  type SpatialNode,
  type TrajectorySample,
} from './metrics-v3.js';
import { computeKVF } from './metrics.js';
import { evaluateV3 } from './v3-adapter.js';
import { candidateProbeSettings, referenceEnvironment } from './protocol.js';
import type { CompactElement, DenseScrollSample, EvaluationEnvironment, ProbeOutput, ProbeRunResult, TraceObservability } from '../probe/types.js';

console.log('[test] Starting metrics-v3.test.ts...');

// ── Test 1: Clean Matching Ground Truth (Baseline Invariance) ──────────────
{
  const nodes: SpatialNode[] = [
    { id: 'container', tag: 'section', x: 0, y: 0, w: 1440, h: 900 },
    { id: 'heading', tag: 'h1', x: 98, y: 120, w: 1244, h: 96, textAlign: 'center' },
    { id: 'card', tag: 'div', x: 98, y: 250, w: 400, h: 300 },
  ];

  const graphRef = buildSpatialGraph(nodes);
  const graphGen = buildSpatialGraph(nodes);
  const epr = computeEPR(graphRef, graphGen);

  if (epr.epr !== 1.0 || epr.brokenEdges.length !== 0) {
    throw new Error(`Test 1 Failed: Expected EPR 1.0 on identical nodes, got ${epr.epr}`);
  }

  const traj: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ ty: 0, sx: 1, sy: 1 }) },
    { scrollProgress: 0.5, vector: defaultVector({ ty: -50, sx: 1.1, sy: 1.1 }) },
    { scrollProgress: 1.0, vector: defaultVector({ ty: -100, sx: 1.2, sy: 1.2 }) },
  ];

  const dtw = computeSTDTW(traj, traj);
  if (dtw.dtwCost !== 0 || dtw.corridorExceeded) {
    throw new Error(`Test 1 Failed: Expected DTW cost 0 on identical trajectory, got ${dtw.dtwCost}`);
  }

  const report = evaluateSpatiotemporalV3({
    refNodes: nodes,
    genNodes: nodes,
    refTraj: traj,
    genTraj: traj,
  });

  if (report.verdict !== 'PASS' || report.fidelity_score !== 1.0) {
    throw new Error(`Test 1 Failed: Expected PASS and score 1.0, got ${report.verdict} (${report.fidelity_score})`);
  }
  console.log('  ✓ Test 1: Identical ground-truth passes with perfect EPR 1.0 and DTW 0');
}

// ── Test 2: COLLINS F1 — Hero Headline Alignment Shift (Blindness vs Detection) ─
{
  // In COLLINS, live <h1.head__title> has text-align: center, width 1244 at x=98 inside 1440px section.
  // v2 emitted left alignment at x=100, a ~372px offset.
  const refNodes: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1440, h: 900 },
    { id: 'title', tag: 'h1', x: 98, y: 120, w: 1244, h: 96, textAlign: 'center' },
  ];

  const genNodesF1: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1440, h: 900 },
    // Shifted left by ~372px relative to centered alignment
    { id: 'title', tag: 'h1', x: 20, y: 120, w: 600, h: 96, textAlign: 'left' },
  ];

  const gRef = buildSpatialGraph(refNodes);
  const gGen = buildSpatialGraph(genNodesF1);
  const epr = computeEPR(gRef, gGen);

  // In v3, aligned_center edge is broken!
  if (epr.epr >= 1.0 || epr.brokenEdges.length === 0) {
    throw new Error(`Test 2 Failed: Expected EPR < 1.0 for F1 alignment break, got ${epr.epr}`);
  }

  const hasAlignmentBreak = epr.brokenEdges.some((e) => e.relation === 'aligned_center');
  if (!hasAlignmentBreak) {
    throw new Error('Test 2 Failed: Expected broken aligned_center edge for F1');
  }

  const report = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: genNodesF1,
    refTraj: [{ scrollProgress: 0, vector: defaultVector() }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector() }],
  });

  const violation = report.topological_evaluation.violations.find((v) => v.type === 'ALIGNMENT_INVERSION');
  if (!violation) {
    throw new Error('Test 2 Failed: ALIGNMENT_INVERSION violation was not emitted for F1');
  }
  console.log(`  ✓ Test 2: COLLINS F1 (Alignment shift) correctly caught by DSRG (EPR=${epr.epr}, diagnosed ALIGNMENT_INVERSION)`);
}

// ── Test 3: COLLINS F4 — 3D RotateX un-tilt collapsed to 2D isotropic scale ──
{
  // In COLLINS, card expands vertically (rotateX 40° -> 0°): delta W = 0 (sx=1.0), delta H = +211 (sy=1.62).
  // v2 builder collapsed this to uniform isotropic scale: sx=0.822, sy=0.822.
  const refTrajF4: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ sx: 1.0, sy: 1.0, rx: 40 }) },
    { scrollProgress: 0.5, vector: defaultVector({ sx: 1.0, sy: 1.35, rx: 20 }) },
    { scrollProgress: 1.0, vector: defaultVector({ sx: 1.0, sy: 1.62, rx: 0 }) },
  ];

  const genTrajF4Collapsed: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ sx: 0.82, sy: 0.82, rx: 0 }) },
    { scrollProgress: 0.5, vector: defaultVector({ sx: 0.90, sy: 0.90, rx: 0 }) },
    { scrollProgress: 1.0, vector: defaultVector({ sx: 1.00, sy: 1.00, rx: 0 }) },
  ];

  // Old v2 scalar KVF: if mean scale matches tolerance, KVF would give high score.
  // v3 High-dimensional distance:
  const dist = computeStateDistance(refTrajF4[2]!.vector, genTrajF4Collapsed[2]!.vector);
  if (dist < 2.0) {
    throw new Error(`Test 3 Failed: High-dimensional distance should be significant for F4, got ${dist}`);
  }

  const dtw = computeSTDTW(refTrajF4, genTrajF4Collapsed);
  const report = evaluateSpatiotemporalV3({
    refNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }
    ],
    genNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }
    ],
    refTraj: refTrajF4,
    genTraj: genTrajF4Collapsed,
  });

  const violation = report.kinematic_evaluation.violations.find((v) => v.type === 'AXIS_COLLAPSE_F4');
  if (!violation) {
    throw new Error('Test 3 Failed: AXIS_COLLAPSE_F4 violation was not emitted for F4');
  }
  console.log(`  ✓ Test 3: COLLINS F4 (3D scale collapse) caught by Weighted L2 Norm (DTW cost=${dtw.dtwCost}, diagnosed AXIS_COLLAPSE_F4)`);
}

// ── Test 4: COLLINS F5 — Triggered transition stretched into scrub ───────────
{
  // In COLLINS, transition: clip-path 0.8s appears localized (e.g. s=0.4 -> 0.45).
  // v2 stretched it across s=0 -> 0.857 (4600px scrub).
  // We represent this as reference triggering change rapidly at index 4, while candidate slowly drifts across indices 0..9.
  const N = 10;
  const refTrajF5: TrajectorySample[] = [];
  const genTrajF5Stretched: TrajectorySample[] = [];

  for (let i = 0; i < N; i++) {
    const s = i / (N - 1);
    // Reference: stays 0 until s=0.4, then quickly reveals to 1.0 by s=0.5
    const refReveal = s < 0.4 ? 0 : 1;
    refTrajF5.push({
      targetId: 'c',
      scrollProgress: s,
      vector: defaultVector({ clipReveal: refReveal }),
    });

    // Generated: continuous linear crawl from 0 to 1 across entire scrub (0 -> 1.0)
    genTrajF5Stretched.push({
      targetId: 'c',
      scrollProgress: s,
      vector: defaultVector({ clipReveal: s }),
    });
  }

  // With a tight Sakoe-Chiba band (e.g. tPhaseFraction = 0.1), candidate violates corridor or incurs high cost
  const dtw = computeSTDTW(refTrajF5, genTrajF5Stretched, { tPhaseFraction: 0.15 });

  const report = evaluateSpatiotemporalV3({
    refNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'c', tag: 'div', x: 0, y: 0, w: 100, h: 100 }
    ],
    genNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'c', tag: 'div', x: 0, y: 0, w: 100, h: 100 }
    ],
    refTraj: refTrajF5,
    genTraj: genTrajF5Stretched,
  });

  if (dtw.dtwCost < 1.0) {
    throw new Error(`Test 4 Failed: Expected high DTW cost for F5, got ${dtw.dtwCost}`);
  }

  const violation = report.kinematic_evaluation.violations.find((v) => v.type === 'TRIGGER_STRETCHED_F5');
  if (!violation) {
    throw new Error('Test 4 Failed: TRIGGER_STRETCHED_F5 violation was not emitted in report');
  }
  if (report.verdict !== 'FAIL') {
    throw new Error(`Test 4 Failed: Expected report verdict to FAIL on stretched trigger, got ${report.verdict}`);
  }
  console.log(`  ✓ Test 4: COLLINS F5 (Trigger stretched) penalized by ST-DTW (cost=${dtw.dtwCost}, diagnosed TRIGGER_STRETCHED_F5, FAIL)`);
}

// ── Test 5: COLLINS F6 — Frozen horizontal scroller (scrollLeft = 0) ─────────
{
  // In COLLINS, shelf container slides 3582px horizontally (hx moves 0 -> 3582).
  // In broken v2 generation, shelf is frozen at hx = 0.
  const refTrajF6: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ hx: 0 }) },
    { scrollProgress: 0.5, vector: defaultVector({ hx: 1800 }) },
    { scrollProgress: 1.0, vector: defaultVector({ hx: 3582 }) },
  ];

  const genTrajF6Frozen: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ hx: 0 }) },
    { scrollProgress: 0.5, vector: defaultVector({ hx: 0 }) },
    { scrollProgress: 1.0, vector: defaultVector({ hx: 0 }) },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 2000, h: 1000 },
      { id: 'shelf', tag: 'div', x: 0, y: 0, w: 1440, h: 400 }
    ],
    genNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 2000, h: 1000 },
      { id: 'shelf', tag: 'div', x: 0, y: 0, w: 1440, h: 400 }
    ],
    refTraj: refTrajF6,
    genTraj: genTrajF6Frozen,
  });

  const violation = report.kinematic_evaluation.violations.find((v) => v.type === 'FROZEN_CONTAINER_F6');
  if (!violation) {
    throw new Error('Test 5 Failed: FROZEN_CONTAINER_F6 violation was not emitted for F6');
  }
  if (report.verdict !== 'FAIL') {
    throw new Error('Test 5 Failed: Report should FAIL on frozen container');
  }
  console.log(`  ✓ Test 5: COLLINS F6 (Frozen horizontal shelf) caught by R^11 distance (diagnosed FROZEN_CONTAINER_F6, FAIL)`);
}

// ── Test 6: COLLINS F8 — Missing semantic editorial paragraph ─────────────────
{
  const refNodesF8: SpatialNode[] = [
    { id: 'head', tag: 'h1', x: 0, y: 0, w: 1440, h: 100 },
    { id: 'manifesto', tag: 'p', x: 0, y: 150, w: 800, h: 200, text: 'Design a future so irresistible...' },
    { id: 'footer', tag: 'footer', x: 0, y: 400, w: 1440, h: 100 },
  ];

  // Pruner dropped manifesto
  const genNodesF8Missing: SpatialNode[] = [
    { id: 'head', tag: 'h1', x: 0, y: 0, w: 1440, h: 100 },
    { id: 'footer', tag: 'footer', x: 0, y: 200, w: 1440, h: 100 },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes: refNodesF8,
    genNodes: genNodesF8Missing,
    refTraj: [{ scrollProgress: 0, vector: defaultVector() }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector() }],
  });

  const violation = report.topological_evaluation.violations.find((v) => v.type === 'MISSING_SEMANTIC_NODE');
  if (!violation) {
    throw new Error('Test 6 Failed: MISSING_SEMANTIC_NODE was not emitted for F8');
  }
  console.log(`  ✓ Test 6: COLLINS F8 (Dropped editorial text) caught by DSRG (EPR=${report.topological_evaluation.epr}, diagnosed MISSING_SEMANTIC_NODE)`);
}

// ── Test 7: Contrast with old v2 computeKVF false positive ───────────────────
{
  // Prove that old v2 computeKVF gave 1.000 (false positive) on a case where rotateX collapsed to scalar scale
  // Reference has element with translateY=100, candidate matches translateY=100 and scalar scale=1.0
  const fakeRefTrace: ProbeOutput = {
    metadata: {
      url: 'http://test',
      slug: 'test',
      title: 'test',
      viewport: [1440, 900],
      totalScrollHeight: 2000,
      scrollSteps: [0, 1],
      denseScanCount: 2,
      keyframeCoverage: 1,
      sampledAt: new Date().toISOString(),
      elementCount: 1,
      rawDomNodeCount: 1,
      domTokensEstimate: 10,
      estimatedTokens: 10,
      renderingParadigm: 'dom',
      dominantFontFamily: 'sans-serif',
      consentDismissed: null,
      userAgent: 'test',
    },
    legend: '',
    screenshots: [],
    elements: [
      {
        id: 'card',
        tag: 'div',
        role: 'card',
        rect: [0, 0, 300, 300],
        states: [
          { s: 0.0, y: 0, t: 'matrix(1, 0, 0, 1, 0, 0)', v: 1, o: 1 },
          { s: 1.0, y: 0, t: 'matrix(1, 0, 0, 1, 0, 100)', v: 1, o: 1 },
        ],
      },
    ],
  };

  const fakeCandSample: DenseScrollSample[] = [
    {
      progress: 0.0,
      actualY: 0,
      maxScroll: 1100,
      states: {
        card: {
          scrollProgress: 0.0,
          viewportY: 0,
          viewportX: 0,
          width: 300,
          height: 300,
          opacity: 1,
          transformMatrix: 'matrix(1, 0, 0, 1, 0, 0)',
          isPinned: false,
          isVisible: true,
        },
      },
    },
    {
      progress: 1.0,
      actualY: 1100,
      maxScroll: 1100,
      states: {
        card: {
          scrollProgress: 1.0,
          viewportY: 0,
          viewportX: 0,
          width: 300,
          height: 300,
          opacity: 1,
          transformMatrix: 'matrix(1, 0, 0, 1, 0, 100)',
          isPinned: false,
          isVisible: true,
        },
      },
    },
  ];

  const v2Score = computeKVF(fakeRefTrace, fakeCandSample);
  if (v2Score.score !== 1.0) {
    throw new Error(`Expected v2 computeKVF to be 1.000, got ${v2Score.score}`);
  }

  // Now run the exact same collapse scenario through v3 evaluateSpatiotemporalV3:
  // In reality, reference card had a 3D un-tilt (rotateX 40° -> 0° with sy 1.0 -> 1.62),
  // which legacy v2 lost and candidate collapsed into isotropic scale with zero rotation.
  const refTrajCollapse: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ ty: 0, sx: 1.0, sy: 1.0, rx: 40 }), targetId: 'card' },
    { scrollProgress: 1.0, vector: defaultVector({ ty: 100, sx: 1.0, sy: 1.62, rx: 0 }), targetId: 'card' },
  ];
  const candTrajCollapse: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ ty: 0, sx: 1.0, sy: 1.0, rx: 0 }), targetId: 'card' },
    { scrollProgress: 1.0, vector: defaultVector({ ty: 100, sx: 1.0, sy: 1.0, rx: 0 }), targetId: 'card' },
  ];

  const v3Report = evaluateSpatiotemporalV3({
    refNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }
    ],
    genNodes: [
      { id: 'container', tag: 'div', x: 0, y: 0, w: 1000, h: 1000 },
      { id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }
    ],
    refTraj: refTrajCollapse,
    genTraj: candTrajCollapse,
  });

  if (v3Report.verdict !== 'FAIL' || v3Report.fidelity_score >= 0.85) {
    throw new Error(`Expected v3 to reject collapsed 3D transformation with FAIL, got ${v3Report.verdict} (${v3Report.fidelity_score})`);
  }
  const hasAxisCollapse = v3Report.kinematic_evaluation.violations.some((v) => v.type === 'AXIS_COLLAPSE_F4');
  if (!hasAxisCollapse) {
    throw new Error('Expected v3 to emit AXIS_COLLAPSE_F4 violation in contrast test');
  }

  console.log(`  ✓ Test 7: Head-to-head confirmed: legacy v2 KVF=1.000 (false positive) contrasted with v3 rejection (score=${v3Report.fidelity_score}, verdict=FAIL, diagnosed AXIS_COLLAPSE_F4)`);
}

// ── Test 8: Appearance Evaluation (Theme/Contrast Match) ──────────────────────
{
  const refNodes: SpatialNode[] = [
    { id: 'bg', tag: 'section', x: 0, y: 0, w: 1000, h: 1000, bgColor: '#000000', color: '#ffffff' },
    { id: 'btn', tag: 'button', x: 50, y: 50, w: 100, h: 40, bgColor: 'rgb(255, 0, 0)', color: 'transparent' },
  ];

  const genNodesBad: SpatialNode[] = [
    { id: 'bg', tag: 'section', x: 0, y: 0, w: 1000, h: 1000, bgColor: '#ffffff', color: '#000000' }, // inverted
    { id: 'btn', tag: 'button', x: 50, y: 50, w: 100, h: 40, bgColor: 'rgb(0, 255, 0)', color: 'rgba(0,0,0,0)' }, // wrong bg, valid transparent color
  ];

  const reportBad = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: genNodesBad,
    refTraj: [],
    genTraj: [],
  });

  const appEval = reportBad.appearance_evaluation;
  if (appEval.color_fidelity >= 0.8) {
    throw new Error(`Test 8 Failed: Expected low color fidelity for inverted theme, got ${appEval.color_fidelity}`);
  }

  const hasMismatch = appEval.violations.some(v => v.type === 'APPEARANCE_MISMATCH' && v.severity === 'HIGH');
  if (!hasMismatch) {
    throw new Error('Test 8 Failed: Expected APPEARANCE_MISMATCH violation for bad background color');
  }

  const genNodesGood: SpatialNode[] = [
    { id: 'bg', tag: 'section', x: 0, y: 0, w: 1000, h: 1000, bgColor: '#020202', color: '#fefefe' }, // slightly different but passing
    { id: 'btn', tag: 'button', x: 50, y: 50, w: 100, h: 40, bgColor: 'rgb(250, 5, 5)', color: 'transparent' }, 
  ];

  const reportGood = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: genNodesGood,
    refTraj: [],
    genTraj: [],
  });

  if (reportGood.appearance_evaluation.color_fidelity < 0.95) {
    throw new Error(`Test 8 Failed: Expected high color fidelity for similar theme, got ${reportGood.appearance_evaluation.color_fidelity}`);
  }

  console.log(`  ✓ Test 8: Appearance channel successfully measures color fidelity and emits APPEARANCE_MISMATCH on failures`);
}

// ── Test 9: Typography Evaluation (Ignoring Default Browser Fonts) ──────────────
{
  const refNodes: SpatialNode[] = [
    { id: 't1', tag: 'p', x: 0, y: 0, w: 100, h: 20, fontFamily: 'Times New Roman' },
    { id: 't2', tag: 'h1', x: 0, y: 30, w: 100, h: 40, fontFamily: 'Arial' },
    { id: 't3', tag: 'span', x: 0, y: 80, w: 100, h: 20, fontFamily: 'Graphik' },
  ];

  const genNodes: SpatialNode[] = [
    { id: 't1', tag: 'p', x: 0, y: 0, w: 100, h: 20, fontFamily: 'Graphik' },
    { id: 't2', tag: 'h1', x: 0, y: 30, w: 100, h: 40, fontFamily: 'Graphik' },
    { id: 't3', tag: 'span', x: 0, y: 80, w: 100, h: 20, fontFamily: 'Portrait Text' },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes,
    genNodes,
    refTraj: [],
    genTraj: [],
  });

  const appEval = report.appearance_evaluation;
  
  // The first two elements should be ignored because 'Times New Roman' and 'Arial' are default browser fonts
  // The third element 'Graphik' vs 'Portrait Text' is a real mismatch.
  // There should be exactly 1 TYPOGRAPHY_MISMATCH violation.
  const typoViolations = appEval.violations.filter(v => v.type === 'TYPOGRAPHY_MISMATCH');
  
  if (typoViolations.length !== 1) {
    throw new Error(`Test 9 Failed: Expected exactly 1 TYPOGRAPHY_MISMATCH, got ${typoViolations.length}`);
  }

  if (typoViolations[0]?.target !== 'span#t3') {
    throw new Error(`Test 9 Failed: Expected mismatch on span#t3, got ${typoViolations[0]?.target}`);
  }

  console.log(`  ✓ Test 9: Typography channel successfully ignores default browser fonts on the reference side`);
}

// ── Test 10: Rendered Typography Calibration (font-family, size, weight shifting score) ──
{
  const refNodes: SpatialNode[] = [
    { id: 'h1', tag: 'h1', text: 'Headline', x: 0, y: 0, w: 600, h: 80, fontFamily: 'Portrait Text', fontSize: '72px', fontWeight: '700' },
    { id: 'p1', tag: 'p', text: 'Paragraph', x: 0, y: 100, w: 600, h: 40, fontFamily: 'Graphik', fontSize: '16px', fontWeight: '400' },
  ];

  // Bad candidate: wrong font size and wrong font family on h1
  const genNodesBad: SpatialNode[] = [
    { id: 'h1', tag: 'h1', text: 'Headline', x: 0, y: 0, w: 600, h: 80, fontFamily: 'Arial', fontSize: '36px', fontWeight: '700' },
    { id: 'p1', tag: 'p', text: 'Paragraph', x: 0, y: 100, w: 600, h: 40, fontFamily: 'Graphik', fontSize: '16px', fontWeight: '400' },
  ];

  const reportBad = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: genNodesBad,
    refTraj: [],
    genTraj: [],
  });

  const typoBad = reportBad.appearance_evaluation.typography_fidelity ?? 1.0;
  if (typoBad >= 0.9) {
    throw new Error(`Test 10 Failed: Expected low typography fidelity for font-size / font-family mismatch, got ${typoBad}`);
  }
  const violationsBad = reportBad.appearance_evaluation.violations.filter(v => v.type === 'TYPOGRAPHY_MISMATCH');
  if (violationsBad.length < 2) {
    throw new Error(`Test 10 Failed: Expected at least 2 typography violations, got ${violationsBad.length}`);
  }

  // Good candidate: matching computed typography
  const genNodesGood: SpatialNode[] = [
    { id: 'h1', tag: 'h1', text: 'Headline', x: 0, y: 0, w: 600, h: 80, fontFamily: 'Portrait Text', fontSize: '72px', fontWeight: '700' },
    { id: 'p1', tag: 'p', text: 'Paragraph', x: 0, y: 100, w: 600, h: 40, fontFamily: 'Graphik', fontSize: '16px', fontWeight: '400' },
  ];

  const reportGood = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: genNodesGood,
    refTraj: [],
    genTraj: [],
  });

  const typoGood = reportGood.appearance_evaluation.typography_fidelity ?? 0;
  if (typoGood < 0.99) {
    throw new Error(`Test 10 Failed: Expected perfect typography fidelity for matching rendered fonts, got ${typoGood}`);
  }
  if (reportGood.fidelity_score <= reportBad.fidelity_score) {
    throw new Error(`Test 10 Failed: Matching typography should increase composite fidelity score: good=${reportGood.fidelity_score}, bad=${reportBad.fidelity_score}`);
  }

  console.log(`  ✓ Test 10: Rendered typography channel properly measures size/weight/family and shifts fidelity score (bad=${reportBad.fidelity_score} -> good=${reportGood.fidelity_score})`);
}

// ── Test 11: Artifact F4 Neutralization (1-sample rotation curve spike) ───────
{
  // Reference has an isolated 1-sample spike of rx=50 at s=0, followed by rx=0 everywhere else.
  // This is a 1-sample diagnostic artifact, not a multi-frame un-tilt trajectory.
  const refTrajSpike: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ rx: 50, sx: 1.0, sy: 1.0 }), targetId: 'card' },
    { scrollProgress: 0.5, vector: defaultVector({ rx: 0, sx: 1.0, sy: 1.0 }), targetId: 'card' },
    { scrollProgress: 1.0, vector: defaultVector({ rx: 0, sx: 1.0, sy: 1.0 }), targetId: 'card' },
  ];

  const genTrajNormal: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ rx: 0, sx: 1.0, sy: 1.0 }), targetId: 'card' },
    { scrollProgress: 0.5, vector: defaultVector({ rx: 0, sx: 1.0, sy: 1.0 }), targetId: 'card' },
    { scrollProgress: 1.0, vector: defaultVector({ rx: 0, sx: 1.0, sy: 1.0 }), targetId: 'card' },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes: [{ id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }],
    genNodes: [{ id: 'card', tag: 'div', x: 0, y: 0, w: 300, h: 300 }],
    refTraj: refTrajSpike,
    genTraj: genTrajNormal,
  });

  const hasF4 = report.kinematic_evaluation.violations.some(v => v.type === 'AXIS_COLLAPSE_F4');
  if (hasF4) {
    throw new Error('Test 11 Failed: 1-sample rotation spike was falsely diagnosed as AXIS_COLLAPSE_F4');
  }

  console.log('  ✓ Test 11: F4 1-sample rotation curve artifact neutralized (no false AXIS_COLLAPSE_F4)');
}

// ── Test 12: Artifact F5 Neutralization (late-appearing elements with short reference data) ──
{
  // Reference element only appears at the bottom of the page (s=0.9 and s=1.0, span=0.1, length=2 < 4).
  // Candidate has continuous scrub. This should NOT trigger TRIGGER_STRETCHED_F5 because reference data is short.
  const refTrajLate: TrajectorySample[] = [
    { scrollProgress: 0.9, vector: defaultVector({ clipReveal: 0 }), targetId: 'footer_badge' },
    { scrollProgress: 1.0, vector: defaultVector({ clipReveal: 1 }), targetId: 'footer_badge' },
  ];

  const genTrajScrub: TrajectorySample[] = [
    { scrollProgress: 0.0, vector: defaultVector({ clipReveal: 0 }), targetId: 'footer_badge' },
    { scrollProgress: 0.5, vector: defaultVector({ clipReveal: 0.5 }), targetId: 'footer_badge' },
    { scrollProgress: 1.0, vector: defaultVector({ clipReveal: 1 }), targetId: 'footer_badge' },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes: [{ id: 'footer_badge', tag: 'div', x: 0, y: 0, w: 100, h: 50 }],
    genNodes: [{ id: 'footer_badge', tag: 'div', x: 0, y: 0, w: 100, h: 50 }],
    refTraj: refTrajLate,
    genTraj: genTrajScrub,
  });

  const hasF5 = report.kinematic_evaluation.violations.some(v => v.type === 'TRIGGER_STRETCHED_F5');
  if (hasF5) {
    throw new Error('Test 12 Failed: Late-appearing short reference trace was falsely diagnosed as TRIGGER_STRETCHED_F5');
  }

  console.log('  ✓ Test 12: F5 late-appearing short reference artifact neutralized (no false TRIGGER_STRETCHED_F5)');
}

// ── Test 13: ST-DTW Boundary Connectivity across Extreme Sample Count Asymmetry (N=4, M=100) ──
{
  const refTrajLinear: TrajectorySample[] = [0, 0.33, 0.66, 1.0].map((s) => ({
    scrollProgress: s,
    vector: defaultVector({ tx: s * 100 }),
  }));
  const genTrajLinear: TrajectorySample[] = Array.from({ length: 100 }, (_, i) => ({
    scrollProgress: i / 99,
    vector: defaultVector({ tx: (i / 99) * 100 }),
  }));

  const dtw = computeSTDTW(refTrajLinear, genTrajLinear);
  if (dtw.corridorExceeded) {
    throw new Error('Test 13 Failed: Diagonal corridor boundary disconnected on N=4 vs M=100 identical motion');
  }
  if (dtw.dtwCost > 1.0) {
    throw new Error(`Test 13 Failed: Expected low DTW cost on matching linear trajectory, got ${dtw.dtwCost}`);
  }
  console.log(`  ✓ Test 13: ST-DTW diagonal corridor maintains boundary connectivity on extreme sample count asymmetry (cost=${dtw.dtwCost})`);
}

// ── Test 14: Typography Unit & Keyword Weight Normalization ──
{
  if (parseFontSizePx('1.5rem') !== 24) {
    throw new Error(`Test 14 Failed: parseFontSizePx('1.5rem') expected 24, got ${parseFontSizePx('1.5rem')}`);
  }
  if (parseFontWeight('semibold') !== 600) {
    throw new Error(`Test 14 Failed: parseFontWeight('semibold') expected 600, got ${parseFontWeight('semibold')}`);
  }

  const refNodes: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1000, h: 500 },
    { id: 'h1', tag: 'h1', text: 'Title', x: 50, y: 50, w: 500, h: 50, fontFamily: 'Portrait Text', fontSize: '24px', fontWeight: '600' },
  ];
  const genNodes: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1000, h: 500 },
    { id: 'h1', tag: 'h1', text: 'Title', x: 50, y: 50, w: 500, h: 50, fontFamily: 'Portrait Text', fontSize: '1.5rem', fontWeight: 'semibold' },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes,
    genNodes,
    refTraj: [],
    genTraj: [],
  });

  const typo = report.appearance_evaluation.typography_fidelity ?? 0;
  if (typo < 0.99) {
    throw new Error(`Test 14 Failed: Normalized rem/semibold should yield 1.0 typography fidelity, got ${typo}`);
  }
  console.log('  ✓ Test 14: Typography unit and keyword normalization correctly matches rem/em and font-weight keywords');
}

// ── Test 15: Hyphenated Weights, CSS Keyword Sizes & Percentages ────────────
{
  if (parseFontWeight('semi-bold') !== 600) {
    throw new Error(`Test 15 Failed: parseFontWeight('semi-bold') expected 600, got ${parseFontWeight('semi-bold')}`);
  }
  if (parseFontWeight('extra-bold') !== 800) {
    throw new Error(`Test 15 Failed: parseFontWeight('extra-bold') expected 800, got ${parseFontWeight('extra-bold')}`);
  }
  if (parseFontWeight('ultra-light') !== 200) {
    throw new Error(`Test 15 Failed: parseFontWeight('ultra-light') expected 200, got ${parseFontWeight('ultra-light')}`);
  }
  if (parseFontSizePx('large') !== 18) {
    throw new Error(`Test 15 Failed: parseFontSizePx('large') expected 18, got ${parseFontSizePx('large')}`);
  }
  if (parseFontSizePx('150%') !== 24) {
    throw new Error(`Test 15 Failed: parseFontSizePx('150%') expected 24, got ${parseFontSizePx('150%')}`);
  }

  const refNodes: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1000, h: 500 },
    { id: 'p1', tag: 'p', text: 'Text', x: 50, y: 50, w: 500, h: 50, fontFamily: 'Graphik', fontSize: '24px', fontWeight: '800' },
  ];
  const genNodes: SpatialNode[] = [
    { id: 'sec', tag: 'section', x: 0, y: 0, w: 1000, h: 500 },
    { id: 'p1', tag: 'p', text: 'Text', x: 50, y: 50, w: 500, h: 50, fontFamily: 'Graphik', fontSize: '150%', fontWeight: 'extra-bold' },
  ];

  const report = evaluateSpatiotemporalV3({
    refNodes,
    genNodes,
    refTraj: [],
    genTraj: [],
  });

  const typo = report.appearance_evaluation.typography_fidelity ?? 0;
  if (typo < 0.99) {
    throw new Error(`Test 15 Failed: Normalized 150%/extra-bold should yield 1.0 typography fidelity, got ${typo}`);
  }
  console.log('  ✓ Test 15: Hyphenated weights (extra-bold/semi-bold), CSS size keywords, and percentage sizes normalized');
}

// ── Test 16: Zero-length trajectories baseline invariance ────────────────────
{
  const dtwEmpty = computeSTDTW([], []);
  if (dtwEmpty.dtwCost !== 0 || dtwEmpty.corridorExceeded) {
    throw new Error(`Test 16 Failed: computeSTDTW([], []) expected cost 0 and corridorExceeded=false, got cost=${dtwEmpty.dtwCost}, exceeded=${dtwEmpty.corridorExceeded}`);
  }
  console.log('  ✓ Test 16: Zero-length trajectories correctly report DTW cost 0 and corridor intact');
}

// ── Test 17: FROZEN_CONTAINER_F6 hidup dengan hx riil ────────────────────────
// Catatan: guard NO_DATA mengembalikan lebih awal saat graf referensi tanpa
// edge, jadi ujian F6 butuh minimal 2 node bertetangga (edge terbentuk).
{
  const mkNodes = (): SpatialNode[] => [
    { id: 'shelf', tag: 'div', x: 0, y: 0, w: 100, h: 100 },
    { id: 'card1', tag: 'div', x: 0, y: 120, w: 100, h: 100 },
  ];
  const mkTraj = (hxMax: number, targetId: string): TrajectorySample[] =>
    [0, 0.25, 0.5, 0.75, 1].map((s) => ({
      scrollProgress: s,
      targetId,
      vector: { ...defaultVector(), hx: hxMax * s },
    }));

  const frozen = evaluateSpatiotemporalV3({
    refNodes: mkNodes(),
    genNodes: mkNodes(),
    refTraj: mkTraj(4025, 'shelf'),
    genTraj: mkTraj(0, 'shelf'),
  });
  const f6 = frozen.kinematic_evaluation.violations.find((v) => v.type === 'FROZEN_CONTAINER_F6');
  if (!f6) {
    throw new Error('Test 17 Failed: FROZEN_CONTAINER_F6 should fire when ref hx reaches 4025px but gen stays at 0');
  }

  const healthy = evaluateSpatiotemporalV3({
    refNodes: mkNodes(),
    genNodes: mkNodes(),
    refTraj: mkTraj(4025, 'shelf'),
    genTraj: mkTraj(4025, 'shelf'),
  });
  const f6False = healthy.kinematic_evaluation.violations.find((v) => v.type === 'FROZEN_CONTAINER_F6');
  if (f6False) {
    throw new Error('Test 17 Failed: FROZEN_CONTAINER_F6 must NOT fire when both sides scroll (false positive)');
  }
  console.log('  ✓ Test 17: FROZEN_CONTAINER_F6 fires on frozen horizontal container (ref hx 4025px vs gen 0), silent when both scroll');
}

// ── Test 18: COMPOUND_MEDIA_COLLISION (Pilar 2/4) ────────────────────────────
{
  const box = (id: string, tag: string, y: number) => ({ id, tag, x: 333, y, w: 1229, h: 691 });
  const container = { id: 'container', tag: 'section', x: 0, y: 0, w: 1896, h: 2200 };
  const refNodes = [container, box('player', 'mux-player', 979)];
  const stackedGen = [container, box('poster', 'img', 890), box('player', 'mux-player', 979)];
  const canonicalGen = [container, box('player', 'mux-player', 979)];

  const collision = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: stackedGen,
    refTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
  });
  const hit = collision.topological_evaluation.violations.find((v) => v.type === 'COMPOUND_MEDIA_COLLISION');
  if (!hit) {
    throw new Error('Test 18 Failed: COMPOUND_MEDIA_COLLISION should fire for a 90px-offset poster/video stack');
  }

  // Reference itself may legitimately layer the same two media boxes; then the
  // pair is expected and must stay silent.
  const expectedLayer = evaluateSpatiotemporalV3({
    refNodes: [container, box('poster', 'img', 890), box('player', 'mux-player', 979)],
    genNodes: stackedGen,
    refTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
  });
  const falseHit = expectedLayer.topological_evaluation.violations.find((v) => v.type === 'COMPOUND_MEDIA_COLLISION');
  if (falseHit) {
    throw new Error('Test 18 Failed: COMPOUND_MEDIA_COLLISION must not fire when the reference layers the same boxes');
  }

  const clean = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: canonicalGen,
    refTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'player' }],
  });
  if (clean.topological_evaluation.violations.some((v) => v.type === 'COMPOUND_MEDIA_COLLISION')) {
    throw new Error('Test 18 Failed: canonical single media node must not be flagged');
  }

  // Small badge on top of a large image: min-area ratio is 1.0 but the true
  // IoU is ~0 — a legitimate overlay must not be reported as compound media.
  const badgeGen = [container, box('photo', 'img', 979), { id: 'badge', tag: 'img', x: 1400, y: 1500, w: 18, h: 18 }];
  const badge = evaluateSpatiotemporalV3({
    refNodes: [container, box('photo', 'img', 979), { id: 'badge', tag: 'img', x: 1400, y: 1500, w: 18, h: 18 }],
    genNodes: badgeGen,
    refTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'photo' }],
    genTraj: [{ scrollProgress: 0, vector: defaultVector(), targetId: 'photo' }],
  });
  if (badge.topological_evaluation.violations.some((v) => v.type === 'COMPOUND_MEDIA_COLLISION')) {
    throw new Error('Test 18 Failed: a small legitimate overlay must not be flagged as compound media');
  }
  console.log('  ✓ Test 18: COMPOUND_MEDIA_COLLISION caught the stacked poster/video (90px offset), silent on canonical, reference-layered, or small-overlay media');
}

// ── Test 19: FROZEN_REVEAL_ANOMALY (Pilar 3/4) ──────────────────────────────
{
  const mkTraj = (revealAt: (s: number) => number, targetId: string): TrajectorySample[] =>
    [0, 0.25, 0.5, 0.75, 1].map((s) => ({
      scrollProgress: s,
      targetId,
      vector: { ...defaultVector(), clipReveal: revealAt(s) },
    }));

  const refNodes = [
    { id: 'container', tag: 'section', x: 0, y: 0, w: 1229, h: 691 },
    { id: 'box', tag: 'div', x: 0, y: 0, w: 1229, h: 691 },
  ];
  const frozen = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: refNodes,
    refTraj: mkTraj((s) => 0.68 + 0.32 * s, 'box'),
    genTraj: mkTraj(() => 1, 'box'),
  });
  if (!frozen.kinematic_evaluation.violations.some((v) => v.type === 'FROZEN_REVEAL_ANOMALY')) {
    throw new Error('Test 19 Failed: FROZEN_REVEAL_ANOMALY should fire when ref reveals and gen stays frozen');
  }

  const healthy = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: refNodes,
    refTraj: mkTraj((s) => 0.68 + 0.32 * s, 'box'),
    genTraj: mkTraj((s) => 0.66 + 0.34 * s, 'box'),
  });
  if (healthy.kinematic_evaluation.violations.some((v) => v.type === 'FROZEN_REVEAL_ANOMALY')) {
    throw new Error('Test 19 Failed: FROZEN_REVEAL_ANOMALY must not fire when both sides reveal');
  }
  console.log('  ✓ Test 19: FROZEN_REVEAL_ANOMALY fires on ref-opens/gen-frozen clip-path, silent when both animate');
}

// ── Test 20: VIEWPORT_ANCHOR_INVERSION (Pilar 4) ────────────────────────────
{
  const mkTraj = (viewportYAt: (s: number) => number, tyAt: (s: number) => number, targetId: string): TrajectorySample[] =>
    [0, 0.25, 0.5, 0.75, 1].map((s) => ({
      scrollProgress: s,
      targetId,
      viewportY: viewportYAt(s),
      vector: { ...defaultVector(), ty: tyAt(s) },
    }));

  const refNodes = [
    { id: 'container', tag: 'section', x: 0, y: 0, w: 1440, h: 900 },
    { id: 'header', tag: 'header', x: 0, y: 0, w: 1440, h: 80 },
  ];
  const inverted = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: refNodes,
    refTraj: mkTraj(() => 24, () => 0, 'header'),
    genTraj: mkTraj((s) => 24 + 600 * s, (s) => 600 * s, 'header'),
  });
  if (!inverted.kinematic_evaluation.violations.some((v) => v.type === 'VIEWPORT_ANCHOR_INVERSION')) {
    throw new Error('Test 20 Failed: VIEWPORT_ANCHOR_INVERSION should fire when a viewport-anchored header translates');
  }

  const anchored = evaluateSpatiotemporalV3({
    refNodes,
    genNodes: refNodes,
    refTraj: mkTraj(() => 24, () => 0, 'header'),
    genTraj: mkTraj(() => 24, () => 0, 'header'),
  });
  if (anchored.kinematic_evaluation.violations.some((v) => v.type === 'VIEWPORT_ANCHOR_INVERSION')) {
    throw new Error('Test 20 Failed: VIEWPORT_ANCHOR_INVERSION must not fire when both sides are viewport-anchored');
  }
  console.log('  ✓ Test 20: VIEWPORT_ANCHOR_INVERSION fires when the reference header is stable but the synthesis translates it absolutely');
}

// ── Helpers P0–P3: trace minimal referensi (bridge v3) & kandidat (probe) ──
function refTrace(elements: CompactElement[], viewport: [number, number] = [1911, 988]): ProbeOutput {
  return {
    metadata: {
      url: 'https://ref.example/', slug: 'ref', title: 'ref', viewport, totalScrollHeight: 3000,
      scrollSteps: [], denseScanCount: 0, keyframeCoverage: 1, sampledAt: '', elementCount: elements.length,
      rawDomNodeCount: elements.length, domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom',
      dominantFontFamily: 'Graphik', consentDismissed: null, userAgent: '', source: 'st-dir v3 (trace-v3.jsonl)',
    },
    legend: '',
    elements,
    screenshots: [],
  };
}
function candTrace(
  elements: CompactElement[],
  env: Partial<EvaluationEnvironment> = {},
  observability: TraceObservability = {},
): ProbeRunResult {
  const environment: EvaluationEnvironment = {
    viewport: [1911, 988], layoutWidth: 1896, deviceScaleFactor: 1, userAgent: 'UA', locale: 'en-US',
    colorScheme: 'light', reducedMotion: 'no-preference',
    fonts: { waited: true, status: 'loaded', loaded: 0, families: [] },
    media: { waited: true, timedOut: false, videos: 0, videosReady: 0, images: 0, imagesComplete: 0 },
    ...env,
  };
  return {
    ...refTrace(elements, environment.viewport),
    metadata: { ...refTrace(elements, environment.viewport).metadata, source: undefined, environment, observability: { textAlign: 'explicit', ...observability } },
    outDir: '', tracePath: '', denseSamples: [],
  };
}
const el = (id: string, tag: string, rect: [number, number, number, number], extra: Partial<CompactElement> = {}): CompactElement =>
  ({ id, tag, role: 'container', rect, states: [], ...extra });

// ── Test 21 (P0): konteks evaluasi — viewport beda = INVALID, bukan FAIL ────
{
  const ref = refTrace([
    el('q0', 'html', [0, 0, 1896, 3000]),
    el('q0.1', 'section', [0, 0, 1896, 900]),
    el('q0.1.0', 'h1', [98, 120, 1700, 96], { text: 'Title', ta: 'center', role: 'heading' }),
  ]);
  const env = referenceEnvironment(ref);
  if (env.layoutWidth !== 1896) throw new Error(`Test 21 Failed: layout width must derive from <html> (got ${env.layoutWidth})`);
  const settings = candidateProbeSettings(env);
  if (settings.viewport?.width !== 1911 || settings.viewport.height !== 988 || settings.showScrollbars !== true) {
    throw new Error(`Test 21 Failed: candidate must replicate 1911x988 with a visible scrollbar gutter (${JSON.stringify(settings)})`);
  }
  const genEls = [el('q0.1', 'section', [0, 0, 1425, 900]), el('q0.1.0', 'h1', [98, 120, 1229, 96], { text: 'Title', ta: 'center' })];

  const mismatched = evaluateV3(ref, candTrace(genEls, { viewport: [1440, 900], layoutWidth: 1425 }));
  if (mismatched.verdict !== 'INVALID_EVALUATION_CONTEXT' || !mismatched.evaluation_context?.mismatches.includes('viewport.width')) {
    throw new Error(`Test 21 Failed: viewport mismatch must invalidate the evaluation, got ${mismatched.verdict}`);
  }
  const matched = evaluateV3(ref, candTrace(genEls.map((node) => ({ ...node, rect: node.id === 'q0.1' ? [0, 0, 1896, 900] : [98, 120, 1700, 96] }))));
  if (matched.verdict === 'INVALID_EVALUATION_CONTEXT' || matched.evaluation_context?.status !== 'VALID_UNVERIFIED') {
    throw new Error(`Test 21 Failed: matched viewport with unrecorded reference fields is VALID_UNVERIFIED, got ${matched.evaluation_context?.status}`);
  }
  if (!matched.evaluation_context.unverified.includes('userAgent')) {
    throw new Error('Test 21 Failed: fields the reference never recorded must be listed as unverified');
  }
  console.log('  ✓ Test 21: P0 context — 1440x900 vs 1911x988 → INVALID_EVALUATION_CONTEXT; identical viewport → VALID_UNVERIFIED (UA/DPR/fonts unrecorded in reference)');
}

// ── Test 22 (P1): text-align tak terukur ≠ 'left' ───────────────────────────
{
  const ref = refTrace([
    el('q0', 'html', [0, 0, 1896, 3000]),
    el('q0.1', 'section', [0, 0, 1896, 900]),
    el('q0.1.0', 'h1', [98, 120, 1700, 96], { text: 'Centered', ta: 'center', role: 'heading' }),
    el('q0.1.1', 'p', [98, 300, 1700, 40], { text: 'Body copy' }), // ta absen = 'start' (kontrak sensor v3)
  ]);
  const gen = (headingTa: string | undefined, bodyTa: string | undefined) => [
    el('q0.1', 'section', [0, 0, 1896, 900]),
    el('q0.1.0', 'h1', [98, 120, 1700, 96], { text: 'Centered', ...(headingTa ? { ta: headingTa } : {}) }),
    el('q0.1.1', 'p', [98, 300, 1700, 40], { text: 'Body copy', ...(bodyTa ? { ta: bodyTa } : {}) }),
  ];
  const alignViolations = (report: ReturnType<typeof evaluateV3>) =>
    report.topological_evaluation.violations.filter((v) => v.type === 'ALIGNMENT_INVERSION');

  const unmeasured = evaluateV3(ref, candTrace(gen(undefined, undefined), {}, { textAlign: 'none' }));
  if (alignViolations(unmeasured).length !== 0 || unmeasured.observability?.textAlign.coverage !== 0) {
    throw new Error(`Test 22 Failed: unmeasured candidate alignment must not be reported as inversion (coverage=${unmeasured.observability?.textAlign.coverage})`);
  }
  const correct = evaluateV3(ref, candTrace(gen('center', 'start')));
  if (alignViolations(correct).length !== 0 || correct.observability?.textAlign.coverage !== 1) {
    throw new Error(`Test 22 Failed: center/start measured on both arms must match ('start' ≡ 'left'), got ${JSON.stringify(alignViolations(correct))}`);
  }
  const broken = evaluateV3(ref, candTrace(gen('start', 'start')));
  const f1 = alignViolations(broken);
  if (f1.length !== 1 || !f1[0]!.target.endsWith('q0.1.0') || f1[0]!.expected !== 'text-align: center') {
    throw new Error(`Test 22 Failed: measured center→left must fire exactly once on the heading, got ${JSON.stringify(f1)}`);
  }
  console.log('  ✓ Test 22: P1 text-align — unmeasured candidate → no inversion (coverage 0); start≡left; real center→left fires once');
}

// ── Test 23 (P2): graf kanonik — internal atomik bukan simpul hilang ─────────
{
  const ref = refTrace([
    el('q0', 'html', [0, 0, 1896, 3000]),
    el('q0.1', 'header', [0, 0, 1896, 80]),
    el('q0.1.0', 'svg', [98, 26, 93, 15], { role: 'media', media: 1 }),
    el('q0.1.0.0', 'g', [98, 26, 93, 15]),
    el('q0.1.0.0.0', 'path', [98, 26, 93, 15]),
    el('q0.2', 'mux-player', [98, 200, 1700, 900], { role: 'media', media: 1, atomic: 1, shadow: 1 }),
    el('q0.2s.0', 'media-theme', [98, 200, 1700, 900]),
    el('q0.2s.0.1', 'video', [98, 200, 1700, 900], { role: 'media', media: 1 }),
    el('q0.3', 'p', [98, 1200, 800, 60], { text: 'Design a future so irresistible' }),
    el('q0.4', 'img', [98, 1300, 400, 300], { role: 'media', media: 1 }),
    el('q0.5', 'div', [0, 2990, 1896, 0]),
  ]);
  const gen = candTrace([
    el('q0', 'html', [0, 0, 1896, 3000]),
    el('q0.1', 'header', [0, 0, 1896, 80]),
    el('q0.1.0', 'svg', [98, 26, 93, 15]),
    el('q0.2', 'mux-player', [98, 200, 1700, 900]),
  ]);
  const report = evaluateV3(ref, gen);
  const missing = report.topological_evaluation.missing!;
  const types = report.topological_evaluation.violations.map((v) => v.type).sort();
  if (JSON.stringify(types) !== JSON.stringify(['MISSING_MEDIA_HOST', 'MISSING_SEMANTIC_NODE'])) {
    throw new Error(`Test 23 Failed: only the paragraph and the image are primary violations, got ${JSON.stringify(types)}`);
  }
  if (missing.atomic_internal.length !== 4 || missing.structural.join() !== 'q0.5') {
    throw new Error(`Test 23 Failed: svg/shadow internals → atomic_internal (4), empty div → structural, got ${JSON.stringify(missing)}`);
  }
  const cause = report.observability?.missing.find((entry) => entry.id === 'q0.3')?.cause;
  if (cause !== 'candidate-uninstrumented') {
    throw new Error(`Test 23 Failed: missing cause must come from the candidate data-node audit, got ${cause}`);
  }
  const audited = evaluateV3(ref, candTrace(gen.elements, {}, {
    dataNodes: { domCount: 6, domIds: ['q0', 'q0.1', 'q0.1.0', 'q0.2', 'q0.3', 'q0.5'], traced: 4, duplicates: [], rejected: [{ id: 'q0.3', reason: 'display-none' }, { id: 'q0.5', reason: 'zero-box' }] },
  }));
  const causes = Object.fromEntries(audited.observability!.missing.map((entry) => [entry.id, entry.cause]));
  if (causes['q0.3'] !== 'pruner:display-none' || causes['q0.4'] !== 'not-in-dom' || causes['q0.1.0.0.0'] !== 'atomic-internal') {
    throw new Error(`Test 23 Failed: per-id causes wrong: ${JSON.stringify(causes)}`);
  }
  console.log('  ✓ Test 23: P2 canonical graph — svg/shadow internals → MISSING_ATOMIC_INTERNAL (non-primary); p → MISSING_SEMANTIC_NODE; img → MISSING_MEDIA_HOST; causes per id');
}

// ── Test 24 (P3): F6 hanya setelah H-pass; clamp scrollLeft referensi ────────
{
  const range = 2142;
  // Referensi lama mencatat scrollLeft YANG DIMINTA sampai scrollWidth (4053).
  const refSeries = (x0: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let requested = 0; requested <= 4053; requested += 25) out.push([requested, x0 - Math.min(requested, range)]);
    return out.filter((point, index, all) => index === 0 || point[1] !== all[index - 1]![1]);
  };
  const genSeries = (x0: number, genRange: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let left = 0; left <= genRange; left += 25) out.push([left, x0 - left]);
    out.push([genRange, x0 - genRange]);
    return out;
  };
  const ref = refTrace([
    el('q0', 'html', [0, 0, 1896, 3000]),
    el('q0.1', 'div', [0, 900, 1911, 607], { hscroll: { sw: 4053, cw: 1911, sl: 0 } }),
    el('q0.1.0', 'img', [333, 1000, 362, 332], { role: 'media', media: 1, hx: { '0': refSeries(333) } }),
    el('q0.1.1', 'img', [711, 1000, 362, 332], { role: 'media', media: 1, hx: { '0': refSeries(711) } }),
  ]);
  const genEls = (withHx: boolean, genRange = range): CompactElement[] => [
    el('q0.1', 'div', [0, 900, 1911, 607], withHx ? { hscroll: { sw: 1911 + genRange, cw: 1911, sl: 0 } } : {}),
    el('q0.1.0', 'img', [333, 1000, 362, 332], withHx ? { hx: { '0': genSeries(333, genRange) } } : {}),
    el('q0.1.1', 'img', [711, 1000, 362, 332], withHx ? { hx: { '0': genSeries(711, genRange) } } : {}),
  ];
  const hpass = (scrollers: NonNullable<TraceObservability['hpass']>['scrollers']) => ({ hpass: { executed: true, stepPx: 25, windowScrollY: 0, scrollers } });
  const f6 = (report: ReturnType<typeof evaluateV3>) => report.kinematic_evaluation.violations.filter((v) => v.type === 'FROZEN_CONTAINER_F6');

  const unmeasured = evaluateV3(ref, candTrace(genEls(false)));
  if (f6(unmeasured).length !== 0 || unmeasured.kinematic_evaluation.horizontal?.status !== 'UNMEASURED' || unmeasured.verdict === 'PASS') {
    throw new Error(`Test 24 Failed: without an H-pass F6 must not be reported and PASS must not be claimed (${unmeasured.verdict})`);
  }
  const frozen = evaluateV3(ref, candTrace(genEls(false), {}, hpass([])));
  if (f6(frozen).length !== 1 || frozen.kinematic_evaluation.horizontal?.stimulus_coverage !== 1) {
    throw new Error('Test 24 Failed: H-pass ran and found no scroller → FROZEN_CONTAINER_F6');
  }
  const healthy = evaluateV3(ref, candTrace(genEls(true), {}, hpass([
    { id: 'q0.1', index: 0, sw: 1911 + range, cw: 1911, maxScrollLeft: range, frames: 88, contains: ['q0.1.0', 'q0.1.1'] },
  ])));
  const channel = healthy.kinematic_evaluation.horizontal!;
  if (f6(healthy).length !== 0 || channel.status !== 'OBSERVED' || (channel.score ?? 0) < 0.99 || channel.scrollers[0]!.elements_compared !== 2) {
    throw new Error(`Test 24 Failed: identical shelf response must score ~1 with no F6 (requested-scrollLeft clamp), got ${JSON.stringify(channel)}`);
  }
  const short = evaluateV3(ref, candTrace(genEls(true, 1200), {}, hpass([
    { id: 'q0.1', index: 0, sw: 3111, cw: 1911, maxScrollLeft: 1200, frames: 50, contains: ['q0.1.0', 'q0.1.1'] },
  ])));
  const shortChannel = short.kinematic_evaluation.horizontal!;
  if (!short.kinematic_evaluation.violations.some((v) => v.type === 'HORIZONTAL_RANGE_MISMATCH') || (shortChannel.score ?? 1) >= channel.score!) {
    throw new Error('Test 24 Failed: a shorter horizontal track must lower the channel score and report HORIZONTAL_RANGE_MISMATCH');
  }
  console.log(`  ✓ Test 24: P3 horizontal channel — no H-pass → UNMEASURED (no F6, no PASS); frozen → F6; matched shelf → score ${channel.score}; short track → ${shortChannel.score} + range mismatch`);
}

// ── Test 25: warna CSS Color 4 & label drift geometris vs inversi atribut ────
{
  const near = (a: string | undefined, b: string | undefined, max: number) => {
    const d = computeColorDistance(a, b);
    if (d === null || d > max) throw new Error(`Test 25 Failed: d(${a}, ${b}) = ${d}, expected <= ${max}`);
  };
  near('oklab(0.999994 0.0000455678 0.0000200868 / 0.4)', '#ffffff66', 0.01);
  near('oklab(0.976133 0.0000446737 0.0000195503 / 0.5)', '#f7f7f780', 0.01);
  near('oklch(0.628 0.2577 29.23)', 'rgb(255, 0, 0)', 0.01);
  near('lab(54.2917 80.8125 69.8851)', 'rgb(255, 0, 0)', 0.01); // CSS lab() = D50
  near('color(srgb 0 0.5 1 / 0.25)', 'rgba(0, 128, 255, 0.25)', 0.01);
  near('color(display-p3 0 0 1)', 'rgb(0, 0, 255)', 0.03);
  near(undefined, 'transparent', 0);
  if (parseColor('color(rec2020 1 0 0)') !== null || computeColorDistance('color(rec2020 1 0 0)', '#ff0000') !== null) {
    throw new Error('Test 25 Failed: an unsupported color space is unmeasured (null), not a maximal mismatch');
  }
  const report = evaluateSpatiotemporalV3({
    refNodes: [
      { id: 'col', tag: 'div', x: 0, y: 0, w: 400, h: 600 },
      { id: 'card', tag: 'div', x: 20, y: 10, w: 360, h: 300, bgColor: 'oklab(0.999994 0.0000455678 0.0000200868 / 0.4)' },
      { id: 'label', tag: 'p', x: 50, y: 400, w: 300, h: 20, text: 'Caption', textAlign: 'center' },
    ],
    genNodes: [
      { id: 'col', tag: 'div', x: 0, y: 0, w: 400, h: 600 },
      { id: 'card', tag: 'div', x: 60, y: 10, w: 360, h: 300, bgColor: '#ffffff66' },
      { id: 'label', tag: 'p', x: 90, y: 400, w: 300, h: 20, text: 'Caption', textAlign: 'center' },
    ],
    refTraj: [],
    genTraj: [],
  });
  const types = report.topological_evaluation.violations.map((v) => `${v.type}:${v.target}`).sort();
  if (JSON.stringify(types) !== JSON.stringify(['ALIGNMENT_DRIFT:div#card', 'ALIGNMENT_DRIFT:p#label'])) {
    throw new Error(`Test 25 Failed: box drift with matching text-align is ALIGNMENT_DRIFT, got ${JSON.stringify(types)}`);
  }
  if (report.appearance_evaluation.violations.length !== 0) {
    throw new Error(`Test 25 Failed: oklab white/0.4 equals #ffffff66, got ${JSON.stringify(report.appearance_evaluation.violations)}`);
  }
  console.log('  ✓ Test 25: CSS Color 4 spaces (oklab/oklch/lab/color()) parsed; unsupported → unmeasured; geometric drift labelled ALIGNMENT_DRIFT');
}

// ── Test 26: inherited media/icon color is not painted text color ───────────
{
  const ref = refTrace([
    el('q0', 'html', [0, 0, 1000, 1000]),
    el('svg-icon', 'svg', [20, 20, 18, 18], { role: 'media', style: { c: 'rgb(20, 7, 0)' } }),
    el('arrow-wrap', 'span', [50, 20, 16, 16], { role: 'typography' }),
  ]);
  const candidate = candTrace([
    el('q0', 'html', [0, 0, 1000, 1000]),
    el('svg-icon', 'img', [20, 20, 18, 18], { role: 'media', style: { c: '#140700' } }),
    el('arrow-wrap', 'div', [50, 20, 16, 16], { role: 'container', style: { c: '#140700' } }),
  ]);
  const report = evaluateV3(ref, candidate);
  if (report.appearance_evaluation.violations.some((violation) =>
    violation.target.includes('svg-icon') || violation.target.includes('arrow-wrap'))
  ) {
    throw new Error('Test 26 Failed: inherited media/empty-icon color must not be scored as painted text color');
  }
  console.log('  ✓ Test 26: inherited SVG/media and empty arrow-wrapper colors are excluded from text paint comparison');
}

// ── Test 27 (Tahap 6): kanal diagnostik lifecycle media ─────────────────────
{
  const HOST: [number, number, number, number] = [100, 200, 800, 450];
  const LOADING: [number, number, number, number] = [111, 116, 800, 450]; // host + (11, -84)
  // Kandidat kanonik ditandai marker DOM (`data-media-*` → mh/mp/mc) agar mode
  // render teramati eksplisit (Tahap 6.1).
  const mediaCluster = (
    hostRect: [number, number, number, number],
    contentRect: [number, number, number, number],
    states?: { host: CompactElement['states']; content: CompactElement['states'] },
  ): CompactElement[] => [
    el('q5.0.0.0', 'img', LOADING, { role: 'media', media: 1, mediaType: 'image', src: 'https://image.mux.com/ABC123/thumbnail.webp', mp: 1 }),
    el('q5.0.0.0#1', 'mux-player', hostRect, {
      role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1,
      src: 'https://stream.mux.com/ABC123.m3u8', poster: 'https://image.mux.com/ABC123/thumbnail.webp',
      mh: 1,
      ...(states ? { states: states.host } : {}),
    }),
    el('q5.0.0.0s.1.0', 'mux-video', contentRect, {
      role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1,
      src: 'https://stream.mux.com/ABC123.m3u8',
      mc: 1,
      ...(states ? { states: states.content } : {}),
    }),
  ];
  // Tahap 7.4: tandai elemen media referensi sebagai benar-benar siap
  // (vr/ic) agar gate per-pasangan aktif. Tanpa ini readiness = UNMEASURED.
  const markReady = (elements: CompactElement[]): CompactElement[] =>
    elements.map((element) => {
      const tag = element.tag.toLowerCase();
      if (tag === 'video' || tag === 'mux-video' || element.mediaType === 'video') return { ...element, vr: 4, vn: 2 };
      if (tag === 'img' || tag === 'picture' || tag === 'media-poster-image') return { ...element, ic: 1 };
      return element;
    });
  const mediaViolations = (report: ReturnType<typeof evaluateV3>): string[] =>
    (report.media_evaluation?.violations ?? []).map((violation) => violation.type);

  // A. Kandidat kanonik: host == content -> senyap, delta 0.
  const canonical = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST)]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST)]),
  );
  if (mediaViolations(canonical).length > 0 || canonical.media_evaluation?.diagnostics.host_content_delta_max !== 0) {
    throw new Error(`Test 27A Failed: canonical media must be silent, got ${JSON.stringify(mediaViolations(canonical))}`);
  }

  // B. Offset fase bocor ke layout (content bergeser 84px) -> MEDIA_HOST_MISALIGNMENT HIGH.
  const conflated = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...markReady(mediaCluster(HOST, HOST))]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, [100, 284, 800, 450])]),
  );
  const conflatedTypes = (conflated.media_evaluation?.violations ?? []);
  if (!conflatedTypes.some((violation) => violation.type === 'MEDIA_HOST_MISALIGNMENT' && violation.severity === 'HIGH')) {
    throw new Error(`Test 27B Failed: 84px host-content offset must fire MEDIA_HOST_MISALIGNMENT, got ${JSON.stringify(mediaViolations(conflated))}`);
  }
  if (conflated.verdict === 'PASS') {
    throw new Error('Test 27B Failed: HIGH media misalignment must block PASS');
  }

  // C. Host kandidat dipasang di geometri loading -> MEDIA_PHASE_CONFLATION.
  const phaseShifted = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST)]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(LOADING, HOST)]),
  );
  if (!mediaViolations(phaseShifted).includes('MEDIA_PHASE_CONFLATION')) {
    throw new Error(`Test 27C Failed: host at loading geometry must fire MEDIA_PHASE_CONFLATION, got ${JSON.stringify(mediaViolations(phaseShifted))}`);
  }

  // D. Motion decoupling: content bergerak lepas dari host -> MEDIA_MOTION_DECOUPLING MEDIUM.
  const movingStates = (hostLm: [number, number][], contentLm: [number, number][]) => ({
    host: hostLm.map((lm, index) => ({ s: index / 10, y: index * 100, v: 1 as const, lm })),
    content: contentLm.map((lm, index) => ({ s: index / 10, y: index * 100, v: 1 as const, lm })),
  });
  const decoupled = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, movingStates([[0, 0], [0, 100]], [[0, 0], [0, 100]]))]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, movingStates([[0, 0], [0, 100]], [[0, 0], [0, 140]]))]),
  );
  if (!mediaViolations(decoupled).includes('MEDIA_MOTION_DECOUPLING')) {
    throw new Error(`Test 27D Failed: divergent layer motion must fire MEDIA_MOTION_DECOUPLING, got ${JSON.stringify(mediaViolations(decoupled))}`);
  }

  // E. Tanpa media: kanal ada tapi kosong, tidak ada false positive.
  const noMedia = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000])]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000])]),
  );
  const noMediaEntries = noMedia.media_evaluation?.diagnostics.logical_media.length ?? 0;
  if (mediaViolations(noMedia).length > 0 || noMediaEntries !== 0) {
    throw new Error(`Test 27E Failed: media-free sites must not produce media diagnostics, got ${JSON.stringify(mediaViolations(noMedia))}`);
  }

  // F. Mode eksplisit: canonical kehilangan layer → violation; legacy tidak.
  const canonicalHostOnly = (extra: Partial<CompactElement> = {}): CompactElement =>
    el('q5.0.0.0#1', 'mux-player', HOST, {
      role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1,
      src: 'https://stream.mux.com/ABC123.m3u8', poster: 'https://image.mux.com/ABC123/thumbnail.webp',
      mh: 1, ...extra,
    });
  const contentLayer = (rect: [number, number, number, number] = HOST): CompactElement =>
    el('q5.0.0.0s.1.0', 'mux-video', rect, {
      role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1,
      src: 'https://stream.mux.com/ABC123.m3u8', mc: 1,
    });
  const posterLayer = (): CompactElement =>
    el('q5.0.0.0', 'img', LOADING, { role: 'media', media: 1, mediaType: 'image', src: 'https://image.mux.com/ABC123/thumbnail.webp', mp: 1 });
  const mediaRef = (): ProbeOutput => refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST)]);

  const contentMissing = evaluateV3(
    mediaRef(),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), canonicalHostOnly(), posterLayer()]),
  );
  const contentMissingTypes = contentMissing.media_evaluation?.violations ?? [];
  if (!contentMissingTypes.some((violation) => violation.type === 'MEDIA_CONTENT_MISSING' && violation.severity === 'HIGH')) {
    throw new Error(`Test 27F Failed: canonical content layer missing must fire MEDIA_CONTENT_MISSING, got ${JSON.stringify(mediaViolations(contentMissing))}`);
  }
  if (contentMissing.verdict === 'PASS') throw new Error('Test 27F Failed: missing canonical content must block PASS');

  const posterMissing = evaluateV3(
    mediaRef(),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), canonicalHostOnly(), contentLayer()]),
  );
  const posterViolation = posterMissing.media_evaluation?.violations.find((v) => v.type === 'MEDIA_FALLBACK_UNAVAILABLE');
  if (!posterViolation) {
    throw new Error(`Test 27F Failed: canonical poster layer missing must fire MEDIA_FALLBACK_UNAVAILABLE, got ${JSON.stringify(mediaViolations(posterMissing))}`);
  }
  // Fase 7.3: promosi dicabut (replay nondeterminism) → kembali diagnostik MEDIUM.
  if (posterViolation.severity !== 'MEDIUM') {
    throw new Error(`Test 27F Failed: fallback channel must be back to MEDIUM (diagnostic), got severity=${posterViolation.severity}`);
  }
  if (mediaViolations(posterMissing).includes('MEDIA_CONTENT_MISSING')) {
    throw new Error('Test 27F Failed: present content layer must not report content missing');
  }

  // G. Legacy eksplisit tidak dihukum; host hilang ditangkap kanal topologi.
  const legacy = evaluateV3(
    mediaRef(),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]),
      el('q5.0.0.0#1', 'video', HOST, { role: 'media', media: 1, mediaType: 'video', src: 'https://stream.mux.com/ABC123.m3u8' })]),
  );
  if (mediaViolations(legacy).length > 0 || legacy.media_evaluation?.diagnostics.logical_media[0]?.mode !== 'legacy') {
    throw new Error(`Test 27G Failed: explicit legacy arm must be silent, got ${JSON.stringify(mediaViolations(legacy))}`);
  }
  const hostMissing = evaluateV3(mediaRef(), candTrace([el('q0', 'html', [0, 0, 1911, 3000])]));
  const missingMediaHost = hostMissing.topological_evaluation.missing?.media_host ?? [];
  if (!missingMediaHost.includes('q5.0.0.0#1')) {
    throw new Error(`Test 27G Failed: canonical host missing must surface as MISSING_MEDIA_HOST, got ${JSON.stringify(missingMediaHost)}`);
  }

  // H. Grid progress berbeda (3 vs 2 state): garis linear yang sama → 0, bukan violation.
  const gridStates = (points: Array<[number, [number, number]]>): CompactElement['states'] =>
    points.map(([progress, lm], index) => ({ s: progress, y: index * 100, v: 1 as const, lm }));
  const unequal = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, {
      host: gridStates([[0, [0, 0]], [0.5, [0, 50]], [1, [0, 100]]]),
      content: gridStates([[0, [0, 0]], [0.5, [0, 50]], [1, [0, 100]]]),
    })]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, {
      host: gridStates([[0, [0, 0]], [1, [0, 100]]]),
      content: gridStates([[0, [0, 0]], [1, [0, 100]]]),
    })]),
  );
  if (mediaViolations(unequal).includes('MEDIA_MOTION_DECOUPLING')) {
    throw new Error(`Test 27H Failed: identical linear motion on different sampling grids must not decouple, got ${JSON.stringify(mediaViolations(unequal))}`);
  }
  const unequalDecoupled = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, {
      host: gridStates([[0, [0, 0]], [0.5, [0, 50]], [1, [0, 100]]]),
      content: gridStates([[0, [0, 0]], [0.5, [0, 50]], [1, [0, 100]]]),
    })]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mediaCluster(HOST, HOST, {
      host: gridStates([[0, [0, 0]], [1, [0, 100]]]),
      content: gridStates([[0, [0, 0]], [1, [0, 160]]]),
    })]),
  );
  if (!mediaViolations(unequalDecoupled).includes('MEDIA_MOTION_DECOUPLING')) {
    throw new Error(`Test 27H Failed: real decoupling on unequal grids must still fire, got ${JSON.stringify(mediaViolations(unequalDecoupled))}`);
  }

  console.log('  ✓ Test 27: media channel — canonical silent; 84px HIGH; conflation; unequal-grid motion; missing layers; legacy exempt; media-free clean');
}

// ── Test 28 (7.1): normalisasi id layer pada detektor collision ─────────────
{
  const H: [number, number, number, number] = [0, 0, 800, 450];
  const refVideo = (id: string): CompactElement => el(id, 'video', H, { role: 'media', media: 1, mediaType: 'video' });
  const canonHost = (id: string): CompactElement => el(id, 'mux-player', H, { role: 'media', media: 1, mediaType: 'video', mh: 1 });
  const canonContent = (id: string, rect: [number, number, number, number] = H): CompactElement =>
    el(id, 'video', rect, { role: 'media', media: 1, mediaType: 'video', mc: 1 });
  const canonPoster = (id: string): CompactElement =>
    el(id, 'img', H, { role: 'media', media: 1, mediaType: 'image', mp: 1 });
  const collisions = (report: ReturnType<typeof evaluateV3>): number =>
    (report.topological_evaluation.violations ?? []).filter((v) => v.type === 'COMPOUND_MEDIA_COLLISION').length;

  // (a) referensi menumpuk dua video → layering sah, layer __content tidak boleh dilaporkan.
  const layered = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), refVideo('q0.1.0'), refVideo('q0.1.1')]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), canonHost('q0.1.0'), canonContent('q0.1.0__content'), refVideo('q0.1.1')]),
  );
  if (collisions(layered) !== 0) {
    throw new Error(`Test 28a Failed: reference layering must suppress the normalized layer pair (got ${collisions(layered)})`);
  }

  // (b) referensi hanya satu video → tumpukan kandidat tetap dilaporkan (sensitivitas).
  const genuine = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), refVideo('q0.1.0')]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), canonHost('q0.1.0'), canonContent('q0.1.0__content'), refVideo('q0.1.1')]),
  );
  if (collisions(genuine) === 0) {
    throw new Error('Test 28b Failed: genuine stacking must still fire after normalization');
  }

  // (c) poster + content dari SATU logical media bukan collision.
  const sameMedia = evaluateV3(
    refTrace([el('q0', 'html', [0, 0, 1911, 3000]), refVideo('q0.1.0')]),
    candTrace([el('q0', 'html', [0, 0, 1911, 3000]), canonHost('q0.1.0'), canonPoster('q0.1.0__poster'), canonContent('q0.1.0__content')]),
  );
  if (collisions(sameMedia) !== 0) {
    throw new Error(`Test 28c Failed: layers of one logical media must be skipped (got ${collisions(sameMedia)})`);
  }
  console.log('  ✓ Test 28: collision detector normalizes layer ids — reference layering suppresses, genuine stacks fire, same-media layers skipped');
}

// ── Test 29 (7.3): motion via ax.t (transform-only) ────────────────────────
{
  const H: [number, number, number, number] = [0, 0, 800, 450];
  const cluster = (hostStates: any[], contentStates: any[]): CompactElement[] => [
    el('q0.1.0', 'mux-player', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/X.m3u8', mh: 1, states: hostStates }),
    el('q0.1.0s.1', 'mux-video', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/X.m3u8', mc: 1, states: contentStates }),
  ];
  const lm = (v: number) => [{ s: 0, y: 0, v: 1 as const, lm: [0, 0] }, { s: 1, y: 1000, v: 1 as const, lm: [0, v] }];
  const ax = (v: number) => [{ s: 0, y: 0, v: 1 as const, ax: { t: [0, 0, 0] } }, { s: 1, y: 1000, v: 1 as const, ax: { t: [0, v, 0] } }];
  const base = [el('q0', 'html', [0, 0, 1911, 3000])];
  const refCluster = cluster([{ s: 0, y: 0, v: 1 }], [{ s: 0, y: 0, v: 1 }]);

  // (a) content bergerak lewat ax.t, host diam → decoupling.
  const axDecoupled = evaluateV3(refTrace([...base, ...refCluster]), candTrace([...base, ...cluster(lm(100), ax(160))]));
  if (!(axDecoupled.media_evaluation?.violations ?? []).some((v) => v.type === 'MEDIA_MOTION_DECOUPLING')) {
    throw new Error(`Test 29a Failed: transform-only (ax) content motion must fire MEDIA_MOTION_DECOUPLING, got ${JSON.stringify((axDecoupled.media_evaluation?.violations ?? []).map((v) => v.type))}`);
  }
  // (b) ax yang sama pada keduanya → senyap.
  const axEqual = evaluateV3(refTrace([...base, ...refCluster]), candTrace([...base, ...cluster(ax(120), ax(120))]));
  if ((axEqual.media_evaluation?.violations ?? []).some((v) => v.type === 'MEDIA_MOTION_DECOUPLING')) {
    throw new Error('Test 29b Failed: equal ax motion must stay coupled');
  }
  console.log('  ✓ Test 29: motion coupling includes ax.t — transform-only decoupling fires, equal ax stays silent');
}

// ── Test 30 (7.3): expectedArm eksplisit (canonical tanpa marker = invalid) ─
{
  const H: [number, number, number, number] = [0, 0, 800, 450];
  const mkCluster = (): CompactElement[] => [
    el('q5.0.0.0', 'img', H, { role: 'media', media: 1, mediaType: 'image', src: 'https://image.mux.com/ABC123/thumbnail.webp', mp: 1 }),
    el('q5.0.0.0#1', 'mux-player', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8', mh: 1 }),
    el('q5.0.0.0s.1.0', 'mux-video', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8', mc: 1 }),
  ];
  const ref = refTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mkCluster()]);
  const canonical = candTrace([el('q0', 'html', [0, 0, 1911, 3000]), ...mkCluster()]);
  const markerStripped = candTrace([
    el('q0', 'html', [0, 0, 1911, 3000]),
    el('q5.0.0.0#1', 'mux-player', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8' }),
    el('q5.0.0.0s.1.0', 'mux-video', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8' }),
  ]);

  const invalid = evaluateV3(ref, markerStripped, { expectedArm: 'canonical' });
  if (!(invalid.media_evaluation?.violations ?? []).some((v) => v.type === 'MEDIA_ARM_INVALID' && v.severity === 'HIGH')) {
    throw new Error(`Test 30 Failed: canonical arm without host marker must fire MEDIA_ARM_INVALID, got ${JSON.stringify((invalid.media_evaluation?.violations ?? []).map((v) => v.type))}`);
  }
  const legacyOk = evaluateV3(ref, markerStripped, { expectedArm: 'legacy' });
  if ((legacyOk.media_evaluation?.violations ?? []).some((v) => v.type === 'MEDIA_ARM_INVALID')) {
    throw new Error('Test 30 Failed: legacy arm without marker must stay valid');
  }
  const canonicalOk = evaluateV3(ref, canonical, { expectedArm: 'canonical' });
  if ((canonicalOk.media_evaluation?.violations ?? []).some((v) => v.type === 'MEDIA_ARM_INVALID')) {
    throw new Error('Test 30 Failed: canonical arm with marker must not report ARM_INVALID');
  }
  console.log('  ✓ Test 30: expectedArm is explicit — canonical without host marker is invalid, legacy exempt');
}

// ── Test 31 (7.4): readiness per-media mengatur gate ───────────────────────
{
  const H: [number, number, number, number] = [0, 0, 800, 450];
  const mkCluster = (): CompactElement[] => [
    el('q5.0.0.0', 'img', H, { role: 'media', media: 1, mediaType: 'image', src: 'https://image.mux.com/ABC123/thumbnail.webp', mp: 1 }),
    el('q5.0.0.0#1', 'mux-player', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8', mh: 1 }),
    el('q5.0.0.0s.1.0', 'mux-video', H, { role: 'media', media: 1, mediaType: 'video', atomic: 1, shadow: 1, src: 'https://stream.mux.com/ABC123.m3u8', mc: 1 }),
  ];
  const markReady = (elements: CompactElement[]): CompactElement[] =>
    elements.map((element) => {
      const tag = element.tag.toLowerCase();
      if (tag === 'video' || tag === 'mux-video' || element.mediaType === 'video') return { ...element, vr: 4 };
      if (tag === 'img' || tag === 'picture') return { ...element, ic: 1 };
      return element;
    });
  const misaligned = (): CompactElement[] => {
    const cluster = mkCluster();
    cluster[2] = { ...cluster[2]!, rect: [0, 84, 800, 450] };
    return cluster;
  };
  const base = [el('q0', 'html', [0, 0, 1911, 3000])];

  const gated = evaluateV3(
    refTrace([...base, ...markReady(mkCluster())]),
    candTrace([...base, ...misaligned()]),
  );
  const gatedViolation = gated.media_evaluation?.violations.find((v) => v.type === 'MEDIA_HOST_MISALIGNMENT');
  if (!gatedViolation || gatedViolation.ungated) {
    throw new Error('Test 31 Failed: observed readiness must gate the HIGH misalignment violation');
  }
  if (!gated.media_evaluation?.diagnostics.readiness_counts || gated.media_evaluation.diagnostics.readiness_counts.observed !== 1) {
    throw new Error('Test 31 Failed: readiness_counts.observed must be 1 for the ready reference');
  }

  const unmeasured = evaluateV3(refTrace([...base, ...mkCluster()]), candTrace([...base, ...misaligned()]));
  const unmeasuredViolation = unmeasured.media_evaluation?.violations.find((v) => v.type === 'MEDIA_HOST_MISALIGNMENT');
  if (!unmeasuredViolation?.ungated) {
    throw new Error(`Test 31 Failed: legacy traces without readiness must emit ungated violations, got ${JSON.stringify(unmeasuredViolation)}`);
  }
  if ((unmeasured.media_evaluation?.diagnostics.readiness_counts.unmeasured ?? 0) !== 1) {
    throw new Error('Test 31 Failed: readiness_counts.unmeasured must be 1 for traces without per-media readiness');
  }

  const notReady = evaluateV3(
    refTrace([...base, ...mkCluster().map((element) => (element.mediaType === 'video' ? { ...element, vr: 0 } : element))]),
    candTrace([...base, ...misaligned()]),
  );
  const notReadyViolation = notReady.media_evaluation?.violations.find((v) => v.type === 'MEDIA_HOST_MISALIGNMENT');
  if (!notReadyViolation?.ungated || (notReady.media_evaluation?.diagnostics.readiness_counts.unobserved ?? 0) !== 1) {
    throw new Error('Test 31 Failed: observed-but-not-ready media must be UNOBSERVED and ungated');
  }
  console.log('  ✓ Test 31: per-media readiness gates HIGH violations — OBSERVED gates, UNOBSERVED/UNMEASURED stay diagnostic');
}

// ── Test 32 (Fase H): drift diukur dari PUSAT kotak, bukan tepi kiri ───────
// Busur aligned_center menegaskan perataan pusat: kotak yang diskalakan
// dengan tepat (pusat tetap, sisi kiri bergeser — tarot wits 954,1 vs 954,5)
// bukanlah misalignment. Geser rigid (ukuran sama) tetap menyala.
{
  const box = (id: string, x: number, y: number, w: number, h: number) => ({ id, tag: 'div', x, y, w, h });
  // Kasus skala-sepusat SERAGAM: pusat sama (200), tepi kiri beda 10 px,
  // aspek identik (1,0 → 1,0: bukan squash anisotropik).
  // Kontainer gen digeser agar busur putus (seperti fan-out stack).
  const scaled = evaluateSpatiotemporalV3({
    refNodes: [box('wrap', 0, 0, 400, 400), box('card', 150, 100, 100, 100)],
    genNodes: [box('wrap', 30, 0, 400, 400), box('card', 160, 100, 80, 80)],
    refTraj: [],
    genTraj: [],
  });
  const scaledDrift = scaled.topological_evaluation.violations.filter((v) => v.type === 'ALIGNMENT_DRIFT');
  if (scaledDrift.length !== 0) {
    throw new Error(`Test 32 Failed: same-center scaled box must not drift, got ${JSON.stringify(scaledDrift.map((v) => v.target))}`);
  }
  // Kontrol geser rigid: pusat beda 40 px → tetap ALIGNMENT_DRIFT.
  const shifted = evaluateSpatiotemporalV3({
    refNodes: [box('wrap', 0, 0, 400, 400), box('card', 150, 100, 100, 100)],
    genNodes: [box('wrap', 0, 0, 400, 400), box('card', 190, 100, 100, 100)],
    refTraj: [],
    genTraj: [],
  });
  if (!shifted.topological_evaluation.violations.some((v) => v.type === 'ALIGNMENT_DRIFT' && v.target === 'div#card')) {
    throw new Error('Test 32 Failed: rigid 40px shift must still be ALIGNMENT_DRIFT');
  }
  // Kotak terotasi (pusat sama, aspek terbalik 57×21 → 21×57, keluar dari
  // containment sehingga busur putus): SENGAJA tidak menyala di kanal ini —
  // pusatnya tepat (bukan misalignment); cacat ukurannya terpantau
  // diagnostik GEOMETRY_DISPLACEMENT (Δ36 > tol 8, Fase E), bukan gate drift.
  const rotated = evaluateSpatiotemporalV3({
    refNodes: [box('wrap', 1300, 3600, 100, 60), box('card', 1335, 3623, 57, 21)],
    genNodes: [box('wrap', 1300, 3600, 100, 60), box('card', 1354, 3606, 21, 57)],
    refTraj: [],
    genTraj: [],
  });
  if (rotated.topological_evaluation.violations.some((v) => v.type === 'ALIGNMENT_DRIFT' && v.target === 'div#card')) {
    throw new Error('Test 32 Failed: same-center rotated box must not be ALIGNMENT_DRIFT (geometry diagnostic covers size)');
  }
  console.log('  ✓ Test 32: drift from box centers — same-center scale is silent, rigid shift still fires');
}

console.log('[test] All metrics-v3 tests passed successfully!\n');
