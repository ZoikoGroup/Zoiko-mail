import type { Metadata } from "next";
import { EmbedFrame } from "@/components/public-alet/EmbedFrame";

export const metadata: Metadata = { title: "Zoiko Mail assistant", robots: { index: false, follow: false } };

/** The chatbot on its own, for the frame public/alet-widget.js adds to a website. */
export default function AletEmbedPage() {
  return <EmbedFrame />;
}
