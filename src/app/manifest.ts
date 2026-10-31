import type { MetadataRoute } from 'next';

const name = process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant Rider';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name,
    short_name: name,
    description: 'Delivery orders and rider tracking',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
