import type { Metadata } from "next";
import { Plus_Jakarta_Sans, Fira_Code } from "next/font/google";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { WebVitals } from "./web-vitals";
import "./globals.css";
import { restaurant } from "../../config/restaurant";

const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
});

const firaCode = Fira_Code({
  variable: "--font-fira-code",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: `${restaurant.name} | ${restaurant.tagline}`,
  description: restaurant.city
    ? `Order from ${restaurant.name} in ${restaurant.city}. Fresh food, lightning-fast delivery, secure payments.`
    : `Order from ${restaurant.name}. Fresh food, lightning-fast delivery, secure payments.`,
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${jakarta.variable} ${firaCode.variable}`} style={{ colorScheme: 'dark' }} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <WebVitals />
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
