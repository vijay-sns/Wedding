import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Keepsake · Create a Memory Tribute",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <div className="logo">
            Keep<span>sake</span>
          </div>
          <nav>
            <a href="#">How it works</a>
            <a href="#">Examples</a>
            <a href="#">Help</a>
          </nav>
        </header>

        {children}

        <footer>Made with care · Keepsake</footer>
      </body>
    </html>
  );
}
