#!/usr/bin/env node
/**
 * Stage 7 — media cohort selection.
 *
 * Classifies the recorded benchmark sites (runs/bench2, runs/bench) by media
 * profile so the generalization run can pick representatives per class:
 * native video, custom/shadow media, image-heavy, scroll-animation, static.
 *
 * Usage: node scripts/select-media-cohort.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'runs/stage7/media-cohort.json');
const SOURCES = ['runs/bench2', 'runs/bench'];

function classify(trace) {
  const elements = trace.elements ?? [];
  const profile = {
    elements: elements.length,
    nativeVideo: 0,
    customMedia: 0,
    shadowMedia: 0,
    images: 0,
    hscroll: 0,
    mediaNodes: 0,
    hasVideoCarrier: false,
    v3: Boolean(trace.metadata?.environment),
  };
  for (const element of elements) {
    const tag = String(element.tag ?? '').toLowerCase();
    const shadow = element.shadow === 1 || /(^|[.])s(.|$)/.test(String(element.id ?? '').replace(/^q/, ''));
    if (tag === 'video' && !shadow) profile.nativeVideo += 1;
    if (tag === 'mux-player' || tag === 'mux-video' || (tag.includes('-') && element.media)) profile.customMedia += 1;
    if (shadow && element.media) profile.shadowMedia += 1;
    if (tag === 'img') profile.images += 1;
    if (element.hscroll) profile.hscroll += 1;
    if (element.media) profile.mediaNodes += 1;
    if (element.mediaType === 'video' || tag === 'video' || tag === 'mux-video' || tag === 'mux-player') {
      profile.hasVideoCarrier = true;
    }
  }
  return profile;
}

function main() {
  const sites = [];
  for (const source of SOURCES) {
    const dir = path.join(ROOT, source);
    if (!fs.existsSync(dir)) continue;
    for (const slug of fs.readdirSync(dir)) {
      const tracePath = path.join(dir, slug, 'trace.json');
      if (!fs.existsSync(tracePath)) continue;
      try {
        const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
        sites.push({ slug, source, ...classify(trace) });
      } catch {
        /* unreadable trace */
      }
    }
  }

  const pick = (predicate, score, count = 3) =>
    sites.filter(predicate).sort((a, b) => score(b) - score(a)).slice(0, count).map((site) => site.slug);

  const cohort = {
    generatedAt: new Date().toISOString(),
    scanned: sites.length,
    classes: {
      nativeVideo: pick((site) => site.nativeVideo > 0 && site.customMedia === 0 && site.shadowMedia === 0,
        (site) => site.nativeVideo + site.mediaNodes),
      customMedia: pick((site) => site.customMedia > 0, (site) => site.customMedia + site.shadowMedia),
      shadowMedia: pick((site) => site.shadowMedia > 0, (site) => site.shadowMedia),
      imageHeavy: pick((site) => site.images >= 10 && !site.hasVideoCarrier, (site) => site.images),
      scrollAnimation: pick((site) => site.hscroll > 0, (site) => site.hscroll),
      staticControl: pick((site) => site.mediaNodes === 0 && site.elements > 0, (site) => site.elements),
    },
    profiles: sites,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(cohort, null, 2));
  console.log(`[cohort] scanned ${sites.length} sites -> ${path.relative(ROOT, OUT)}`);
  for (const [name, slugs] of Object.entries(cohort.classes)) {
    console.log(`[cohort] ${name.padEnd(16)}: ${slugs.join(', ') || '(none)'}`);
  }
}

main();
