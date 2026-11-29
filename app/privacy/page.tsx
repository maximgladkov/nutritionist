import type { Metadata } from "next";
import { documentTitle, LegalPage, readLegalDocument } from "@/app/_components/legal-document";

// When content/legal/privacy-policy.md last changed; update it with the document.
const LAST_UPDATED = "29 November 2026";

export async function generateMetadata(): Promise<Metadata> {
  const markdown = await readLegalDocument("privacy-policy", LAST_UPDATED);
  return {
    alternates: { canonical: "/privacy" },
    description: "How Btr.me collects, uses and shares your information.",
    title: documentTitle(markdown, "Btr.me Privacy Policy"),
  };
}

export default async function Page() {
  return <LegalPage markdown={await readLegalDocument("privacy-policy", LAST_UPDATED)} />;
}
