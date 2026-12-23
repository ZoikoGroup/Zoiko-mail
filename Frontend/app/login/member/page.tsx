import { redirect } from "next/navigation";

/**
 * The former Member-only sign-in. /login is the Member sign-in now, so links
 * already handed out (bookmarks, invitation emails) redirect there on the
 * server.
 */
export default function RetiredMemberSignInPage(): never {
  redirect("/login");
}
