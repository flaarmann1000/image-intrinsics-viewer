import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Decomposition Viewer",
  description: "Viewer for synthetic CT / Phong study exports"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
