import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: process.env.CAPACITOR_APP_ID || 'com.restaurant.rider',
  appName: process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant Rider',
  webDir: 'out',
  server: {
    url: process.env.CAPACITOR_SERVER_URL || 'http://localhost:3000/rider/login',
    cleartext: true,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
