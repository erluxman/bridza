import { chromium } from "@playwright/test";
const S = process.argv[2];
const DIR = "/Users/risky/projects/erluxman.com/bridza.bridza-tasks/engineering/categorize-the-tasks-in-milestones";
const b = await chromium.launch();
const W = 2200, H = 4200;
const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, colorScheme: "dark" });
const p = await ctx.newPage();
p.on("console", (m) => { if (m.type() === "error") console.log("console.error:", m.text()); });
await p.goto("http://localhost:5198/app");
await p.evaluate((d) => { localStorage.setItem("bridza-project", d); const t=new Date(); localStorage.setItem("bridza-welcome", `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-${String(t.getDate()).padStart(2,"0")}`); localStorage.setItem("bridza-side", "0"); }, DIR);
await p.goto("http://localhost:5198/app?view=plan");
await p.waitForSelector("g.plan-ms", { timeout: 30000 });
await p.waitForTimeout(1500);
await p.click("button[title='Fit the whole board']");
await p.waitForTimeout(800);
const info = await p.evaluate(() => {
  const g = document.querySelector("svg.plan-svg > g");
  const r = g.getBoundingClientRect();
  const tr = g.getAttribute("transform");
  return { x: r.x, y: r.y, w: r.width, h: r.height, tr };
});
console.log("content bbox:", JSON.stringify(info));
await p.screenshot({ path: `${S}/plan-00-overview.png` });
const boxes = await p.evaluate(() => [...document.querySelectorAll("g.plan-ms")].map((g) => {
  const r = g.getBoundingClientRect(); const t = g.querySelector("text");
  return { title: t ? t.textContent : "", x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}));
console.log(JSON.stringify(boxes));
await b.close();
