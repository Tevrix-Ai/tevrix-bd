import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Tevrix Reach',
  description: 'Multi-channel outbound platform',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
