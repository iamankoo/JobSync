import { z } from "zod";
import { splitKeywords } from "@/lib/projects/keywords";
import {
  MAX_PROJECT_KEYWORDS,
  PROJECT_CATEGORIES,
  PROJECT_CONTEXT_MAX,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_KEYWORD_ITEM_MAX,
  PROJECT_NAME_MAX,
  PROJECT_TECH_STACK_MAX,
} from "@/lib/projects/types";

/**
 * Body of POST / PUT /api/profile/projects. Shared by the My Projects form (browser) and the server, which stays the authority.
 * The owner is always the session member; the body cannot name one. Only the name is required to be non-empty; there is no minimum
 * number of projects and keywords are optional.
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const noControl = (v: string) => !CONTROL_CHARS.test(v);
const singleLine = (v: string) => !/[\r\n]/.test(v);

const oneLine = (max: number) => z.string().trim().max(max, `Max ${max} characters`).refine(noControl, "Invalid characters").refine(singleLine, "Use a single line");
const multiLine = (max: number) => z.string().trim().max(max, `Max ${max} characters`).refine(noControl, "Invalid characters");
/** Missing or null becomes "" (an optional text field); everything else is validated as given. */
const text = <T extends z.ZodType<string>>(schema: T) => z.preprocess((v) => (v === undefined || v === null ? "" : v), schema);

const keywords = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return [];
    // A string ("Voice AI, RAG") or a list of strings; items that themselves contain commas are split too.
    if (typeof v === "string") return splitKeywords(v);
    if (Array.isArray(v)) return v.every((x) => typeof x === "string") ? splitKeywords((v as string[]).join(",")) : v;
    return v;
  },
  z.array(z.string().max(PROJECT_KEYWORD_ITEM_MAX, `Each keyword can have at most ${PROJECT_KEYWORD_ITEM_MAX} characters`).refine(noControl, "Invalid characters")).max(MAX_PROJECT_KEYWORDS, `At most ${MAX_PROJECT_KEYWORDS} keywords`),
);

export const projectInputSchema = z.strictObject({
  name: oneLine(PROJECT_NAME_MAX).min(1, "Required"),
  description: text(multiLine(PROJECT_DESCRIPTION_MAX)),
  techStack: text(oneLine(PROJECT_TECH_STACK_MAX)),
  context: text(multiLine(PROJECT_CONTEXT_MAX)),
  category: z.enum(PROJECT_CATEGORIES, { error: "Choose AI/ML or SDE" }),
  keywords,
});

export type ProjectInput = z.infer<typeof projectInputSchema>;
