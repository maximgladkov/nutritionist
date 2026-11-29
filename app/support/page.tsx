import type { Metadata } from "next";
import { documentTitle, LegalPage, readLegalDocument } from "@/app/_components/legal-document";

// When content/legal/support.md last changed; update it with the document.
const LAST_UPDATED = "29 November 2026";

export async function generateMetadata(): Promise<Metadata> {
  const markdown = await readLegalDocument("support", LAST_UPDATED);
  return {
    alternates: { canonical: "/support" },
    description: "Help with Btr.me: signing in, subscriptions, deleting your account and contact.",
    title: documentTitle(markdown, "Btr.me Support"),
  };
}

export default async function Page() {
  return <LegalPage markdown={await readLegalDocument("support", LAST_UPDATED)} />;
}
