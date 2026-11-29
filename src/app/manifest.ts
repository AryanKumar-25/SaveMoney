import { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SaveMoney - Personal Spending Tracker',
    short_name: 'SaveMoney',
    description: 'Smart Indian Spending Tracker: Safe-to-spend today, monthly budget & SMS expense parsing',
    start_url: '/',
    display: 'standalone',
    background_color: '#F5F1E8',
    theme_color: '#2F6B4F',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
      {
        src: '/icon',
        sizes: '64x64',
        type: 'image/png',
      },
    ],
    shortcuts: [
      {
        name: 'Voice expense',
        short_name: 'Voice',
        description: 'Log an expense using voice recognition',
        url: '/?voice=1',
        icons: [
          {
            src: '/icon.svg',
            sizes: 'any',
          },
        ],
      },
    ],
  };
}
