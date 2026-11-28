// @vitest-environment jsdom
/** The browser side of the Project Library: the Project Keywords box of the connection form and the My Projects card. fetch is mocked; nothing real is contacted. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConnectionForm } from "@/components/connections/connection-form";
import { ProjectsCard } from "@/components/profile/projects-card";
import { MAX_PROJECTS, type Project } from "@/lib/projects/types";
import type { Connection } from "@/types/domain";
import { jsonResponse } from "../helpers/fixtures";

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});
const noop = () => undefined;
const T = "2026-11-01T10:00:00.000Z";

describe("Project Keywords on the connection form", () => {
  const SAVED: Connection = { connectionId: "conn_1", memberId: "anni", name: "Priya Sharma", company: "Acme", role: "Manager", email: "p@acme.example", roleCategory: "AI/ML", applyRole: "Machine Learning Engineer", projectKeyword: "Voice AI, RAG", status: "Not Connected", createdAt: T, updatedAt: T };
  const box = () => screen.getByLabelText(/^Project Keywords/) as HTMLInputElement;

  it("Add shows an empty optional box with a free-text hint", () => {
    render(<ConnectionForm onSaved={noop} onCancel={noop} />);
    expect(box()).toHaveValue("");
    expect(screen.getByText(/Free text, separated by commas/)).toBeInTheDocument();
    expect(screen.getByText("Project Keywords", { selector: "label" }).textContent).toContain("(optional)");
  });
  it("Edit prefills the saved keyword and sends it back unchanged when another field is edited (it is never erased)", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: SAVED }));
    render(<ConnectionForm connection={SAVED} onSaved={noop} onCancel={noop} />);
    expect(box()).toHaveValue("Voice AI, RAG");
    const company = screen.getByLabelText(/^Company Name/);
    await user.clear(company);
    await user.type(company, "Acme Labs");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ company: "Acme Labs", projectKeyword: "Voice AI, RAG" });
  });
  it("a typed keyword is sent as written; emptying the box sends an empty value (the only way to clear it)", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: SAVED }));
    render(<ConnectionForm connection={SAVED} onSaved={noop} onCancel={noop} />);
    await user.clear(box());
    await user.type(box(), "Backend Engineering, Python, Full-stack");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).projectKeyword).toBe("Backend Engineering, Python, Full-stack");
    fetchMock.mockClear();
    await user.clear(box());
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).projectKeyword).toBe("");
  });
  it("a blank keyword never blocks saving, and the box limits typing to 200 characters", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: SAVED }));
    render(<ConnectionForm connection={{ ...SAVED, projectKeyword: undefined }} onSaved={noop} onCancel={noop} />);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(box().maxLength).toBe(200);
  });
});

describe("My Projects card", () => {
  const P = (n: number, over: Partial<Project> = {}): Project => ({ projectId: `prj_${n}`, name: `Project ${n}`, description: `Does thing ${n}`, techStack: "Python", context: "", category: "AI/ML", keywords: ["RAG"], createdAt: T, updatedAt: T, ...over });
  const fill = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.type(screen.getByLabelText(/^Project name/), name);
    await user.selectOptions(screen.getByLabelText(/^Primary category/), "AI/ML");
  };

  it("shows the count, the list and each project's category and keywords", () => {
    render(<ProjectsCard initial={[P(1), P(2, { category: "SDE", keywords: ["Backend Engineering", "Python"] })]} />);
    expect(screen.getByTestId("project-count")).toHaveTextContent(`2 / ${MAX_PROJECTS} projects`);
    const list = within(screen.getByRole("list", { name: "Your projects" }));
    expect(list.getByText("Project 1")).toBeInTheDocument();
    expect(list.getByText("Keywords: Backend Engineering, Python")).toBeInTheDocument();
    expect(list.getByText("SDE")).toBeInTheDocument();
  });
  it("an empty library is fine (no minimum)", () => {
    render(<ProjectsCard initial={[]} />);
    expect(screen.getByTestId("project-count")).toHaveTextContent(`0 / ${MAX_PROJECTS}`);
    expect(screen.queryByRole("list", { name: "Your projects" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a project" })).toBeEnabled();
  });
  it("says it is not set up while the MemberProjects tab is missing, and offers no add button", () => {
    render(<ProjectsCard initial={null} />);
    expect(screen.getByText(/the MemberProjects tab is missing/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a project" })).toBeNull();
  });
  it("the plus button opens the form; saving posts the typed values with keywords split on commas", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: P(9, { name: "Voice Agent", keywords: ["Voice AI", "RAG"] }) }, 201));
    render(<ProjectsCard initial={[]} />);
    await user.click(screen.getByRole("button", { name: "Add a project" }));
    await fill(user, "Voice Agent");
    await user.type(screen.getByLabelText(/^Keywords/), "Voice AI, RAG");
    await user.click(screen.getByRole("button", { name: "Add project" }));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/profile/projects");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ name: "Voice Agent", description: "", techStack: "", context: "", category: "AI/ML", keywords: ["Voice AI", "RAG"] });
    expect(await screen.findByText("Voice Agent")).toBeInTheDocument();
    expect(screen.getByTestId("project-count")).toHaveTextContent(`1 / ${MAX_PROJECTS}`);
    expect(screen.queryByTestId("project-form")).toBeNull();
  });
  it("validates before sending: a name and a category are required", async () => {
    const user = userEvent.setup();
    render(<ProjectsCard initial={[]} />);
    await user.click(screen.getByRole("button", { name: "Add a project" }));
    await user.click(screen.getByRole("button", { name: "Add project" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("Required")).toBeInTheDocument();
    expect(screen.getByText("Choose AI/ML or SDE")).toBeInTheDocument();
  });
  it("shows the server's message when it refuses (for example the limit)", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ error: { code: "project_limit", message: "You can keep at most 30 projects. Delete one to add another." } }, 409));
    render(<ProjectsCard initial={[P(1)]} />);
    await user.click(screen.getByRole("button", { name: "Add a project" }));
    await fill(user, "One too many");
    await user.click(screen.getByRole("button", { name: "Add project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("at most 30 projects");
    expect(screen.getByTestId("project-count")).toHaveTextContent(`1 / ${MAX_PROJECTS}`);
  });
  it(`the plus button is disabled at ${MAX_PROJECTS} projects`, () => {
    render(<ProjectsCard initial={Array.from({ length: MAX_PROJECTS }, (_, i) => P(i + 1))} />);
    expect(screen.getByTestId("project-count")).toHaveTextContent(`${MAX_PROJECTS} / ${MAX_PROJECTS}`);
    expect(screen.getByRole("button", { name: `Project limit reached (${MAX_PROJECTS})` })).toBeDisabled();
  });
  it("Edit prefills the form and saves with PUT to that project", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: P(1, { name: "Renamed" }) }));
    render(<ProjectsCard initial={[P(1, { keywords: ["RAG", "LLM"] })]} />);
    await user.click(screen.getByRole("button", { name: "Edit Project 1" }));
    expect(screen.getByLabelText(/^Project name/)).toHaveValue("Project 1");
    expect(screen.getByLabelText(/^Keywords/)).toHaveValue("RAG, LLM");
    expect(screen.getByLabelText(/^Primary category/)).toHaveValue("AI/ML");
    await user.clear(screen.getByLabelText(/^Project name/));
    await user.type(screen.getByLabelText(/^Project name/), "Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/profile/projects/prj_1");
    expect(init.method).toBe("PUT");
    expect(await screen.findByText("Renamed")).toBeInTheDocument();
  });
  it("Delete asks for confirmation, then removes the project", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse({ data: { projectId: "prj_1" } }));
    render(<ProjectsCard initial={[P(1), P(2)]} />);
    await user.click(screen.getByRole("button", { name: "Delete Project 1" }));
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/profile/projects/prj_1");
    expect(init.method).toBe("DELETE");
    await vi.waitFor(() => expect(screen.queryByText("Project 1")).toBeNull());
    expect(screen.getByText("Project 2")).toBeInTheDocument();
  });
});
