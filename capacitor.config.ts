import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.vjexa.app',
  appName: 'VJexa',
  webDir: 'dist',
  backgroundColor: '#0d0f12',
  server: {
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    backgroundColor: '#0d0f12',
    allowMixedContent: true,
  },
};

export default config;
