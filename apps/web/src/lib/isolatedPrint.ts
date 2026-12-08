import type { PaperSize } from './customization.tsx';

/**
 * Prints an HTML fragment inside an isolated, clean, white RTL iframe document
 * so printing NEVER captures dark mode, viewport zoom, scrollbars, or app chrome
 * ("no screenshot printing" — 100% vector text, borders, and repeating table headers).
 */
export function printIsolatedHtml(sheetHtml: string, docTitle: string, paper: PaperSize = 'A4'): void {
  const existing = document.getElementById('pm-isolated-print-frame');
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id = 'pm-isolated-print-frame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = win?.document;
  if (!win || !doc) {
    window.print();
    return;
  }

  // Clone loaded @fontsource / Tailwind stylesheets so Arabic fonts & utility classes render identically in vector
  const styleLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((el) => el.outerHTML)
    .join('\n');

  const pageCss =
    paper === 'THERMAL'
      ? '@page { size: 80mm auto; margin: 3mm; } body { max-width: 76mm; margin: 0 auto; font-size: 11px !important; }'
      : paper === 'A5'
        ? '@page { size: A5; margin: 7mm; } body { max-width: 140mm; margin: 0 auto; font-size: 12px !important; }'
        : '@page { size: A4; margin: 9mm; } body { font-size: 12.5px !important; }';

  doc.open();
  doc.write(`<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>${docTitle.replace(/</g, '&lt;')}</title>
  ${styleLinks}
  <style>
    ${pageCss}
    html, body {
      direction: rtl !important;
      background: #ffffff !important;
      color: #0f172a !important;
      font-family: 'Cairo', 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      zoom: 1 !important;
      margin: 0;
      padding: 0;
    }
    * { box-sizing: border-box; }
    table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
    tr { page-break-inside: avoid; break-inside: avoid; }
    .no-print { display: none !important; }
  </style>
</head>
<body>
  <div id="pm-vector-sheet">${sheetHtml}</div>
</body>
</html>`);
  doc.close();

  const trigger = () => {
    try {
      win.focus();
      win.print();
    } finally {
      setTimeout(() => {
        iframe.remove();
      }, 2500);
    }
  };

  if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
    doc.fonts.ready.then(() => setTimeout(trigger, 120)).catch(() => setTimeout(trigger, 150));
  } else {
    setTimeout(trigger, 180);
  }
}
