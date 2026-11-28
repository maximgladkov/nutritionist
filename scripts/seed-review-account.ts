import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

// Fills the App Store review account with a lived-in week: a US, English-language profile, goals,
// two weeks of weights, a week of meals and Apple Health activity, saved meals, and a coach's group
// with a notice and a comment on yesterday. It goes through the API's own route handlers
// in-process, so the data is what the app itself would write.
//
// Runs against whatever DATABASE_URL points at. Without --yes it only prints the target and
// exits. Safe to run again: it only touches its own accounts and fills what's missing, and the
// meals follow today's date, so run it again right before submitting a build.
//
//   DATABASE_URL=postgres://… yarn review:seed --email demo@btr.me          # shows the target
//   DATABASE_URL=postgres://… yarn review:seed --email demo@btr.me --yes    # writes
//
// The review account needs no password here; it signs in through REVIEW_ACCOUNTS
// (yarn review:hash). The coach and the other members are @example.com accounts nobody signs in to.

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    timezone: { default: "America/Los_Angeles", type: "string" },
    yes: { default: false, type: "boolean" },
  },
  strict: true,
});
const reviewEmail = values.email?.trim().toLowerCase();
if (!reviewEmail || !reviewEmail.includes("@")) {
  console.error("Pass --email <the review account's address>.");
  process.exit(1);
}

// .env.local may set an Accelerate URL, which would win over the DATABASE_URL given here.
// dotenv never overrides variables that are already set, even when empty.
process.env.PRISMA_ACCELERATE_URL ??= "";
process.env.PRISMA_DATABASE_URL ??= "";
// Tokens only live inside this process, so any secret works when none is configured.
process.env.AUTH_SECRET ||= randomBytes(32).toString("hex");

const { prisma } = await import("../lib/prisma.ts");
const { resolveRuntimeDatabaseUrl } = await import("../lib/prisma-url.ts");
const { handleApiRequest } = await import("../lib/api/index.ts");
const { setApiDeps } = await import("../lib/api/deps.ts");
const { issueTokens, revokeRefreshToken } = await import("../lib/api/tokens.ts");
const { ensureEmailIdentity } = await import("../lib/identity.ts");
const { createGroup, joinGroupByToken } = await import("../lib/groups.ts");

const target = new URL(resolveRuntimeDatabaseUrl());
console.log(`Database: ${target.hostname}${target.pathname}`);
console.log(`Review account: ${reviewEmail} (${values.timezone})`);
if (!values.yes) {
  console.log("Nothing written. Run again with --yes to seed this database.");
  process.exit(0);
}

// No pushes, AI matching or embeddings: the foods below carry their own nutrition.
const background: Promise<void>[] = [];
setApiDeps({
  background: (task) => {
    background.push(task().catch((error: unknown) => console.warn("background task failed", error)));
  },
  embedDocuments: async () => [],
  embedTexts: async () => [],
  pickMatches: async (questions) => questions.map(() => null),
  sendPush: async () => undefined,
});

type Person = { email: string; name: string; refreshToken: string; token: string; userId: string };

async function call<T>(method: string, path: string, token: string, body?: unknown): Promise<T> {
  const response = await handleApiRequest(
    new Request(`http://localhost/api/v1${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      method,
    }),
  );
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} → ${response.status} ${text}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

// Signs a demo account in the way the email code does, without the email.
async function person(email: string, name: string, profile: Record<string, unknown>): Promise<Person> {
  const now = new Date();
  const user = await prisma.user.upsert({
    create: { email, emailVerified: now },
    update: {},
    where: { email },
  });
  await ensureEmailIdentity(user.id, email);
  const tokens = await issueTokens(user.id, "Review seed");
  const me = await call<{ name: string | null }>("GET", "/me", tokens.accessToken);
  // Demo accounts are American and in English, whatever the server would guess.
  await call("PATCH", "/me", tokens.accessToken, { country: "US", locale: "en", ...(me.name ? {} : { name, ...profile }) });
  return { email, name, refreshToken: tokens.refreshToken, token: tokens.accessToken, userId: user.id };
}

type Nutrition = { carbohydrates100g: number; energyKcal100g: number; fat100g: number; proteins100g: number };
const FOODS: Record<string, [name: string, grams: number, per100: Nutrition]> = {
  almonds: ["Almonds", 28, { carbohydrates100g: 22, energyKcal100g: 579, fat100g: 50, proteins100g: 21 }],
  apple: ["Apple", 180, { carbohydrates100g: 14, energyKcal100g: 52, fat100g: 0.2, proteins100g: 0.3 }],
  avocadoToast: ["Avocado toast", 160, { carbohydrates100g: 22, energyKcal100g: 210, fat100g: 11, proteins100g: 5.5 }],
  banana: ["Banana", 120, { carbohydrates100g: 23, energyKcal100g: 89, fat100g: 0.3, proteins100g: 1.1 }],
  berries: ["Mixed berries", 100, { carbohydrates100g: 12, energyKcal100g: 50, fat100g: 0.3, proteins100g: 0.7 }],
  broccoli: ["Steamed broccoli", 120, { carbohydrates100g: 7, energyKcal100g: 35, fat100g: 0.4, proteins100g: 2.4 }],
  burrito: ["Chicken burrito bowl", 420, { carbohydrates100g: 15, energyKcal100g: 145, fat100g: 5, proteins100g: 10 }],
  chicken: ["Grilled chicken breast", 160, { carbohydrates100g: 0, energyKcal100g: 165, fat100g: 3.6, proteins100g: 31 }],
  coffee: ["Latte with oat milk", 350, { carbohydrates100g: 5.4, energyKcal100g: 38, fat100g: 1.5, proteins100g: 0.9 }],
  eggs: ["Scrambled eggs", 130, { carbohydrates100g: 1.6, energyKcal100g: 149, fat100g: 11, proteins100g: 10 }],
  granola: ["Granola", 45, { carbohydrates100g: 64, energyKcal100g: 471, fat100g: 20, proteins100g: 10 }],
  oats: ["Overnight oats", 250, { carbohydrates100g: 18, energyKcal100g: 120, fat100g: 3.5, proteins100g: 5 }],
  pasta: ["Whole wheat pasta with tomato sauce", 330, { carbohydrates100g: 24, energyKcal100g: 130, fat100g: 2.5, proteins100g: 5 }],
  proteinBar: ["Protein bar", 60, { carbohydrates100g: 38, energyKcal100g: 350, fat100g: 12, proteins100g: 33 }],
  quinoa: ["Quinoa salad", 250, { carbohydrates100g: 17, energyKcal100g: 120, fat100g: 4.5, proteins100g: 4 }],
  rice: ["Brown rice", 180, { carbohydrates100g: 23, energyKcal100g: 112, fat100g: 0.9, proteins100g: 2.3 }],
  salmon: ["Baked salmon", 150, { carbohydrates100g: 0, energyKcal100g: 208, fat100g: 13, proteins100g: 20 }],
  sandwich: ["Turkey sandwich", 230, { carbohydrates100g: 24, energyKcal100g: 210, fat100g: 6, proteins100g: 14 }],
  sweetPotato: ["Roasted sweet potato", 200, { carbohydrates100g: 21, energyKcal100g: 90, fat100g: 0.2, proteins100g: 2 }],
  tofu: ["Tofu stir-fry with vegetables", 350, { carbohydrates100g: 8, energyKcal100g: 110, fat100g: 6, proteins100g: 8 }],
  yogurt: ["Greek yogurt", 170, { carbohydrates100g: 4, energyKcal100g: 97, fat100g: 5, proteins100g: 9 }],
};

const item = (key: keyof typeof FOODS) => {
  const [name, amount, nutrimentsPer100g] = FOODS[key]!;
  return { amount, name, nutrimentsPer100g, unit: "g" as const };
};

type Label = "breakfast" | "dinner" | "lunch" | "snack";
// Seven days of eating, today last. Today has breakfast and lunch, so there's something left to log.
const WEEK: Partial<Record<Label, (keyof typeof FOODS)[]>>[] = [
  { breakfast: ["oats", "berries", "coffee"], dinner: ["salmon", "rice", "broccoli"], lunch: ["burrito"], snack: ["apple", "almonds"] },
  { breakfast: ["eggs", "avocadoToast"], dinner: ["pasta"], lunch: ["sandwich", "apple"], snack: ["proteinBar"] },
  { breakfast: ["yogurt", "granola", "berries"], dinner: ["tofu", "rice"], lunch: ["quinoa", "chicken"], snack: ["banana"] },
  { breakfast: ["oats", "banana", "coffee"], dinner: ["chicken", "sweetPotato", "broccoli"], lunch: ["burrito"], snack: ["yogurt"] },
  { breakfast: ["eggs", "avocadoToast", "coffee"], dinner: ["salmon", "quinoa"], lunch: ["sandwich"], snack: ["almonds"] },
  { breakfast: ["yogurt", "granola"], dinner: ["pasta", "broccoli"], lunch: ["chicken", "rice"], snack: ["apple", "proteinBar"] },
  { breakfast: ["oats", "berries", "coffee"], lunch: ["quinoa", "chicken"] },
];

function shiftDate(date: string, days: number): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

// When each meal usually happens, in minutes after local midnight.
const MEAL_TIME: Record<Label, number> = { breakfast: 8 * 60 + 10, dinner: 19 * 60 + 15, lunch: 12 * 60 + 40, snack: 16 * 60 };

function minutesIntoDay(at: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone: timezone })
    .formatToParts(at);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return read("hour") * 60 + read("minute");
}

// Logs a week of meals, skipping days that already have any. The API logs a meal at the current
// time of day, so each one is moved to when that meal usually happens (never later than now).
async function logWeek(who: Person, today: string, week: typeof WEEK, timezone: string): Promise<number> {
  let logged = 0;
  for (const [index, meals] of week.entries()) {
    const date = shiftDate(today, index - (week.length - 1));
    const day = await call<{ meals: unknown[] }>("GET", `/diary/days/${date}`, who.token);
    if (day.meals.length > 0) continue;
    for (const [label, foods] of Object.entries(meals) as [Label, (keyof typeof FOODS)[]][]) {
      const { meal } = await call<{ meal: { id: string } }>("POST", "/meals/items", who.token, {
        date,
        items: foods.map(item),
        label,
      });
      const row = await prisma.meal.findUniqueOrThrow({ select: { eatenAt: true }, where: { id: meal.id } });
      const shiftMs = (MEAL_TIME[label] - minutesIntoDay(row.eatenAt, timezone)) * 60_000;
      // Both times are on the same local day, so the meal stays on its date.
      const eatenAt = new Date(Math.min(row.eatenAt.getTime() + shiftMs, Date.now()));
      await prisma.meal.update({ data: { eatenAt }, where: { id: meal.id } });
      logged += 1;
    }
  }
  return logged;
}

const people: Person[] = [];
try {
  const reviewer = await person(reviewEmail, "Alex Rivera", {
    birthDate: "1991-05-14",
    gender: "male",
    heightCm: 178,
    timezone: values.timezone,
  });
  people.push(reviewer);
  await call("PUT", "/me/goals", reviewer.token, {
    caloriesPerDay: 2100,
    carbsGPerDay: 220,
    fatGPerDay: 70,
    goalWeightKg: 75,
    proteinGPerDay: 140,
  });
  const { today } = await call<{ today: string }>("GET", "/diary", reviewer.token);
  const weights = Array.from({ length: 14 }, (_, index) => ({
    date: shiftDate(today, index - 13),
    // About 1.3 kg down over two weeks, with day-to-day wobble.
    weightKg: Math.round((79.6 - index * 0.1 + (index % 3 === 1 ? 0.3 : 0)) * 10) / 10,
  }));
  await call("POST", "/me/weights/import", reviewer.token, { entries: weights });
  const meals = await logWeek(reviewer, today, WEEK, values.timezone);
  // Steps and active calories, as Apple Health would share them.
  await call("PUT", "/me/activity", reviewer.token, {
    days: Array.from({ length: 7 }, (_, index) => ({
      activeKcal: [412, 538, 365, 601, 447, 520, 188][index],
      date: shiftDate(today, index - 6),
      steps: [8120, 10450, 6930, 12210, 8875, 9640, 3150][index],
    })),
  });
  // Meals saved for one-tap logging.
  const saved = await call<{ savedMeals: { name: string }[] }>("GET", "/saved-meals", reviewer.token);
  const SAVED: [string, (keyof typeof FOODS)[]][] = [
    ["Usual breakfast", ["oats", "berries", "coffee"]],
    ["Post-workout lunch", ["chicken", "rice", "broccoli"]],
    ["Afternoon snack", ["yogurt", "almonds"]],
  ];
  for (const [name, foods] of SAVED) {
    if (saved.savedMeals.some((meal) => meal.name === name)) continue;
    await call("POST", "/saved-meals", reviewer.token, { items: foods.map(item), name });
  }

  // A coach's group the review account belongs to. The coach owns it, so the review account
  // stays on Free like a new user and never hits a plan limit by being an owner.
  const coach = await person("maya.coach.demo@example.com", "Maya Chen", { timezone: values.timezone });
  people.push(coach);
  const groupName = "Healthy Habits Club";
  let group = await prisma.group.findFirst({ where: { name: groupName, ownerId: coach.userId } });
  if (!group) {
    const created = await createGroup({
      description: "Log every meal, hit your protein, and check in with Maya each week.",
      name: groupName,
      ownerId: coach.userId,
      ownerTitle: "Nutritionist",
    });
    group = await prisma.group.findUniqueOrThrow({ where: { id: created.id } });
  }
  const members = [
    reviewer,
    await person("sam.demo@example.com", "Sam Patel", { timezone: values.timezone }),
    await person("jordan.demo@example.com", "Jordan Lee", { timezone: values.timezone }),
  ];
  people.push(...members.slice(1));
  for (const member of members) {
    await joinGroupByToken({ sharing: true, token: group.inviteToken, userId: member.userId });
  }
  for (const member of members.slice(1)) {
    await logWeek(member, today, WEEK.slice(-3), values.timezone);
  }

  const notices = await prisma.groupNotice.count({ where: { groupId: group.id } });
  if (notices === 0) {
    await call("POST", `/groups/${group.id}/notices`, coach.token, {
      body: "Aim for 30 g of protein at every meal this week. Post a photo of your favorite high-protein breakfast!",
      pinned: true,
      title: "This week: protein at every meal",
    });
  }
  const comments = await prisma.groupMessage.count({ where: { groupId: group.id, toUserId: reviewer.userId } });
  if (comments === 0) {
    await call("POST", `/groups/${group.id}/messages`, coach.token, {
      body: "Great balance yesterday, Alex! The salmon dinner got you to your protein goal. Keep it up.",
      memberId: reviewer.userId,
      target: { date: shiftDate(today, -1), type: "day" },
    });
  }
  await Promise.all(background);
  console.log(`Seeded ${reviewEmail}: ${meals} meals logged, ${weights.length} weights, group "${groupName}".`);
} finally {
  // The seed's own sessions aren't needed after this.
  for (const who of people) {
    await revokeRefreshToken(who.refreshToken).catch(() => undefined);
  }
  await prisma.$disconnect();
}
