import type { Metadata, Viewport } from 'next';
import { QueryProvider } from '../components/QueryProvider';
import { RealtimeProvider } from '../components/RealtimeProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'يمنا | YAMNA — منصة التواصل الاجتماعي اليمنية',
  description: 'منصة تواصل اجتماعي يمنية مستقلة تجمع اليمنيين داخل البلاد وخارجها — YAMNA Social Networking Platform',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'يمنا | YAMNA',
  },
};

export const viewport: Viewport = {
  themeColor: '#B20D3A',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <QueryProvider>
          <RealtimeProvider>{children}</RealtimeProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
