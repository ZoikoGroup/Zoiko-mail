import { IBM_Plex_Sans, Plus_Jakarta_Sans } from "next/font/google";

/**
 * The sign-in screens' two faces, matching the login design: a tight
 * geometric display face for headlines and a humanist sans for everything
 * else.
 *
 * Scoped to the auth layout through CSS variables rather than set on <body>,
 * so the rest of the app keeps its system font stack. next/font self-hosts
 * both files, so no request goes to Google at runtime.
 */
export const authDisplayFont = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["700", "800"],
  variable: "--font-auth-display",
  display: "swap",
});

export const authBodyFont = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-auth-body",
  display: "swap",
});
