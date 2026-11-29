import { headers } from "next/headers";
import { publicAppOrigin } from "@/lib/app-url";

// This site's origin for absolute links (metadata, QR codes): AUTH_URL's, else the request's host.
export async function siteOrigin(): Promise<string> {
  const configured = publicAppOrigin();
  if (configured) {
    return configured;
  }
  const list = await headers();
  const host = list.get("x-forwarded-host") ?? list.get("host") ?? "btr.me";
  const proto = list.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
