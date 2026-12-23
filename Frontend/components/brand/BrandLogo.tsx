import Image from "next/image";

/**
 * The Zoiko Mail wordmark, exactly as supplied, in every theme.
 *
 * Brand rule: the logo never changes with the theme. No recoloured "dark"
 * variant, no CSS filter, no inversion. The original navy ink would vanish
 * on a dark surface, so instead of altering the mark it sits on its own
 * white plate. The plate is part of the lockup and has no `dark:` styles:
 * light and dark mode render the same pixels.
 *
 * The plate's padding is the logo's clear space; the image keeps its
 * intrinsic 2111 × 274 aspect ratio, sized by height only.
 */

export const BRAND_WORDMARK_SRC = "/zoiko-wordmark.png";
const INTRINSIC_WIDTH = 2111;
const INTRINSIC_HEIGHT = 274;

interface BrandLogoProps {
  /** Height of the wordmark itself (Tailwind classes), e.g. "h-7 sm:h-8". */
  size?: string;
  /** Extra classes for the plate (spacing, shadow). */
  className?: string;
  priority?: boolean;
}

export function BrandLogo({ size = "h-7", className = "", priority = false }: BrandLogoProps) {
  return (
    <span
      data-brand-logo
      // A soft white badge with a hairline edge and a faint brand-blue glow:
      // it reads as part of the brand on the light page and as a lit badge on
      // the dark one, so it never looks like a pasted-on white box. Same
      // classes in both themes, so the logo renders the same pixels.
      className={`inline-flex shrink-0 items-center rounded-[0.85em] bg-[linear-gradient(180deg,#ffffff_0%,#f5f8fd_100%)] px-[0.95em] py-[0.6em] shadow-[0_0_0_1px_rgba(255,255,255,0.65),0_1px_2px_rgba(11,31,75,0.08),0_10px_28px_-12px_rgba(26,104,212,0.45)] ring-1 ring-inset ring-[rgba(11,31,75,0.06)] ${className}`}
    >
      <Image
        src={BRAND_WORDMARK_SRC}
        width={INTRINSIC_WIDTH}
        height={INTRINSIC_HEIGHT}
        alt="Zoiko Mail"
        priority={priority}
        // `filter-none` guards against any inherited theme filter; the mark is
        // never dimmed, tinted or inverted.
        className={`${size} w-auto max-w-none select-none [filter:none]`}
        draggable={false}
      />
    </span>
  );
}
