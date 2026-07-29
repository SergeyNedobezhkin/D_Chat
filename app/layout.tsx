import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";
import "./welcome.css";
import { PwaRegister } from "./pwa-register";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport = {
  colorScheme: "dark",
  themeColor: "#07101c",
};

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const forwardedHost = requestHeaders
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const requestHost = forwardedHost ?? requestHeaders.get("host") ?? "";
  const safeHost =
    /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(requestHost) ||
    /^\[[0-9a-f:]+\](?::\d{1,5})?$/i.test(requestHost)
      ? requestHost
      : "localhost:3000";
  const forwardedProtocol = requestHeaders
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  const protocol =
    forwardedProtocol === "http" || forwardedProtocol === "https"
      ? forwardedProtocol
      : /^(localhost|127\.0\.0\.1|\[::1\])(?::|$)/.test(safeHost)
        ? "http"
        : "https";
  const metadataBase = new URL(`${protocol}://${safeHost}`);
  const socialImageUrl = new URL("/og-release-v2.png", metadataBase).toString();

  return {
    metadataBase,
    applicationName: "D_Chat",
    title: {
      default: "D_Chat — защищённая корпоративная связь",
      template: "%s · D_Chat",
    },
    description:
      "Корпоративный PWA-мессенджер со звонками, клиентскими чатами, гибкими профилями и CRM-контекстом.",
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: "D_Chat",
    },
    formatDetection: {
      telephone: false,
    },
    icons: {
      icon: [
        { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
      apple: [
        {
          url: "/icons/apple-touch-icon.png",
          sizes: "180x180",
          type: "image/png",
        },
      ],
    },
    openGraph: {
      type: "website",
      locale: "ru_RU",
      title: "D_Chat",
      description: "Командная связь, звонки и клиентские чаты в одном пространстве.",
      siteName: "D_Chat",
      images: [
        {
          url: socialImageUrl,
          width: 1730,
          height: 909,
          alt: "D_Chat — корпоративная связь нового поколения",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "D_Chat",
      description: "Командная связь, звонки и клиентские чаты в одном пространстве.",
      images: [socialImageUrl],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
