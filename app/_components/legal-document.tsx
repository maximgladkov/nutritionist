import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// btr.me/privacy, /terms and /support: the Markdown documents in content/legal, shown as they are
// written. Each page passes the date it last changed for the document's {{lastUpdated}}.

export type LegalDocumentName = "privacy-policy" | "support" | "terms-of-service";

export async function readLegalDocument(name: LegalDocumentName, lastUpdated: string): Promise<string> {
  const text = await readFile(join(process.cwd(), "content/legal", `${name}.md`), "utf8");
  return text.replaceAll("{{lastUpdated}}", lastUpdated);
}

// The document's first "# " heading, for the page title.
export function documentTitle(markdown: string, fallback: string): string {
  return /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim() ?? fallback;
}

export function LegalPage({ markdown }: { readonly markdown: string }) {
  return (
    <div className="bg-background text-foreground flex min-h-dvh flex-col">
      <header className="mx-auto flex h-16 w-full max-w-[1440px] items-center justify-between px-4 lg:h-[84px] lg:px-24">
        <a aria-label="Btr.me home" href="/">
          <img alt="Btr.me" className="block h-[26px] w-auto lg:h-[30px]" height={30} src="/logo-horizontal.png" width={105} />
        </a>
        <a className="text-accent-soft-foreground text-sm font-bold lg:text-[15px]" href="/#get">
          Get the app
        </a>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-6 pb-20 lg:pt-12 lg:pb-28">
        <article
          className="prose prose-btr prose-lg max-w-none prose-headings:font-display prose-headings:tracking-[-0.02em] prose-h1:text-4xl prose-h1:font-extrabold prose-h1:tracking-[-0.035em] lg:prose-h1:text-5xl prose-h2:mt-12 prose-h2:text-2xl prose-a:font-semibold prose-a:underline-offset-2 prose-li:my-1"
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </article>
      </main>
      <SiteFooter />
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-separator border-t">
      <div className="text-muted mx-auto flex w-full max-w-[1440px] flex-col items-center justify-between gap-3 px-4 pt-5 pb-6 text-[13px] lg:flex-row lg:px-24">
        <span>© {new Date().getFullYear()} Btr.me</span>
        <nav aria-label="Legal" className="flex gap-5 font-bold">
          <a className="hover:text-foreground" href="/privacy">
            Privacy
          </a>
          <a className="hover:text-foreground" href="/terms">
            Terms
          </a>
          <a className="hover:text-foreground" href="/support">
            Support
          </a>
        </nav>
      </div>
    </footer>
  );
}
