import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Navigation } from "@/components/Navigation";
import { SupabaseProvider } from "@/components/InstantProvider";
import { AccessProvider, type Me } from "@/components/access/AccessProvider";
import { getAccess } from "@/lib/access/server";
import { buildSidebar } from "@/lib/access/catalog";
import { cookies } from "next/headers";
import { parseTheme, THEME_INIT_SCRIPT, THEME_KEY } from "@/lib/theme";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "KCG Ventures ERP",
  description: "Production planning and costing ERP for BotanIQals + MiniLeaf",
};

// The first sidebar comes from the server (no flash of other features); the
// browser refreshes it from /api/account/me on each navigation.
async function initialAccess(): Promise<Me | null> {
  const { access } = await getAccess();
  if (!access?.active) return null;
  return {
    active: access.active,
    status: access.status,
    isAdmin: access.isAdmin,
    features: Array.from(access.features).sort(),
    roles: access.roles,
    firstName: access.firstName,
    lastName: access.lastName,
    fullName: access.fullName,
    accountId: access.accountId,
    sidebar: buildSidebar(access),
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const initial = await initialAccess();
  // The theme cookie lets the server paint the chosen theme first time (no
  // flash); the inline script then applies this browser's saved choice.
  const theme = parseTheme((await cookies()).get(THEME_KEY)?.value);
  return (
    <html lang="en" className={theme === "dark" ? "dark" : undefined} style={{ colorScheme: theme }} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        <SupabaseProvider>
          <AccessProvider initial={initial}>
            <div className="min-h-screen md:flex">
              <Navigation />
              <main className="flex-1 bg-page px-4 py-6 sm:px-6 lg:px-8">
                {children}
              </main>
            </div>
          </AccessProvider>
        </SupabaseProvider>
      </body>
    </html>
  );
}
