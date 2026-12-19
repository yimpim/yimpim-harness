/** The default team, who each role is, and the rule for pictures. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PERSONAS, candidatesFor, chainProblem, roleInfoWire, type CatalogModel } from "../src/models.js";
import { DEFAULT_TEAM, ROLE_ABOUT, applyPicturePairs, costMark, isFilled, keepRole, picturePairs } from "../src/team.js";
import { ConfigSchema } from "../src/config.js";
import { pickJudges } from "../src/commandPanel.js";
import { emptyChains, teamChains } from "../src/setup.js";

const persona = (key: string) => PERSONAS.find((p) => p.key === key)!;

test("every role says what it does, and the default team is one a config accepts", () => {
  for (const p of PERSONAS) assert.ok(ROLE_ABOUT[p.key]?.does, p.key);
  assert.deepEqual(Object.keys(emptyChains()).sort(), PERSONAS.map((p) => p.key).sort());
  for (const [role, chain] of Object.entries(DEFAULT_TEAM)) assert.equal(chainProblem(persona(role), chain!), null, role);
  assert.doesNotThrow(() => ConfigSchema.parse({ models: DEFAULT_TEAM }));
  assert.ok(!JSON.stringify(DEFAULT_TEAM).includes('"openai/gpt-5-mini"'), "the model being withdrawn is not a default");
  assert.deepEqual(roleInfoWire().find((r) => r.role === "editor")?.default, DEFAULT_TEAM.editor);
});

test("the default team is the agreed line-up, with no Gemini and no Pro tier in it", () => {
  const FLASH = "deepseek/deepseek-v4.1-flash-1017";
  const GLM = "z-ai/glm-5.3-flash";
  const LUNA = "openai/gpt-6-luna";
  const HAIKU = "anthropic/claude-haiku-5.5";
  const QWEN = "qwen/qwen3.8-flash";
  assert.deepEqual(DEFAULT_TEAM.planner, [GLM, FLASH]);
  assert.deepEqual(DEFAULT_TEAM.repairPlanner, [GLM, FLASH]);
  for (const role of ["intake", "discovery", "verifier", "repair", "setup", "advisor"] as const) assert.deepEqual(DEFAULT_TEAM[role], [FLASH, GLM], role);
  assert.deepEqual(DEFAULT_TEAM.editor, [FLASH, LUNA]);
  assert.deepEqual(DEFAULT_TEAM.security, [HAIKU, GLM]);
  assert.deepEqual(DEFAULT_TEAM.judges!.slice(0, 3), [FLASH, LUNA, HAIKU], "three independent vendors vote");
  assert.equal(DEFAULT_TEAM.judges![3], GLM, "the fallback");
  assert.equal(new Set(DEFAULT_TEAM.judges!.slice(0, 3).map((m) => m.split("/")[0])).size, 3, "three vendors");
  assert.equal(DEFAULT_TEAM.designer![0], FLASH);
  assert.equal(DEFAULT_TEAM.designerVision![0], FLASH);
  for (const role of ["designer", "designerVision"] as const) {
    assert.ok(DEFAULT_TEAM[role]!.includes(GLM) && DEFAULT_TEAM[role]!.includes(QWEN), role);
  }
  const all = JSON.stringify(DEFAULT_TEAM);
  assert.ok(!/gemini/i.test(all) && !/luna-pro/.test(all), "no Gemini and no Pro tier among the defaults");
});

test("the default team keeps only what the key can reach", () => {
  const chains = teamChains(new Set(["z-ai/glm-5.3-flash"]));
  assert.deepEqual(chains.planner, ["z-ai/glm-5.3-flash"]);
  assert.deepEqual(chains.logoImage, []);
});

test("pictures use the same models, and the Verifier stands in only for one that cannot see", () => {
  const sees = (id: string) => ({ a: true, b: true, blind: false, eyes: true })[id as "a"];
  const models = { discovery: ["a", "b"], editor: ["blind", "b"], verifier: ["eyes"] };
  const filled = picturePairs(models, sees);
  assert.deepEqual(filled.discoveryVision, ["a", "b"]);
  assert.deepEqual(filled.editorVision, ["eyes", "b"]);
  assert.deepEqual(filled.repairVision, ["eyes", "b"], "an unset Repair borrows the Editor");
  assert.equal(picturePairs({ ...models, editorVision: ["a"] }, sees).editorVision, undefined, "a person's own choice stands");
  assert.deepEqual(picturePairs(models, () => undefined), {}, "nothing is guessed when the catalogue is unknown");
});

test("what is filled in memory is replaced when the everyday models change, and a person's choice is kept", () => {
  const models: Record<string, string[] | undefined> = { discovery: ["a"], verifier: ["a"] };
  applyPicturePairs(models, () => true);
  assert.ok(isFilled("discoveryVision"));
  models.discovery = ["b"];
  applyPicturePairs(models, () => true);
  assert.deepEqual(models.discoveryVision, ["b"]);
  keepRole("discoveryVision");
  models.discovery = ["c"];
  applyPicturePairs(models, () => true);
  assert.deepEqual(models.discoveryVision, ["b"]);
});

test("a chosen security panel is used, and security.panel.models still wins", () => {
  const roles = { security: ["s"], planner: ["p"], repair: ["r"], judges: ["x", "y"] };
  assert.deepEqual(pickJudges(roles), ["x", "y"]);
  assert.deepEqual(pickJudges(roles, { models: ["m", "n"] }), ["m", "n"]);
  assert.deepEqual(pickJudges({ ...roles, judges: undefined } as never), ["s", "p", "r"]);
});

test("image models are offered only to the role that draws", () => {
  const model = (id: string, paints: boolean): CatalogModel => ({ id, name: id, contextLength: 1000, promptCost: 1, completionCost: 1, supportsTools: true, supportsVision: true, paints });
  const catalog = [model("text", false), model("painter", true)];
  assert.deepEqual(candidatesFor(catalog, persona("logoImage")).map((m) => m.id), ["painter"]);
  assert.deepEqual(candidatesFor(catalog, persona("editor")).map((m) => m.id), ["text"]);
  assert.deepEqual([costMark(0.5), costMark(4.13), costMark(10), costMark(null)], ["$", "$$", "$$$", "?"]);
});
