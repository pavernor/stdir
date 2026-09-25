import type { Page } from 'playwright';

export interface TextOverflowReport {
  textNodes: number;
  overflowing: number;
}

/**
 * Count clipping on nodes that own text, not every instrumented ancestor.
 * `innerText` propagates all descendant content to containers and generated
 * transform wrappers (many intentionally have a 0×0 box), making a naive
 * scrollWidth/scrollHeight comparison report inherited descendant overflow as
 * hundreds of false positives.
 */
export async function collectTextOverflow(page: Page, selector: string): Promise<TextOverflowReport> {
  return page.evaluate((querySelector: string) => {
    let textNodes = 0;
    let overflowing = 0;
    for (const el of Array.from(document.querySelectorAll(querySelector))) {
      const directText = Array.from(el.childNodes).some(
        (node) => node.nodeType === Node.TEXT_NODE && Boolean(node.nodeValue?.trim()),
      );
      if (!directText) continue;
      textNodes += 1;
      if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 4) overflowing += 1;
    }
    return { textNodes, overflowing };
  }, selector);
}
