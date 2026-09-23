import type { ProbeBridge } from './types.js';

export function installSomOverlay(): void {
  const NS = 'http://www.w3.org/2000/svg';
  const OVERLAY_ID = '__probe_som__';
  const PALETTE = ['#ff2d55', '#00d1ff', '#ffd60a', '#30d158', '#bf5af2', '#ff9f0a', '#5ac8fa', '#ff6482'];

  const bridge = (window.__PROBE__ ??= {} as ProbeBridge);
  bridge.elements = bridge.elements ?? [];

  const removeOverlay = (): void => {
    document.getElementById(OVERLAY_ID)?.remove();
  };

  const createRect = (
    svg: SVGSVGElement,
    attrs: Record<string, string | number>,
  ): SVGRectElement => {
    const rect = document.createElementNS(NS, 'rect');
    for (const [key, value] of Object.entries(attrs)) rect.setAttribute(key, String(value));
    svg.appendChild(rect);
    return rect;
  };

  const injectOverlay = (elements?: HTMLElement[]): void => {
    removeOverlay();
    const list = elements ?? bridge.elements ?? [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('id', OVERLAY_ID);
    svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.position = 'fixed';
    svg.style.inset = '0';
    svg.style.width = '100vw';
    svg.style.height = '100vh';
    svg.style.pointerEvents = 'none';
    svg.style.zIndex = '2147483647';

    for (let index = 0; index < list.length; index += 1) {
      const el = list[index];
      if (!el || !el.isConnected) continue;
      const id = `elem_${index}`;
      el.setAttribute('data-agent-id', id);

      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;

      const color = PALETTE[index % PALETTE.length] ?? '#ff2d55';
      const x = Math.round(r.left);
      const y = Math.round(r.top);
      const w = Math.round(r.width);
      const h = Math.round(r.height);

      createRect(svg, {
        x, y, width: w, height: h,
        fill: 'none',
        stroke: 'rgba(0,0,0,0.6)',
        'stroke-width': 3,
        rx: 3,
      });
      createRect(svg, {
        x, y, width: w, height: h,
        fill: 'none',
        stroke: color,
        'stroke-width': 1.5,
        rx: 3,
      });

      const label = `[${index}]`;
      const badgeWidth = label.length * 7.2 + 8;
      const badgeHeight = 15;
      const badgeY = Math.max(2, y >= badgeHeight + 3 ? y - badgeHeight - 3 : Math.min(y + 2, vh - badgeHeight - 2));
      const badgeX = Math.min(Math.max(x, 0), Math.max(0, vw - badgeWidth - 1));

      createRect(svg, {
        x: badgeX,
        y: badgeY,
        width: badgeWidth,
        height: badgeHeight,
        rx: 3,
        fill: 'rgba(10,10,12,0.88)',
        stroke: color,
        'stroke-width': 1,
      });

      const text = document.createElementNS(NS, 'text');
      text.setAttribute('x', String(badgeX + badgeWidth / 2));
      text.setAttribute('y', String(badgeY + badgeHeight / 2 + 0.5));
      text.setAttribute('fill', '#ffffff');
      text.setAttribute('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace');
      text.setAttribute('font-size', '10');
      text.setAttribute('font-weight', '700');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'middle');
      text.textContent = label;
      svg.appendChild(text);
    }

    document.documentElement.appendChild(svg);
  };

  bridge.injectOverlay = injectOverlay;
  bridge.removeOverlay = removeOverlay;
}
