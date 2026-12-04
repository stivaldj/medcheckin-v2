import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import './globals.css';

/* Duas famílias com papéis distintos: sans para o que uma pessoa escreveu, mono para o que
   o sistema mediu (horários, escalas, contagens). É a regra "nenhum número sem fonte" visível.
   Arquivos no repo (app/fonts, licença OFL ao lado), não no Google Fonts: o build não pode
   depender de rede — em 04/12 o build da produção caiu por timeout no fonts.googleapis.com. */
const sans = localFont({
  src: './fonts/instrument-sans-latin-wght-normal.woff2',
  weight: '400 700',
  style: 'normal',
  display: 'swap',
  variable: '--font-sans',
});
const mono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  display: 'swap',
  variable: '--font-mono',
});

export const metadata = { title: 'MedCheck-in', description: 'Monitorização de pacientes' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      {/* suppressHydrationWarning no body: extensões de navegador (Kapture, gerenciadores de
          senha, Grammarly) injetam classes no <body> antes do React hidratar. A className aqui
          é literal estática — não há divergência possível vinda do nosso lado, então suprimir
          não esconde bug nenhum nosso. O <html> tem o seu por causa do theme-init.js, e o
          atributo não cascateia para os filhos. */}
      <body
        className="min-h-screen bg-background text-foreground antialiased"
        suppressHydrationWarning
      >
        {/* tema claro/escuro pela preferência do sistema; síncrono de propósito: roda antes da
            pintura para a página não piscar clara no escuro */}
        <script src="/theme-init.js" />
        {children}
      </body>
    </html>
  );
}
