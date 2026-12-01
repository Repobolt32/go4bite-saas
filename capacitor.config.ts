import 'dotenv/config';
import type { CapacitorConfig } from '@capacitor/cli';

const serverUrl = process.env.CAPACITOR_SERVER_URL;
if (!serverUrl) {
  throw new Error(
    'CAPACITOR_SERVER_URL is unset. Set CAPACITOR_SERVER_URL in .env or environment ' +
      '(see .env.example). Dev builds must set http://localhost:3000/rider explicitly; ' +
      'production builds must set your deployed https URL.',
  );
}

const config: CapacitorConfig = {
  appId: process.env.CAPACITOR_APP_ID || 'com.resto.rider',
  appName: process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant Rider',
  webDir: 'out',
  server: {
    url: serverUrl,
    cleartext: false,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
    SplashScreen: {
      launchAutoHide: false,
    },
  },
};

export default config;
