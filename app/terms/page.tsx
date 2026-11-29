import type { Metadata } from "next";
import { documentTitle, LegalPage, readLegalDocument } from "@/app/_components/legal-document";

// When content/legal/terms-of-service.md last changed; update it with the document.
const LAST_UPDATED = "29 November 2026";

export async function generateMetadata(): Promise<Metadata> {
  const markdown = await readLegalDocument("terms-of-service", LAST_UPDATED);
  return {
    alternates: { canonical: "/terms" },
    description: "The terms for using Btr.me: the app, the website and the Telegram bot.",
    title: documentTitle(markdown, "Btr.me Terms of Service"),
  };
}

export default async function Page() {
  return <LegalPage markdown={await readLegalDocument("terms-of-service", LAST_UPDATED)} />;
}
