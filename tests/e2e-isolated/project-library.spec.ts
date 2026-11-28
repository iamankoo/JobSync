import { expect, test, type Page } from "@playwright/test";
import { appendRows, dataRows, goViaNav, resetStore, signIn } from "./helpers";

/**
 * Project Library (Profile -> My Projects) and the Connection's Project Keywords in real Chromium (desktop and phone), against the isolated
 * in-memory backend (no Google credentials: nothing real can be read or written).
 */
test.beforeEach(async ({ request }) => {
  await resetStore(request);
});

const PW = "e2e-profile-pass";

/** Passes the Profile Lock: sets the password the first time (both fields), otherwise enters it. */
async function unlockProfile(page: Page) {
  const setUp = page.getByRole("heading", { name: "Set Profile Password" });
  const enter = page.getByRole("heading", { name: "Profile Password" });
  await expect(setUp.or(enter)).toBeVisible();
  if (await setUp.isVisible()) {
    await page.getByLabel("Set Password").fill(PW);
    await page.getByLabel("Confirm Password").fill(PW);
    await page.getByRole("button", { name: "Save password" }).click();
  } else {
    await page.getByLabel("Password", { exact: true }).fill(PW);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
  }
  await expect(page.getByLabel("Name", { exact: true })).toBeVisible();
}
async function openProfile(page: Page) {
  await page.getByRole("link", { name: /Your profile/ }).click();
  await page.waitForURL("**/profile");
  await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
  await unlockProfile(page);
}
async function reloadUnlocked(page: Page) {
  await page.reload();
  await page.locator('[data-notification-gate="open"]').waitFor({ state: "attached" });
  await unlockProfile(page);
}

const card = (page: Page) => page.getByRole("region", { name: "My Projects" });
const count = (page: Page) => page.getByTestId("project-count");

async function addProject(page: Page, p: { name: string; category: string; description?: string; techStack?: string; context?: string; keywords?: string }) {
  await card(page).getByRole("button", { name: "Add a project" }).click();
  const form = page.getByTestId("project-form");
  await form.getByLabel(/^Project name/).fill(p.name);
  await form.getByLabel(/^Primary category/).selectOption(p.category);
  if (p.description) await form.getByLabel(/^Short description/).fill(p.description);
  if (p.techStack) await form.getByLabel(/^Tech stack/).fill(p.techStack);
  if (p.context) await form.getByLabel(/^Detailed context/).fill(p.context);
  if (p.keywords) await form.getByLabel(/^Keywords/).fill(p.keywords);
  await form.getByRole("button", { name: "Add project" }).click();
}

test("My Projects: add, edit, persist across reload, and delete", async ({ page, request }) => {
  await signIn(page, "Anni", "0001");
  await openProfile(page);
  await expect(card(page)).toBeVisible();
  await expect(count(page)).toHaveText("0 / 30 projects");
  expect(await dataRows(request, "MemberProjects")).toHaveLength(0);

  // add (all six fields)
  await addProject(page, { name: "Voice Agent Platform", category: "AI/ML", description: "A phone agent for support calls.", techStack: "Python, FastAPI, Twilio", context: "Built the call flow, the retrieval layer and the evaluation harness.", keywords: "Voice AI, Agentic AI" });
  const list = card(page).getByRole("list", { name: "Your projects" });
  await expect(list.getByText("Voice Agent Platform")).toBeVisible();
  await expect(list.getByText("Keywords: Voice AI, Agentic AI")).toBeVisible();
  await expect(count(page)).toHaveText("1 / 30 projects");
  let rows = await dataRows(request, "MemberProjects");
  expect(rows).toHaveLength(1);
  expect(rows[0].slice(1, 8)).toEqual(["anni", "Voice Agent Platform", "A phone agent for support calls.", "Python, FastAPI, Twilio", "Built the call flow, the retrieval layer and the evaluation harness.", "AI/ML", "Voice AI, Agentic AI"]);

  // it persists (the Profile locks again after a reload)
  await reloadUnlocked(page);
  await expect(card(page).getByRole("list", { name: "Your projects" }).getByText("Voice Agent Platform")).toBeVisible();

  // edit: prefilled, changes are saved and persist
  await card(page).getByRole("button", { name: "Edit Voice Agent Platform" }).click();
  const form = page.getByTestId("project-form");
  await expect(form.getByLabel(/^Project name/)).toHaveValue("Voice Agent Platform");
  await expect(form.getByLabel(/^Keywords/)).toHaveValue("Voice AI, Agentic AI");
  await expect(form.getByLabel(/^Primary category/)).toHaveValue("AI/ML");
  await form.getByLabel(/^Project name/).fill("Voice Agent v2");
  await form.getByLabel(/^Primary category/).selectOption("SDE");
  await form.getByLabel(/^Keywords/).fill("Backend Engineering, Python");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(card(page).getByRole("list", { name: "Your projects" }).getByText("Voice Agent v2")).toBeVisible();
  await expect(card(page).getByRole("list", { name: "Your projects" }).getByText("Voice Agent Platform")).toHaveCount(0);
  await expect(count(page)).toHaveText("1 / 30 projects");
  await reloadUnlocked(page);
  await expect(card(page).getByText("Keywords: Backend Engineering, Python")).toBeVisible();
  rows = await dataRows(request, "MemberProjects");
  expect(rows).toHaveLength(1);
  expect(rows[0].slice(2, 3).concat(rows[0].slice(6, 8))).toEqual(["Voice Agent v2", "SDE", "Backend Engineering, Python"]);

  // validation: nothing is sent without a name and a category
  await card(page).getByRole("button", { name: "Add a project" }).click();
  await page.getByTestId("project-form").getByRole("button", { name: "Add project" }).click();
  await expect(page.getByTestId("project-form").getByText("Required")).toBeVisible();
  await expect(page.getByTestId("project-form").getByText("Choose AI/ML or SDE")).toBeVisible();
  await page.getByTestId("project-form").getByRole("button", { name: "Cancel" }).click();
  expect(await dataRows(request, "MemberProjects")).toHaveLength(1);

  // delete (confirmation first)
  await card(page).getByRole("button", { name: "Delete Voice Agent v2" }).click();
  await card(page).getByRole("group", { name: "Confirm deleting Voice Agent v2" }).getByRole("button", { name: "Cancel" }).click();
  await expect(card(page).getByText("Voice Agent v2")).toBeVisible();
  await card(page).getByRole("button", { name: "Delete Voice Agent v2" }).click();
  await card(page).getByRole("button", { name: "Delete", exact: true }).click();
  // (the success notice also names the project, so look at the list itself)
  await expect(card(page).getByRole("list", { name: "Your projects" })).toHaveCount(0);
  await expect(card(page).getByText("Deleted Voice Agent v2.")).toBeVisible();
  await expect(count(page)).toHaveText("0 / 30 projects");
  expect(await dataRows(request, "MemberProjects")).toHaveLength(0);
});

test("My Projects: the 30-project limit blocks the 31st in the UI and on the server", async ({ page, request }) => {
  const now = new Date().toISOString();
  await appendRows(request, "MemberProjects", [
    ...Array.from({ length: 30 }, (_, i) => [`prj_e2e${i + 1}`, "anni", `Seeded project ${i + 1}`, "", "", "", i % 2 ? "SDE" : "AI/ML", "RAG", now, now]),
    ["prj_e2eother", "lukky", "Lukky's own project", "", "", "", "SDE", "", now, now], // another member: never shown, never counted
  ]);
  await signIn(page, "Anni", "0001");
  await openProfile(page);
  await expect(count(page)).toHaveText("30 / 30 projects");
  await expect(card(page).getByText("Lukky's own project")).toHaveCount(0);
  const add = card(page).getByRole("button", { name: "Project limit reached (30)" });
  await expect(add).toBeVisible();
  await expect(add).toBeDisabled();

  // the server refuses a 31st even when the UI is bypassed (same browser session: unlock cookie included)
  const res = await page.request.post("/api/profile/projects", { data: { name: "Thirty-first", category: "SDE" }, headers: { origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error.code).toBe("project_limit");
  expect((await dataRows(request, "MemberProjects")).filter((r) => r[1] === "anni")).toHaveLength(30);

  // deleting one frees a slot
  await card(page).getByRole("button", { name: "Delete Seeded project 1", exact: true }).click();
  await card(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(count(page)).toHaveText("29 / 30 projects");
  await expect(card(page).getByRole("button", { name: "Add a project" })).toBeEnabled();
  await addProject(page, { name: "Replacement", category: "SDE" });
  await expect(count(page)).toHaveText("30 / 30 projects");
});

test("Connection Project Keywords: saved on Add, kept when other fields are edited, cleared only on purpose", async ({ page, request }) => {
  await signIn(page, "Anni", "0001");
  await goViaNav(page, "Connections", "/connections");
  await expect(page.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  await page.getByRole("button", { name: "Add your first connection" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel(/^Project Keywords/)).toHaveValue("");

  // Add with a keyword (free text, several values)
  await dialog.getByLabel(/^Person Name/).fill("Priya Sharma");
  await dialog.getByLabel(/^Person Email/).fill("priya@acme.example");
  await dialog.getByLabel(/^Company Name/).fill("Acme Corp");
  await dialog.getByRole("button", { name: /Role to Apply/ }).click();
  await dialog.getByRole("menuitem", { name: "AI/ML", exact: true }).click();
  await dialog.getByRole("menuitem", { name: "Machine Learning Engineer", exact: true }).click();
  await dialog.getByLabel(/^Project Keywords/).fill("Voice AI, RAG, Full-stack");
  await dialog.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await dataRows(request, "Connections"))[0][16]).toBe("Voice AI, RAG, Full-stack");

  // shown in the details
  await page.getByRole("button", { name: "View Priya Sharma" }).click();
  await expect(page.getByRole("dialog", { name: "Connection details" }).getByTestId("connection-project-keyword")).toHaveText("Voice AI, RAG, Full-stack");

  // Edit another field: the keyword is prefilled and stays in the sheet
  await page.getByRole("dialog").getByRole("button", { name: "Edit Priya Sharma" }).click();
  const edit = page.getByRole("dialog", { name: "Edit connection" });
  await expect(edit.getByLabel(/^Project Keywords/)).toHaveValue("Voice AI, RAG, Full-stack");
  await edit.getByLabel(/^Company Name/).fill("Acme Labs");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("connection-row").filter({ hasText: "Priya Sharma" }).getByText("Acme Labs")).toBeVisible();
  let row = (await dataRows(request, "Connections"))[0];
  expect(row[3]).toBe("Acme Labs");
  expect(row[16]).toBe("Voice AI, RAG, Full-stack");
  await page.reload();
  await page.getByRole("button", { name: "View Priya Sharma" }).click();
  await expect(page.getByRole("dialog", { name: "Connection details" }).getByTestId("connection-project-keyword")).toHaveText("Voice AI, RAG, Full-stack");

  // Change it, then clear it on purpose
  await page.getByRole("dialog").getByRole("button", { name: "Edit Priya Sharma" }).click();
  await page.getByRole("dialog", { name: "Edit connection" }).getByLabel(/^Project Keywords/).fill("Backend Engineering");
  await page.getByRole("dialog", { name: "Edit connection" }).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await dataRows(request, "Connections"))[0][16]).toBe("Backend Engineering");
  await page.getByRole("button", { name: "View Priya Sharma" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit Priya Sharma" }).click();
  await page.getByRole("dialog", { name: "Edit connection" }).getByLabel(/^Project Keywords/).fill("");
  await page.getByRole("dialog", { name: "Edit connection" }).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  row = (await dataRows(request, "Connections"))[0];
  expect(row[16]).toBe("");
  expect(row[3]).toBe("Acme Labs"); // nothing else changed
  await page.getByRole("button", { name: "View Priya Sharma" }).click();
  await expect(page.getByRole("dialog", { name: "Connection details" }).getByTestId("connection-project-keyword")).toHaveCount(0);
});

test("a blank Project Keywords never blocks adding a connection", async ({ page, request }) => {
  await signIn(page, "Lukky", "0002");
  await goViaNav(page, "Connections", "/connections");
  await page.getByRole("button", { name: "Add your first connection" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Person Name/).fill("Dev Patel");
  await dialog.getByLabel(/^Person Email/).fill("dev@zeta.example");
  await dialog.getByLabel(/^Company Name/).fill("Zeta");
  await dialog.getByRole("button", { name: /Role to Apply/ }).click();
  await dialog.getByRole("menuitem", { name: "SDE", exact: true }).click();
  await dialog.getByRole("menuitem", { name: "Software Engineer", exact: true }).click();
  await dialog.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const saved = (await dataRows(request, "Connections"))[0];
  expect(saved[2]).toBe("Dev Patel");
  expect(saved[16] ?? "").toBe("");
});
