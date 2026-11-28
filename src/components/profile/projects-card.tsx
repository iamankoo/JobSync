"use client";

import { useId, useState } from "react";
import { Pencil, Plus, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice, type NoticeState } from "@/components/ui/notice";
import { apiRequest } from "@/lib/client/api";
import { splitKeywords } from "@/lib/projects/keywords";
import {
  MAX_PROJECTS,
  PROJECT_CATEGORIES,
  PROJECT_CONTEXT_MAX,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  PROJECT_TECH_STACK_MAX,
  isProjectCategory,
  type Project,
} from "@/lib/projects/types";
import { projectInputSchema } from "@/lib/validation/projects";

type Field = "name" | "description" | "techStack" | "context" | "category" | "keywords";
type Values = Record<Field, string>;

const EMPTY: Values = { name: "", description: "", techStack: "", context: "", category: "", keywords: "" };
const fromProject = (p: Project): Values => ({ name: p.name, description: p.description, techStack: p.techStack, context: p.context, category: p.category, keywords: p.keywords.join(", ") });
const input = "w-full rounded-lg border border-line bg-navy-950/60 px-3 text-sm text-ink outline-none transition placeholder:text-muted focus-visible:border-electric-soft";

/**
 * My Projects: the member's own Project Library (at most MAX_PROJECTS, no minimum). Add with the plus button, edit and delete each
 * project. The same schema the server enforces validates the form; the server remains the authority (limit, ownership, unlock).
 */
export function ProjectsCard({ initial }: { initial: Project[] | null }) {
  const uid = useId();
  const [projects, setProjects] = useState<Project[]>(initial ?? []);
  /** null = form closed; "new" = adding; a project id = editing that project. */
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const enabled = initial !== null;
  const full = projects.length >= MAX_PROJECTS;
  const id = (f: Field) => `${uid}-${f}`;
  const set = (f: Field) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setValues((v) => ({ ...v, [f]: e.target.value }));
  const aria = (f: Field) => ({ id: id(f), "aria-invalid": errors[f] ? true : undefined, "aria-describedby": errors[f] ? `${id(f)}-error` : undefined });

  function open(target: string | "new", project?: Project) {
    setConfirmId(null);
    setErrors({});
    setFormError(null);
    setValues(project ? fromProject(project) : EMPTY);
    setEditing(target);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !editing) return;
    const body = { name: values.name, description: values.description, techStack: values.techStack, context: values.context, category: values.category, keywords: splitKeywords(values.keywords) };
    const parsed = projectInputSchema.safeParse(body);
    if (!parsed.success) {
      const next: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const f = issue.path[0] as Field | undefined;
        if (f && !next[f]) next[f] = issue.message;
      }
      return setErrors(next);
    }
    setErrors({});
    setFormError(null);
    setBusy(true);
    const res =
      editing === "new"
        ? await apiRequest<Project>("/api/profile/projects", { method: "POST", body: JSON.stringify(body) })
        : await apiRequest<Project>(`/api/profile/projects/${encodeURIComponent(editing)}`, { method: "PUT", body: JSON.stringify(body) });
    setBusy(false);
    if (res.ok) {
      setProjects((list) => (editing === "new" ? [...list, res.data] : list.map((p) => (p.projectId === res.data.projectId ? res.data : p))));
      setNotice({ kind: "success", text: editing === "new" ? `Added ${res.data.name}.` : `Saved ${res.data.name}.` });
      return setEditing(null);
    }
    const fields = (res.details?.fields ?? null) as Record<string, string> | null;
    if (fields) setErrors(fields as Partial<Record<Field, string>>);
    setFormError(res.message);
  }

  async function remove(p: Project) {
    setBusy(true);
    const res = await apiRequest<{ projectId: string }>(`/api/profile/projects/${encodeURIComponent(p.projectId)}`, { method: "DELETE" });
    setBusy(false);
    setConfirmId(null);
    if (res.ok) {
      setProjects((list) => list.filter((x) => x.projectId !== p.projectId));
      if (editing === p.projectId) setEditing(null);
      setNotice({ kind: "success", text: `Deleted ${p.name}.` });
    } else setNotice({ kind: "error", text: res.message });
  }

  return (
    <section aria-labelledby="projects-heading" className="space-y-3 rounded-xl border border-line bg-navy-900/70 p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 id="projects-heading" className="font-semibold">My Projects</h2>
          <p className="text-sm text-muted" data-testid="project-count">{projects.length} / {MAX_PROJECTS} projects</p>
        </div>
        {enabled && (
          <button
            type="button"
            onClick={() => open("new")}
            disabled={busy || full || editing !== null}
            aria-label={full ? `Project limit reached (${MAX_PROJECTS})` : "Add a project"}
            title={full ? `You have ${MAX_PROJECTS} projects. Delete one to add another.` : "Add a project"}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent-strong text-on-accent transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus size={22} aria-hidden />
          </button>
        )}
      </div>
      {!enabled ? (
        <p className="text-sm text-amber-300">Projects are not set up yet (the MemberProjects tab is missing).</p>
      ) : (
        <p className="text-xs text-muted">{full ? "Limit reached: delete a project to add another." : "Your own projects, with keywords. Only you can see and edit them."}</p>
      )}
      <Notice notice={notice} onDismiss={() => setNotice(null)} />

      {enabled && editing && (
        <form onSubmit={submit} noValidate className="space-y-3 rounded-lg border border-line p-3" aria-label={editing === "new" ? "Add a project" : "Edit project"} data-testid="project-form">
          <div>
            <label htmlFor={id("name")} className="mb-1.5 block text-sm font-medium">Project name <span aria-hidden className="text-red-400">*</span></label>
            <input {...aria("name")} value={values.name} onChange={set("name")} maxLength={PROJECT_NAME_MAX} autoComplete="off" placeholder="e.g. RealPath" className={`${input} h-11`} />
            {errors.name && <p id={`${id("name")}-error`} className="mt-1.5 text-sm text-red-300">{errors.name}</p>}
          </div>
          <div>
            <label htmlFor={id("category")} className="mb-1.5 block text-sm font-medium">Primary category <span aria-hidden className="text-red-400">*</span></label>
            <select {...aria("category")} value={values.category} onChange={set("category")} className={`${input} h-11`}>
              <option value="">Choose…</option>
              {PROJECT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {errors.category && <p id={`${id("category")}-error`} className="mt-1.5 text-sm text-red-300">{errors.category}</p>}
          </div>
          <div>
            <label htmlFor={id("description")} className="mb-1.5 block text-sm font-medium">Short description <span className="font-normal text-muted">(optional)</span></label>
            <textarea {...aria("description")} value={values.description} onChange={set("description")} maxLength={PROJECT_DESCRIPTION_MAX} rows={2} className={`${input} py-2`} />
            {errors.description && <p id={`${id("description")}-error`} className="mt-1.5 text-sm text-red-300">{errors.description}</p>}
          </div>
          <div>
            <label htmlFor={id("techStack")} className="mb-1.5 block text-sm font-medium">Tech stack <span className="font-normal text-muted">(optional)</span></label>
            <input {...aria("techStack")} value={values.techStack} onChange={set("techStack")} maxLength={PROJECT_TECH_STACK_MAX} autoComplete="off" placeholder="e.g. Next.js, FastAPI, PostgreSQL" className={`${input} h-11`} />
            {errors.techStack && <p id={`${id("techStack")}-error`} className="mt-1.5 text-sm text-red-300">{errors.techStack}</p>}
          </div>
          <div>
            <label htmlFor={id("context")} className="mb-1.5 block text-sm font-medium">Detailed context <span className="font-normal text-muted">(optional)</span></label>
            <textarea {...aria("context")} value={values.context} onChange={set("context")} maxLength={PROJECT_CONTEXT_MAX} rows={5} placeholder="What you built, how, and what you did." className={`${input} py-2`} />
            {errors.context && <p id={`${id("context")}-error`} className="mt-1.5 text-sm text-red-300">{errors.context}</p>}
          </div>
          <div>
            <label htmlFor={id("keywords")} className="mb-1.5 block text-sm font-medium">Keywords <span className="font-normal text-muted">(optional)</span></label>
            <input {...aria("keywords")} value={values.keywords} onChange={set("keywords")} autoComplete="off" placeholder="e.g. Voice AI, RAG, Agentic AI, Backend Engineering" className={`${input} h-11`} />
            <p className="mt-1.5 text-xs text-muted">Separate with commas. A connection&apos;s Project Keywords are matched against these.</p>
            {errors.keywords && <p id={`${id("keywords")}-error`} className="mt-1.5 text-sm text-red-300">{errors.keywords}</p>}
          </div>
          {formError && <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-100">{formError}</p>}
          <div className="flex items-center justify-between gap-3">
            <Button onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy}>
              <Save size={16} aria-hidden />
              {busy ? "Saving…" : editing === "new" ? "Add project" : "Save changes"}
            </Button>
          </div>
        </form>
      )}

      {enabled && projects.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Your projects">
          {projects.map((p) => (
            <li key={p.projectId} className="flex flex-wrap items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  <span className="truncate" title={p.name}>{p.name}</span>
                  <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-muted">{isProjectCategory(p.category) ? p.category : ""}</span>
                </p>
                {p.description && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{p.description}</p>}
                {p.keywords.length > 0 && <p className="mt-0.5 text-xs text-muted">Keywords: {p.keywords.join(", ")}</p>}
              </div>
              {confirmId === p.projectId ? (
                <div className="flex items-center gap-2" role="group" aria-label={`Confirm deleting ${p.name}`}>
                  <Button variant="danger" className="px-3 py-1.5" onClick={() => remove(p)} disabled={busy}>Delete</Button>
                  <Button className="px-3 py-1.5" onClick={() => setConfirmId(null)} disabled={busy}>Cancel</Button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => open(p.projectId, p)} disabled={busy} aria-label={`Edit ${p.name}`} title="Edit" className="rounded-lg p-2 text-muted hover:bg-navy-800 hover:text-ink">
                    <Pencil size={18} aria-hidden />
                  </button>
                  <button type="button" onClick={() => setConfirmId(p.projectId)} disabled={busy} aria-label={`Delete ${p.name}`} title="Delete" className="rounded-lg p-2 text-muted hover:bg-navy-800 hover:text-red-300">
                    <Trash2 size={18} aria-hidden />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
