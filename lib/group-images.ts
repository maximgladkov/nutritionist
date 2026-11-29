import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./prisma.ts";
import { apiDeps } from "./api/deps.ts";
import { sniffImageMediaType } from "./image-bytes.ts";
import { GroupError, GROUP_IMAGE_MAX_BYTES, groupCoverBlobPath } from "./groups-core.ts";

export async function uploadGroupCover(input: {
  file: File;
  groupId: string;
}): Promise<{ imageBlobPath: string; imageUrl: string }> {
  if (input.file.size === 0 || input.file.size > GROUP_IMAGE_MAX_BYTES) {
    throw new GroupError("Choose a smaller image.");
  }
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const mediaType = sniffImageMediaType(bytes.subarray(0, 12));
  if (!mediaType) {
    throw new GroupError("Choose a JPEG, PNG, GIF, or WebP image.");
  }
  const blobPath = groupCoverBlobPath(input.groupId, mediaType, randomBytes(6).toString("hex"));
  // The store is private: the cover is served through /api/group-images (groupImageUrl).
  const uploaded = await apiDeps().blobs.put(blobPath, bytes, mediaType);
  return { imageBlobPath: uploaded.pathname, imageUrl: uploaded.url };
}

// Where apps and pages load a group's photo: our own route, which reads the private blob. A path on
// this site (the app puts its API host in front), whose last part changes with every new photo, so
// no phone or browser keeps the old one. A cover from when the store was public stays at its public
// address. "" when the group has no photo.
export function groupImageUrl(group: { id: string; imageUrl: string }): string {
  if (!group.imageUrl) return "";
  if (/^https:\/\/[^/]*public\.blob/u.test(group.imageUrl)) return group.imageUrl;
  const version = createHash("sha256").update(group.imageUrl).digest("hex").slice(0, 12);
  return `/api/group-images/${encodeURIComponent(group.id)}/${version}`;
}

// The group's photo as stored, for the public image route; null when there is none.
export async function readGroupCover(
  groupId: string,
): Promise<{ body: ReadableStream<Uint8Array>; contentType: string; version: string } | null> {
  const group = await prisma.group.findUnique({ select: { id: true, imageUrl: true }, where: { id: groupId } });
  if (!group?.imageUrl) return null;
  const stored = await apiDeps().blobs.read(group.imageUrl);
  if (!stored) return null;
  return { ...stored, version: groupImageUrl(group).split("/").pop() ?? "" };
}

// A cover that was replaced or removed; the group is saved either way.
export async function discardGroupCover(imageUrl: string): Promise<void> {
  if (!imageUrl) {
    return;
  }
  await apiDeps()
    .blobs.remove(imageUrl)
    .catch(() => undefined);
}
