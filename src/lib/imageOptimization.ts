const OPTIMIZABLE_IMAGE_HOSTS = [
  '.supabase.co',
  'images.unsplash.com',
  'unsplash.com',
  'picsum.photos',
  '.pexels.com',
  'pexels.com',
  '.pixabay.com',
];

export function canOptimizeImageSrc(src: string | null | undefined): boolean {
  if (!src) return false;
  if (src.startsWith('/') && !src.startsWith('//')) return true;
  try {
    const url = new URL(src);
    if (url.protocol !== 'https:') return false;
    return OPTIMIZABLE_IMAGE_HOSTS.some(
      (h) => url.hostname === h || url.hostname.endsWith(h)
    );
  } catch {
    return false;
  }
}
