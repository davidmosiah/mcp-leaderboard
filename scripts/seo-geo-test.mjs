import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const origin = "https://leaderboard.delx.ai";
const INDEXED_TOP_SERVERS = 200;
const data = JSON.parse(readFileSync("data/leaderboard.json", "utf8"));
const scored = (data.results || [])
  .filter((result) => result.status === "scored")
  .sort((a, b) => b.score - a.score || a.npm.localeCompare(b.npm));
const indexedServers = scored.slice(0, INDEXED_TOP_SERVERS);
const tailServers = scored.slice(INDEXED_TOP_SERVERS);
const editionCount = existsSync("data/editions")
  ? readdirSync("data/editions").filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).length
  : 0;
const expectedCanonicalUrlCount = indexedServers.length + Math.ceil(scored.length / 100) + (editionCount ? editionCount + 1 : 0);

const render = spawnSync(process.execPath, ["scripts/render-site.mjs"], {
  encoding: "utf8"
});
assert.equal(render.status, 0, render.stderr || render.stdout);
const firstIndex = readFileSync("site/index.html", "utf8");
const rerender = spawnSync(process.execPath, ["scripts/render-site.mjs"], {
  encoding: "utf8"
});
assert.equal(rerender.status, 0, rerender.stderr || rerender.stdout);
const secondIndex = readFileSync("site/index.html", "utf8");
assert.equal(secondIndex, firstIndex, "render-site must be idempotent");
const indexNowDryRun = spawnSync(process.execPath, ["scripts/submit-indexnow.mjs", "--dry-run"], {
  encoding: "utf8"
});
assert.equal(indexNowDryRun.status, 0, indexNowDryRun.stderr || indexNowDryRun.stdout);
assert.match(indexNowDryRun.stdout, new RegExp(`IndexNow dry run: ok \\(${expectedCanonicalUrlCount} canonical URLs\\)`));

const serverUrl = (npm) => `${origin}/servers/${npm.split("/").map(encodeURIComponent).join("/")}`;
const serverFile = (npm) => join("site", "servers", ...npm.split("/"), "index.html");
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g)]
  .map((match) => JSON.parse(match[1]));
const assertAnalytics = (html, label) => {
  assert.equal(
    (html.match(/\/_vercel\/insights\/script\.js/g) || []).length,
    1,
    `${label} must include Vercel Web Analytics exactly once`
  );
};

assert.ok(scored.length > 100, "fixture must contain a substantive scored corpus");

const index = secondIndex;
assertAnalytics(index, "root");
assert.match(index, /href="\/agents\.txt"/);
assert.doesNotMatch(index, /GitHub Action/i, "public copy must describe the Grok Cloud refresh");
assert.doesNotMatch(index, /refreshed weekly/i, "public copy must describe periodic registry snapshots accurately");
assert.doesNotMatch(index, /href="\/issues\/(?:latest\/)?"/, "internal links must match trailingSlash: false");
for (const result of scored.slice(0, 100)) {
  assert.match(index, new RegExp(`href="${serverUrl(result.npm).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
}

const indexGraph = jsonLd(index).flatMap((value) => value["@graph"] || [value]);
const dataset = indexGraph.find((value) => value["@type"] === "Dataset");
const ranking = indexGraph.find((value) => value["@type"] === "ItemList");
assert.equal(dataset.dateModified, data.generatedAt);
assert.equal(dataset.version, data.generatedAt);
assert.equal(ranking.numberOfItems, scored.length);
assert.equal(ranking.itemListElement.length, Math.min(scored.length, 100));
assert.equal(ranking.itemListElement[0].url, serverUrl(scored[0].npm));

const samples = [
  scored[0],
  scored.find((result) => result.npm.startsWith("@")),
  scored.find((result) => !result.npm.startsWith("@"))
].filter(Boolean);
for (const result of samples) {
  const path = serverFile(result.npm);
  assert.ok(existsSync(path), `missing detail page ${path}`);
  const html = readFileSync(path, "utf8");
  assertAnalytics(html, result.npm);
  assert.match(html, new RegExp(`<link rel="canonical" href="${serverUrl(result.npm).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
  assert.match(html, new RegExp(`<h1[^>]*>${result.npm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</h1>`));
  assert.match(html, new RegExp(`Score ${result.score} out of 100`));
  for (const check of result.checks || []) assert.match(html, new RegExp(check.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const graph = jsonLd(html).flatMap((value) => value["@graph"] || [value]);
  const app = graph.find((value) => value["@type"] === "SoftwareApplication");
  assert.equal(app.name, result.npm);
  assert.equal(app.url, serverUrl(result.npm));
  assert.equal(app.additionalProperty.find((value) => value.name === "Agent-readiness score").value, result.score);
}

const generatedPages = readdirSync("site/servers", { recursive: true })
  .filter((path) => path.endsWith("index.html"));
assert.equal(generatedPages.length, scored.length, "one detail page per scored server");

const sitemap = readFileSync("site/sitemap.xml", "utf8");
assert.doesNotMatch(sitemap, /<loc>https:\/\/leaderboard\.delx\.ai\/.+\/<\/loc>/, "sitemap must not contain trailing-slash URLs that 308-redirect");
for (const result of indexedServers) {
  assert.ok(sitemap.includes(`<loc>${serverUrl(result.npm)}</loc>`), `sitemap missing indexed top server ${result.npm}`);
}
for (const result of tailServers) {
  assert.ok(!sitemap.includes(`<loc>${serverUrl(result.npm)}</loc>`), `sitemap should omit noindex tail server ${result.npm}`);
}
if (indexedServers.length > 0) {
  const topHtml = readFileSync(serverFile(indexedServers[0].npm), "utf8");
  assert.match(topHtml, /<meta name="robots" content="index, follow, max-image-preview:large">/);
}
if (tailServers.length > 0) {
  for (const sampleTail of [tailServers[0], tailServers.at(-1)]) {
    const tailHtml = readFileSync(serverFile(sampleTail.npm), "utf8");
    assert.match(tailHtml, /<meta name="robots" content="noindex, follow">/);
  }
}
const rankingPageCount = Math.ceil(scored.length / 100);
for (let page = 2; page <= rankingPageCount; page += 1) {
  const path = join("site", "rankings", String(page), "index.html");
  assert.ok(existsSync(path), `missing ranking page ${page}`);
  assertAnalytics(readFileSync(path, "utf8"), `ranking page ${page}`);
  assert.ok(sitemap.includes(`<loc>${origin}/rankings/${page}</loc>`), `sitemap missing ranking page ${page}`);
}
assert.equal((sitemap.match(/<url>/g) || []).length, expectedCanonicalUrlCount);

const robots = readFileSync("site/robots.txt", "utf8");
assert.match(robots, /User-agent: OAI-SearchBot\s+Allow: \//);

const llms = readFileSync("site/llms.txt", "utf8");
assert.doesNotMatch(llms, /GitHub Action/i);
assert.doesNotMatch(llms, /refreshed weekly/i);
assert.doesNotMatch(readFileSync("README.md", "utf8"), /refreshed weekly/i, "README.md must not claim weekly auto-refresh while paused");
assert.doesNotMatch(readFileSync("LEADERBOARD.md", "utf8"), /refreshed weekly/i, "LEADERBOARD.md must not claim weekly auto-refresh while paused");
assert.doesNotMatch(llms, /https:\/\/leaderboard\.delx\.ai\/issues\/(?=\s|$)/);
assert.match(llms, /https:\/\/leaderboard\.delx\.ai\/issues(?=\s|$)/);
assert.match(llms, new RegExp(`Scored servers: ${data.counts.scored}`));
assert.match(llms, /https:\/\/leaderboard\.delx\.ai\/llms-full\.txt/);
const llmsFull = readFileSync("site/llms-full.txt", "utf8");
assert.match(llmsFull, new RegExp(data.generatedAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
assert.match(llmsFull, new RegExp(serverUrl(scored[0].npm).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

const agents = readFileSync("site/agents.txt", "utf8");
assert.match(agents, new RegExp(`HOME ${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`));
assert.match(agents, new RegExp(`LATEST_WEEKLY ${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/issues/latest\\b`));
assert.doesNotMatch(agents, /\/issues\/latest\//);
assert.match(agents, new RegExp(`DATASET ${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/leaderboard\\.json`));
assert.match(agents, /SITEMAP https:\/\/leaderboard\.delx\.ai\/sitemap\.xml/);
assert.match(agents, new RegExp(`Updated: ${data.generatedAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
assert.doesNotMatch(agents, /GitHub Action/i);

console.log(`seo/geo gate: ok (${scored.length} detail pages, ${indexedServers.length} indexed, ${expectedCanonicalUrlCount} sitemap URLs)`);

for (const path of ["README.md", "LEADERBOARD.md", "scripts/render.mjs"]) {
  assert.doesNotMatch(readFileSync(path, "utf8"), /every public MCP server/i);
}
