import { readGroupCover } from "@/lib/group-images";

// A group's photo, for anyone with the link: the app's group screens and the web invite page. The
// blob store is private, so it's read here. `version` changes with every new photo, so a matching
// one is cached for good; an old link still gets the current photo, briefly cached.
export async function GET(_request: Request, context: { params: Promise<{ id: string; version: string }> }) {
  const { id, version } = await context.params;
  const cover = await readGroupCover(id);
  if (!cover) {
    return new Response("Not found", { status: 404 });
  }
  return new Response(cover.body, {
    headers: {
      "Cache-Control": version === cover.version ? "public, max-age=31536000, immutable" : "public, max-age=300",
      "Content-Type": cover.contentType,
    },
  });
}
