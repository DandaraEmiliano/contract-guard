import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Contract Guard — Auditoria Contratual',
  description: 'Cockpit de auditoria contratual com motor determinístico e IA governada.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
