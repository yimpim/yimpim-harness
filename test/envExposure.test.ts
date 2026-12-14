/** A secrets file must not ship in what is served or built, nor answer a request on a running server. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeExposedFiles, shippedSecretFiles } from "../src/envExposure.js";

const project = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "envx-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
};

test("a real .env or a .git folder inside a served folder is a defect; a template and the project's own .env are not", () => {
  const root = project({
    ".env": "KEY=1\n",
    "public/.env": "KEY=1\n",
    "dist/.env.production": "KEY=1\n",
    "dist/.env.example": "KEY=\n",
    "build/.git/config": "[core]\n",
    "src/.env": "KEY=1\n",
  });
  const found = shippedSecretFiles(root).map((f) => `${f.id}:${f.file}`).sort();
  assert.deepEqual(found, ["env-shipped:dist/.env.production", "env-shipped:public/.env", "git-shipped:build/.git"]);
});

test("a Dockerfile that copies the whole project needs a .dockerignore that leaves .env out", () => {
  const bad = project({ Dockerfile: "FROM node\nCOPY . /app\n" });
  assert.equal(shippedSecretFiles(bad)[0]?.id, "env-in-image");
  const noEnv = project({ Dockerfile: "FROM node\nCOPY . .\n", ".dockerignore": "node_modules\n" });
  assert.equal(shippedSecretFiles(noEnv)[0]?.id, "env-in-image");
  const good = project({ Dockerfile: "FROM node\nCOPY . .\n", ".dockerignore": "node_modules\n.env*\n" });
  assert.deepEqual(shippedSecretFiles(good), []);
  const narrow = project({ Dockerfile: "FROM node\nCOPY package.json ./\nCOPY --from=build /app/dist ./dist\n" });
  assert.deepEqual(shippedSecretFiles(narrow), []);
});

test("a running server is only reported when it answers with the file itself", async () => {
  const served: Record<string, string> = { "/.env": "DB_PASSWORD=hunter2\nAPI_KEY=abc\n", "/.git/config": "[core]\n\trepositoryformatversion = 0\n" };
  const found = await probeExposedFiles("http://app.test/", async (url) => {
    const p = new URL(url).pathname;
    return p in served ? { status: 200, text: served[p]! } : { status: 404, text: "" };
  });
  assert.deepEqual(found.map((f) => f.id).sort(), ["env-served", "git-served"]);
  assert.ok(found.every((f) => !f.message.includes("hunter2")), "a value is never repeated");
});

test("an app shell that answers every path, or an unreachable server, is not a finding", async () => {
  const shell = await probeExposedFiles("http://app.test", async () => ({ status: 200, text: "<!doctype html><html><body>app = 1</body></html>" }));
  assert.deepEqual(shell, []);
  const down = await probeExposedFiles("http://app.test", async () => {
    throw new Error("refused");
  });
  assert.deepEqual(down, []);
});
