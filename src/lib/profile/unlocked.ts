import "server-only";
import { NextResponse } from "next/server";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { gmailOverview } from "@/lib/gmail/overview";
import { listLibraryPhotos, listResumes, type LibraryPhotoInfo, type ResumeInfo } from "@/lib/google-sheets/member-files-service";
import { readProfile, type Profile } from "@/lib/google-sheets/profile-service";
import { listProjects } from "@/lib/google-sheets/projects-service";
import type { Project } from "@/lib/projects/types";
import { unlockCookie } from "./lock-service";

/** Everything the Profile shows, sent ONLY in the response to a successful unlock / password setup. */
export interface UnlockedProfile {
  profile: Profile;
  /** null while the MemberFiles tab does not exist. */
  resumes: ResumeInfo[] | null;
  /** The private Photos library (not the avatar); null while the MemberFiles tab does not exist. */
  photos: LibraryPhotoInfo[] | null;
  /** The member's own Project Library; null while the MemberProjects tab does not exist (or could not be read right now). */
  projects: Project[] | null;
  gmail: { configured: boolean; setUp: boolean; status: string; email?: string };
}

export async function unlockedProfile(memberId: MemberId): Promise<UnlockedProfile> {
  // An optional feature must never stop the Profile from opening: a projects read problem just shows the card as unavailable.
  const [profile, resumes, photos, projects, gmail] = await Promise.all([readProfile(memberId), listResumes(memberId), listLibraryPhotos(memberId), listProjects(memberId).catch(() => null), gmailOverview(memberId, MEMBER_IDS)]);
  return { profile, resumes, photos, projects, gmail: { configured: gmail.configured, setUp: gmail.setUp, status: gmail.me.status, ...(gmail.me.email ? { email: gmail.me.email } : {}) } };
}

/** 200 with the Profile data and the unlock cookie. */
export async function unlockedResponse(memberId: MemberId, token: string): Promise<Response> {
  const res = NextResponse.json({ data: await unlockedProfile(memberId) }, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(unlockCookie(token));
  return res;
}
