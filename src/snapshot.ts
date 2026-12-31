// A screenshot of part of the page, as a PNG, with no library: clone the element
// with every computed style written inline (so it needs no stylesheet), wrap it
// in an SVG <foreignObject>, draw that on a canvas, read the canvas back.
// Elements marked data-noshot (the screenshot button itself) are left out.
// What it can't carry: ::before / ::after content and external images.

/** copy each element's computed style onto its clone, depth first */
function inlineStyles(src: Element, dst: Element) {
  const cs = getComputedStyle(src);
  const st = (dst as HTMLElement | SVGElement).style;
  if (st) for (let i = 0; i < cs.length; i++) {
    const k = cs[i];
    st.setProperty(k, cs.getPropertyValue(k), cs.getPropertyPriority(k));
  }
  // a form field shows its live value, not the attribute it started with
  if (src instanceof HTMLInputElement) (dst as HTMLInputElement).setAttribute('value', src.value);
  const a = src.children, b = dst.children;
  for (let i = 0; i < a.length && i < b.length; i++) inlineStyles(a[i], b[i]);
}

/** the element as a PNG data URL, at the screen's pixel density */
export async function elementPng(el: HTMLElement, opts: { pad?: number; background?: string } = {}): Promise<string> {
  const pad = opts.pad ?? 16;
  const w = Math.ceil(Math.max(el.scrollWidth, el.getBoundingClientRect().width));
  const h = Math.ceil(Math.max(el.scrollHeight, el.getBoundingClientRect().height));
  const clone = el.cloneNode(true) as HTMLElement;
  inlineStyles(el, clone);
  clone.querySelectorAll('[data-noshot]').forEach((x) => x.remove());
  clone.removeAttribute('id');
  // a side panel is fixed-height, scrolled and slid in: the picture shows all of it, still, in place
  Object.assign(clone.style, { margin: '0', width: `${w}px`, height: 'auto', minHeight: '0', maxHeight: 'none', overflow: 'visible', maxWidth: 'none',
    position: 'static', transform: 'none', animation: 'none', boxShadow: 'none' });
  // the inner wrappers that scroll sideways show all their columns in the picture
  clone.querySelectorAll<HTMLElement>('*').forEach((x) => { if (x.style.overflowX === 'auto' || x.style.overflowX === 'scroll') x.style.overflowX = 'visible'; });

  const bg = opts.background || getComputedStyle(document.body).backgroundColor || '#fff';
  const W = w + pad * 2, H = h + pad * 2;
  const xml = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="${pad}" y="${pad}" width="${w}" height="${h}">${xml}</foreignObject></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();

  const scale = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas to draw on');
  ctx.scale(scale, scale);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** a PNG data URL onto the clipboard: tinyjs's native clipboard, else the browser's */
export async function copyPng(dataUrl: string): Promise<void> {
  try { await tiny.clipboard.write({ image: dataUrl }); return; } catch { /* outside tinyjs: fall back */ }
  const blob = await (await fetch(dataUrl)).blob();
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** screenshot an element onto the clipboard; resolves to its size, for the confirmation */
export async function copyScreenshot(el: HTMLElement): Promise<{ width: number; height: number }> {
  const url = await elementPng(el);
  await copyPng(url);
  return { width: el.scrollWidth, height: el.scrollHeight };
}
