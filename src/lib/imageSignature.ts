/**
 * VC-6.4: content-type and filename are attacker-controlled. Detect the real
 * raster format from magic bytes before anything reaches storage.
 */
export type DetectedImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(buffer: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buffer.length < offset + bytes.length) return false;
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function asciiAt(buffer: Uint8Array, offset: number, length: number): string {
  if (buffer.length < offset + length) return '';
  return String.fromCharCode(...buffer.subarray(offset, offset + length));
}

function isAvif(buffer: Uint8Array): boolean {
  if (asciiAt(buffer, 4, 4) !== 'ftyp') return false;
  // Major brand plus the compatible-brands list, all 4-byte ISO BMFF brands.
  for (let offset = 8; offset + 4 <= Math.min(buffer.length, 40); offset += 4) {
    const brand = asciiAt(buffer, offset, 4);
    if (brand === 'avif' || brand === 'avis') return true;
  }
  return false;
}

export function detectImageType(buffer: Uint8Array): DetectedImageType | null {
  if (startsWith(buffer, PNG_SIGNATURE)) return 'image/png';
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (asciiAt(buffer, 0, 4) === 'RIFF' && asciiAt(buffer, 8, 4) === 'WEBP') return 'image/webp';
  if (isAvif(buffer)) return 'image/avif';
  return null;
}

export function extensionForImageType(type: DetectedImageType): string {
  switch (type) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/avif':
      return 'avif';
  }
}
