import { config } from "dotenv";
import { parseArgs } from "node:util";
import { ouraWebhookRequest } from "../lib/oura.ts";

// Oura webhook subscriptions for the app (they belong to the Oura app, not to a user). Run after
// the API is deployed: Oura checks the callback address straight away. Subscriptions expire, so
// run `renew` before `expiration_time` (list shows it); syncing when the app opens covers any gap.
//
//   yarn oura:webhooks list
//   yarn oura:webhooks create [--origin https://btr.me]
//   yarn oura:webhooks renew
//   yarn oura:webhooks delete
//
// Needs OURA_CLIENT_ID, OURA_CLIENT_SECRET and OURA_WEBHOOK_TOKEN (from .env.local or the shell).
config({ path: ".env.local" });

const DATA_TYPES = ["daily_activity", "daily_sleep", "daily_readiness", "sleep"] as const;
const EVENT_TYPES = ["create", "update"] as const;

type Subscription = { callback_url: string; data_type: string; event_type: string; expiration_time: string; id: string };

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { origin: { type: "string" } },
  strict: true,
});
const command = positionals[0] ?? "list";
const origin = (values.origin ?? process.env.OURA_CALLBACK_ORIGIN ?? "https://btr.me").replace(/\/$/, "");
const callbackUrl = `${origin}/api/v1/integrations/oura/webhook`;

async function list(): Promise<Subscription[]> {
  return (await ouraWebhookRequest("GET", "/subscription")) as Subscription[];
}

if (command === "list") {
  for (const sub of await list()) {
    console.log(`${sub.id}  ${sub.event_type.padEnd(6)} ${sub.data_type.padEnd(16)} ${sub.expiration_time}  ${sub.callback_url}`);
  }
} else if (command === "create") {
  const token = process.env.OURA_WEBHOOK_TOKEN?.trim();
  if (!token) {
    console.error("Set OURA_WEBHOOK_TOKEN (the same value the API has).");
    process.exit(1);
  }
  const existing = await list();
  for (const dataType of DATA_TYPES) {
    for (const eventType of EVENT_TYPES) {
      const found = existing.find((sub) => sub.data_type === dataType && sub.event_type === eventType && sub.callback_url === callbackUrl);
      if (found) {
        console.log(`exists   ${eventType} ${dataType} (${found.id})`);
        continue;
      }
      const made = (await ouraWebhookRequest("POST", "/subscription", {
        callback_url: callbackUrl,
        data_type: dataType,
        event_type: eventType,
        verification_token: token,
      })) as Subscription;
      console.log(`created  ${eventType} ${dataType} (${made.id}, until ${made.expiration_time})`);
    }
  }
} else if (command === "renew") {
  for (const sub of await list()) {
    const renewed = (await ouraWebhookRequest("PUT", `/subscription/renew/${sub.id}`)) as Subscription;
    console.log(`renewed  ${sub.event_type} ${sub.data_type} until ${renewed.expiration_time}`);
  }
} else if (command === "delete") {
  for (const sub of await list()) {
    await ouraWebhookRequest("DELETE", `/subscription/${sub.id}`);
    console.log(`deleted  ${sub.event_type} ${sub.data_type} (${sub.id})`);
  }
} else {
  console.error(`Unknown command "${command}". Use list, create, renew or delete.`);
  process.exit(1);
}
