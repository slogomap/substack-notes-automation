


import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { GoogleGenAI } from "@google/genai";
import { chromium } from "playwright";

const requiredSecrets = [
  "SUBSTACK_SESSION_PART_1",
  "SUBSTACK_SESSION_PART_2",
  "SUBSTACK_SESSION_PART_3",
  "SUBSTACK_SESSION_PART_4",
  "GEMINI_API_KEY"
];

for (const name of requiredSecrets) {
  if (!process.env[name]) {
    throw new Error(`Missing GitHub secret: ${name}`);
  }
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

const historyPath = "./notes-history.json";
const history = fs.existsSync(historyPath)
  ? JSON.parse(fs.readFileSync(historyPath, "utf8"))
  : [];

const dateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Nairobi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const today = dateFormat.format(new Date());

const todaysPosts = history.filter(item =>
  dateFormat.format(new Date(item.postedAt)) === today
);

const DAILY_LIMIT = 6;

if (todaysPosts.length >= DAILY_LIMIT) {
  console.log("Daily posting limit reached. Nothing published.");
  process.exit(0);
}

function normalize(text) {
  return text.toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function similarity(a, b) {
  const first = new Set(
    normalize(a).split(" ").filter(w => w.length > 3)
  );

  const second = new Set(
    normalize(b).split(" ").filter(w => w.length > 3)
  );

  if (!first.size || !second.size) return 0;

  const common = [...first].filter(w => second.has(w)).length;

  return common / new Set([...first, ...second]).size;
}

const recent = history.slice(-40);
const previousNotes = recent.map(x => x.note).join("\n");

let note = "";

for (let attempt = 1; attempt <= 5; attempt++) {
  console.log(`Generating Note: attempt ${attempt}`);

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: `
Write one completely original short Substack Note.

Explore varied subjects: humor, psychology, technology,
relationships, science, culture, history, everyday life,
strange observations and philosophy.

Rules:
- Maximum 40 words.
- Sound natural, clever and human.
- Vary tone and sentence structure.
- Avoid generic motivational quotes.
- No hashtags.
- Return only the Note.
- Do not repeat previous Notes.

PREVIOUS NOTES:
${previousNotes || "None yet."}
`
  });

  const candidate = response.text?.trim();

  if (!candidate) continue;

  if (recent.some(item =>
    similarity(candidate, item.note) >= 0.35
  )) {
    console.log("Similar Note found. Trying again.");
    continue;
  }

  note = candidate;
  break;
}

if (!note) {
  throw new Error("Could not generate a sufficiently original Note.");
}

console.log("NEW NOTE:", note);

// Rebuild the Substack session from GitHub secrets.
const encodedSession = [
  process.env.SUBSTACK_SESSION_PART_1,
  process.env.SUBSTACK_SESSION_PART_2,
  process.env.SUBSTACK_SESSION_PART_3,
  process.env.SUBSTACK_SESSION_PART_4
].join("");

const sessionJson = gunzipSync(
  Buffer.from(encodedSession, "base64")
).toString("utf8");

const storageState = JSON.parse(sessionJson);

// Keep only valid, supported cookie fields.
const now = Math.floor(Date.now() / 1000);

storageState.cookies = (storageState.cookies || [])
  .filter(cookie => {
    if (!cookie.name || !cookie.domain || !cookie.path) return false;
    if (typeof cookie.value !== "string") return false;
    if (cookie.partitionKey) return false;
    if (cookie.expires > 0 && cookie.expires <= now) return false;
    if (
      cookie.sameSite !== undefined &&
      !["Strict", "Lax", "None"].includes(cookie.sameSite)
    ) return false;

    return true;
  })
  .map(cookie => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    ...(cookie.expires > 0
      ? { expires: Math.floor(cookie.expires) }
      : {}),
    httpOnly: Boolean(cookie.httpOnly),
    secure: Boolean(cookie.secure),
    ...(cookie.sameSite
      ? { sameSite: cookie.sameSite }
      : {})
  }));

console.log(
  `Loaded ${storageState.cookies.length} compatible session cookies.`
);

const browser = await chromium.launch({
  headless: true
});

try {
  const context = await browser.newContext({
    storageState
  });

  const page = await context.newPage();

  await page.goto("https://substack.com/home", {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });

  console.log("=== SUBSTACK PAGE DIAGNOSTIC ===");
  console.log("PAGE URL:", page.url());
  console.log("PAGE TITLE:", await page.title());

  const buttons = await page.locator("button").evaluateAll(elements =>
    elements
      .filter(element => element.getClientRects().length > 0)
      .map(element => ({
        text: element.innerText.trim(),
        label: element.getAttribute("aria-label")
      }))
  );

  const textboxes = await page.locator(
    '[role="textbox"], textarea, input'
  ).evaluateAll(elements =>
    elements
      .filter(element => element.getClientRects().length > 0)
      .map(element => ({
        tag: element.tagName,
        placeholder: element.getAttribute("placeholder"),
        label: element.getAttribute("aria-label")
      }))
  );

  console.log("VISIBLE BUTTONS:", JSON.stringify(buttons));
  console.log("VISIBLE TEXTBOXES:", JSON.stringify(textboxes));

  throw new Error(
    "Diagnostic completed intentionally. No Note was published."
  );

} finally {
  await browser.close();
}
