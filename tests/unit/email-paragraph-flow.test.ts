/**
 * Paragraph flow: generated e-mails hold continuous paragraphs (no hard line breaks inside a sentence or paragraph, so the
 * receiving client wraps them to the screen), exactly one blank line between paragraphs, and an intact greeting,
 * closing and signature block. Covers the AI-written path (writer output that hard-wraps), the deterministic fallback,
 * all three members, and the MIME message that reaches Gmail.
 */
import { describe, expect, it } from "vitest";
import type { MemberId } from "@/config/members";
import { buildRawMessage } from "@/lib/gmail/drafts";
import { assembleEmail, buildEmailPlan, cleanParagraphs, composeFallback, reflowParagraph, signatureFor, validateEmail } from "@/lib/network-finder/email-composer";

const IDS: MemberId[] = ["anni", "lukky", "rishii"];
const plan = (memberId: MemberId, title = "Backend Engineer") =>
  buildEmailPlan({ memberId, company: { name: "Acme Labs" }, person: { name: "Rahul Sharma", title: "CTO" }, job: { title } });

/** What the pipeline does with writer output: split on blank lines, clean, assemble. */
const fromWriter = (p: ReturnType<typeof plan>, raw: string) => assembleEmail(p, cleanParagraphs(raw.split(/\n\s*\n/), p.member.fullName));

/** The body without its signature block, as paragraphs. */
const paragraphsOf = (body: string, p: ReturnType<typeof plan>) => body.slice(0, body.length - signatureFor(p).length).trim().split("\n\n");

const hardWrap = (text: string, width = 60) => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line].join("\n");
};

describe("reflowParagraph", () => {
  it("joins hard-wrapped lines into one continuous paragraph", () => {
    expect(reflowParagraph("I built a\nservice that\r\nhandles   requests\n  at scale.")).toBe("I built a service that handles requests at scale.");
  });
  it("leaves already continuous text untouched", () => {
    const text = "I hope you're doing well.";
    expect(reflowParagraph(text)).toBe(text);
  });
});

describe.each(IDS)("generated e-mail for %s", (id) => {
  const p = plan(id);

  it("fallback: no line break inside any paragraph, exactly one blank line between paragraphs", () => {
    const body = assembleEmail(p, composeFallback(p));
    expect(body).not.toMatch(/\n{3,}/);
    expect(body).not.toMatch(/\r/);
    const paras = paragraphsOf(body, p);
    for (const para of paras) expect(para).not.toContain("\n");
    expect(paras[0]).toBe(p.greeting);
    expect(paras.length).toBeGreaterThanOrEqual(4);
  });

  it("writer output that hard-wraps lines is rebuilt as continuous paragraphs without losing a word", () => {
    const sentences = [
      "I hope you're doing well.",
      `I'm ${p.member.fullName}, and I'm interested in the Backend Engineer opportunity at Acme Labs, where the team builds reliable infrastructure for customers across several industries.`,
      "As a developer I built and shipped a service that handles requests at scale, wrote the tests around it, and documented how the whole thing runs in production for the next engineer.",
      "I'm particularly interested in Acme Labs because of its work, and I would be grateful for your consideration or a referral.",
    ];
    const wrapped = sentences.map((s) => hardWrap(s)).join("\n\n");
    expect(wrapped).toContain("\n"); // the input really is hard-wrapped
    const body = fromWriter(p, wrapped);
    const paras = paragraphsOf(body, p);
    for (const para of paras) expect(para).not.toContain("\n");
    expect(paras.slice(1, 5)).toEqual(sentences);
    expect(body).not.toMatch(/\n{3,}/);
  });

  it("CRLF writer output behaves the same", () => {
    const raw = ["First paragraph that was\r\nwrapped by the writer.", "Second paragraph that was\r\nalso wrapped, mentioning Acme Labs."].join("\r\n\r\n");
    const paras = paragraphsOf(fromWriter(p, raw), p);
    expect(paras.slice(1, 3)).toEqual(["First paragraph that was wrapped by the writer.", "Second paragraph that was also wrapped, mentioning Acme Labs."]);
  });

  it("keeps greeting, closing and the signature block (name, LinkedIn, GitHub) line-for-line", () => {
    const body = fromWriter(p, hardWrap("I hope you're doing well. I'm writing about the Backend Engineer opportunity at Acme Labs and would be grateful for a referral.", 40));
    expect(body.startsWith(`${p.greeting}\n\n`)).toBe(true);
    expect(body.endsWith(`\n\n${signatureFor(p)}`)).toBe(true);
    expect(signatureFor(p).split("\n")).toEqual(["Best regards,", p.member.fullName, `LinkedIn: ${p.member.linkedinUrl}`, `GitHub: ${p.member.githubUrl}`]);
    expect(body.match(/I have attached my resume/g)?.length).toBe(1);
    expect(body).toContain(p.member.linkedinUrl);
    expect(body).toContain(p.member.githubUrl);
  });

  it("a hard-wrapped writer glued sign-off is still removed and the body stays continuous", () => {
    const cleaned = cleanParagraphs(["Para one wrapped\nacross lines.", `Para two ends here.\nBest regards,\n${p.member.fullName}`], p.member.fullName);
    expect(cleaned).toEqual(["Para one wrapped across lines.", "Para two ends here."]);
  });

  it("an e-mail with reflowed paragraphs still passes validation", () => {
    const body = assembleEmail(p, composeFallback(p).map((x) => hardWrap(x, 50)));
    expect(validateEmail(body, p)).toEqual([]);
    expect(body).toBe(assembleEmail(p, composeFallback(p)));
  });

  it("the MIME message Gmail receives carries the same paragraph structure and the recipient", () => {
    const body = assembleEmail(p, composeFallback(p).map((x) => hardWrap(x, 50)));
    const raw = buildRawMessage({ to: "rahul@acme.example", subject: p.subject, body });
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    expect(mime).toContain("To: rahul@acme.example");
    expect(mime).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(mime).not.toContain("format=flowed");
    const encoded = mime.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n/g, "");
    const decoded = Buffer.from(encoded, "base64").toString("utf8").replace(/\r\n/g, "\n");
    expect(decoded).toBe(body);
    for (const para of paragraphsOf(decoded, p)) expect(para).not.toContain("\n");
  });
});

describe("long paragraphs", () => {
  it("a paragraph far wider than any screen stays a single line", () => {
    const p = plan("anni");
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ") + ". I would be grateful for your consideration at Acme Labs.";
    const body = fromWriter(p, `${hardWrap(long, 30)}\n\nA second short paragraph about Acme Labs.`);
    const paras = paragraphsOf(body, p);
    expect(paras[1]).toBe(long);
    expect(paras[1]).not.toContain("\n");
  });
});
