'use client';

export async function hideRiderSplash(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const { SplashScreen } = await import('@capacitor/splash-screen');
    await SplashScreen.hide();
  } catch {
    // Graceful no-op on web browsers or non-Capacitor runtimes
  }
}

