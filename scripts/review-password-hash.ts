import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { hashReviewPassword } from "../lib/api/review-accounts.ts";

// Prints a REVIEW_ACCOUNTS entry for an App Store review account. Without --password it makes
// up a strong one. Keep the password out of the repo: it goes in App Store Connect, the hash
// goes in the server's REVIEW_ACCOUNTS (comma-separated for several accounts).
//
//   yarn review:hash --email review@btr.me
const { values } = parseArgs({
  options: { email: { type: "string" }, password: { type: "string" } },
  strict: true,
});
const email = values.email?.trim().toLowerCase();
if (!email || !email.includes("@")) {
  console.error("Pass --email <address>.");
  process.exit(1);
}
const password = values.password ?? randomBytes(15).toString("base64url");
const hash = await hashReviewPassword(password);
console.log(`email:    ${email}`);
console.log(`password: ${password}`);
console.log(`REVIEW_ACCOUNTS entry: ${email}:${hash}`);
