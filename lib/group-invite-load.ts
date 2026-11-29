import { cache } from "react";
import { getGroupInvitePreview, getStaleGroupInvite, type GroupInvitePreview, type StaleGroupInvite } from "@/lib/groups";
import { isInviteToken } from "@/lib/groups-invite";

export type LoadedGroupInvite = {
  // The invite still works.
  readonly preview: GroupInvitePreview | null;
  // A personal invite that was used or cancelled (null for unknown or reset links).
  readonly stale: StaleGroupInvite | null;
};

// One lookup per request, shared by the invite page, its metadata and its preview image.
export const loadGroupInvite = cache(async (token: string): Promise<LoadedGroupInvite> => {
  if (!isInviteToken(token)) {
    return { preview: null, stale: null };
  }
  try {
    return { preview: await getGroupInvitePreview(token), stale: null };
  } catch {
    return { preview: null, stale: await getStaleGroupInvite(token).catch(() => null) };
  }
});
