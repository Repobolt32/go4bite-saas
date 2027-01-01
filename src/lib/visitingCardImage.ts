import {
  buildQrSvgPath,
  QR_QUIET_ZONE,
  type QrMatrix,
  type VisitingCardData,
} from '@/lib/visitingCard';

export const VISITING_CARD_SVG_WIDTH = 1050;
export const VISITING_CARD_SVG_HEIGHT = 600;

export interface BuildVisitingCardSvgOptions {
  socialLabels?: string[];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Split text into display lines, honouring explicit newlines first and then
 * wrapping long lines on word boundaries. Extra lines beyond maxLines are
 * truncated with an ellipsis on the final line.
 */
export function wrapCardText(text: string, maxChars: number, maxLines: number): string[] {
  const result: string[] = [];
  const paragraphs = text.split(/\r?\n/);

  for (const paragraph of paragraphs) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (result.length > 0 && result[result.length - 1] !== '') result.push('');
      continue;
    }

    let current = '';
    for (const word of words) {
      const chunks =
        word.length > maxChars
          ? word.match(new RegExp(`.{1,${maxChars}}`, 'g')) || [word]
          : [word];
      for (const chunk of chunks) {
        const candidate = current ? `${current} ${chunk}` : chunk;
        if (candidate.length <= maxChars) {
          current = candidate;
        } else {
          if (current) result.push(current);
          current = chunk;
        }
      }
    }
    if (current) result.push(current);
  }

  while (result.length > 0 && result[result.length - 1] === '') result.pop();
  if (result.length === 0) return [];
  if (result.length <= maxLines) return result;

  const clipped = result.slice(0, maxLines);
  const last = clipped[maxLines - 1];
  clipped[maxLines - 1] =
    last.length >= maxChars ? `${last.slice(0, Math.max(0, maxChars - 1))}…` : `${last}…`;
  return clipped;
}

function multilineText(
  lines: string[],
  x: number,
  firstY: number,
  lineHeight: number,
  attrs: string,
): string {
  if (lines.length === 0) return '';
  const tspans = lines
    .map((line, i) => `<tspan x="${x}" y="${firstY + i * lineHeight}">${escapeXml(line)}</tspan>`)
    .join('');
  return `<text ${attrs}>${tspans}</text>`;
}

function goldOrnament(y: number): string {
  return `<g transform="translate(469 ${y})" fill="none" aria-hidden="true">
    <path d="M4 8H42" stroke="#D4AF37" stroke-width="1.2"/>
    <path d="M70 8H108" stroke="#D4AF37" stroke-width="1.2"/>
    <path d="M56 2L62 8L56 14L50 8L56 2Z" stroke="#D4AF37" stroke-width="1.4" fill="#4A0E17"/>
    <circle cx="45" cy="8" r="2" fill="#D4AF37"/>
    <circle cx="67" cy="8" r="2" fill="#D4AF37"/>
  </g>`;
}

/**
 * Build a standalone SVG representation of the visiting card. Pure and
 * deterministic so it can feed both the canvas PNG export and tests without a
 * DOM screenshot dependency.
 */
export function buildVisitingCardSvg(
  card: VisitingCardData,
  qrMatrix: QrMatrix | null,
  options?: BuildVisitingCardSvgOptions,
): string {
  const nameLines = wrapCardText(card.name || 'Your Business Name', 20, 2);
  const addressLines = wrapCardText(
    card.displayAddress || 'Enter your business address',
    34,
    4,
  );
  const phone = card.formattedPhone || 'Your phone number';

  const nameFirstY = 190;
  const nameLineHeight = 62;
  const divider1Y = nameFirstY + (nameLines.length - 1) * nameLineHeight + 34;
  const phoneY = divider1Y + 58;
  const divider2Y = phoneY + 22;
  const addressFirstY = divider2Y + 48;

  const qrViewBoxSize = qrMatrix ? qrMatrix.size + QR_QUIET_ZONE * 2 : 0;
  const qrPath = qrMatrix ? buildQrSvgPath(qrMatrix) : '';

  const qrMarkup = qrMatrix
    ? `<svg x="745" y="160" width="240" height="240" viewBox="0 0 ${qrViewBoxSize} ${qrViewBoxSize}" shape-rendering="crispEdges">
        <rect width="${qrViewBoxSize}" height="${qrViewBoxSize}" fill="#ffffff"/>
        <path d="${qrPath}" fill="#1a060b"/>
      </svg>`
    : `<desc>Enter a valid 10-digit phone number to preview QR</desc>
      <text x="865" y="270" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="15" font-weight="600" fill="#64748b">
        <tspan x="865" y="270">Enter a valid 10-digit</tspan>
        <tspan x="865" y="292">phone number to preview QR</tspan>
      </text>`;

  const socialLabels = (options?.socialLabels ?? []).map((label) => label.trim()).filter(Boolean);
  const socialMarkup =
    socialLabels.length > 0
      ? `<text x="865" y="503" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#FBF5E6">${escapeXml(
          `Follow us: ${socialLabels.join(' · ')}`,
        )}</text>`
      : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${VISITING_CARD_SVG_WIDTH}" height="${VISITING_CARD_SVG_HEIGHT}" viewBox="0 0 ${VISITING_CARD_SVG_WIDTH} ${VISITING_CARD_SVG_HEIGHT}">
  <defs>
    <radialGradient id="card-bg" cx="30%" cy="25%" r="80%">
      <stop offset="0%" stop-color="#5C1420"/>
      <stop offset="65%" stop-color="#4A0E17"/>
      <stop offset="100%" stop-color="#370810"/>
    </radialGradient>
  </defs>
  <rect width="${VISITING_CARD_SVG_WIDTH}" height="${VISITING_CARD_SVG_HEIGHT}" fill="url(#card-bg)"/>
  <rect x="16" y="16" width="${VISITING_CARD_SVG_WIDTH - 32}" height="${VISITING_CARD_SVG_HEIGHT - 32}" fill="none" stroke="#D4AF37" stroke-opacity="0.8" stroke-width="1"/>
  <rect x="24" y="24" width="${VISITING_CARD_SVG_WIDTH - 48}" height="${VISITING_CARD_SVG_HEIGHT - 48}" fill="none" stroke="#D4AF37" stroke-opacity="0.45" stroke-width="1"/>
  ${goldOrnament(44)}
  ${multilineText(
    nameLines,
    80,
    nameFirstY,
    nameLineHeight,
    `font-family="Georgia, 'Times New Roman', serif" font-size="52" font-weight="700" fill="#FBF5E6" letter-spacing="1"`,
  )}
  <line x1="80" y1="${divider1Y}" x2="660" y2="${divider1Y}" stroke="#D4AF37" stroke-opacity="0.6" stroke-width="1"/>
  <circle cx="86" cy="${phoneY - 11}" r="7" fill="none" stroke="#D4AF37" stroke-width="2"/>
  <text x="110" y="${phoneY}" font-family="Helvetica, Arial, sans-serif" font-size="30" font-weight="500" fill="#FBF5E6" letter-spacing="1">${escapeXml(phone)}</text>
  <line x1="80" y1="${divider2Y}" x2="660" y2="${divider2Y}" stroke="#D4AF37" stroke-opacity="0.6" stroke-width="1"/>
  <circle cx="86" cy="${addressFirstY - 10}" r="5" fill="none" stroke="#D4AF37" stroke-width="2"/>
  ${multilineText(
    addressLines,
    110,
    addressFirstY,
    36,
    `font-family="Helvetica, Arial, sans-serif" font-size="25" fill="#F5EAD2"`,
  )}
  <rect x="730" y="145" width="270" height="270" rx="20" fill="#ffffff" stroke="#D4AF37" stroke-width="3"/>
  ${qrMarkup}
  <text x="865" y="466" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="13" font-weight="600" fill="#E6C875" letter-spacing="2.5">SCAN TO ORDER ON WHATSAPP</text>
  ${socialMarkup}
  ${goldOrnament(532)}
</svg>`;
}

/**
 * Rasterize an SVG string to a PNG Blob using the browser's Image + Canvas
 * APIs. Avoids adding a DOM-screenshot dependency (html-to-image) while still
 * producing a crisp 2x PNG for print.
 */
export async function svgToPngBlob(
  svg: string,
  width: number = VISITING_CARD_SVG_WIDTH,
  height: number = VISITING_CARD_SVG_HEIGHT,
  pixelRatio = 2,
): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('PNG export is only available in the browser.');
  }
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('PNG export requires URL.createObjectURL.');
  }

  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Failed to render card SVG.'));
      image.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D is not available in this browser.');
    }
    ctx.scale(pixelRatio, pixelRatio);
    ctx.drawImage(image, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result && result.size > 0) resolve(result);
        else reject(new Error('Card image export returned an empty file.'));
      }, 'image/png');
    });
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
