import { inviteImageAlt, inviteImageSize, renderInviteImage } from "./invite-og-image";

export const alt = inviteImageAlt;
export const size = inviteImageSize;
export const contentType = "image/png";

export default async function Image({ params }: { readonly params: Promise<{ readonly token: string }> }) {
  const { token } = await params;
  return renderInviteImage(token);
}
