"use client";

import Image from "next/image";
import { BrandLogo } from "@/components/brand/BrandLogo";

interface AuthBrandProps {
  /** Smaller lockup for forms that already have a lot to fit in the card. */
  compact?: boolean;
}

/**
 * App icon over the wordmark, at the top of the sign-in card.
 *
 * The wordmark is the original logo in both themes (BrandLogo): never a
 * recoloured variant or a filter.
 */
export default function AuthBrand({ compact = false }: AuthBrandProps) {
  const iconSize = compact ? 52 : 72;

  return (
    <div className={`flex flex-col items-center ${compact ? "gap-2.5" : "gap-3"}`}>
      <Image
        src="/zoiko-icon.png"
        width={iconSize}
        height={iconSize}
        // Smaller on short screens so the form still fits without scrolling far.
        className={`rounded-2xl shadow-lg shadow-blue-600/25 ${compact ? "" : "[@media(max-height:760px)]:h-14 [@media(max-height:760px)]:w-14"} [@media(max-height:760px)]:rounded-xl`}
        alt=""
        priority
      />
      <BrandLogo size={compact ? "h-5" : "h-6"} className="text-sm" priority />
    </div>
  );
}
