import "server-only";
import { cache } from "react";
import { ServiceConfigurationError } from "./env";
import { redirect } from "next/navigation";
import { supabase } from "./supabase/server";
export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
async function authenticatedUser() {
  const db = await supabase();
  const {
    data: { user },
    error,
  } = await db.auth.getUser();
  if (error || !user) throw new AppError(401, "로그인이 필요합니다.");
  return { db, user };
}

async function assertActiveProfile(
  db: Awaited<ReturnType<typeof supabase>>,
  userId: string,
) {
  const { data: profile, error } = await db
    .from("profiles")
    .select("status")
    .eq("id", userId)
    .maybeSingle();
  if (error)
    throw new AppError(503, "DB 설정이 아직 완료되지 않았습니다.");
  if (!profile || profile.status !== "active")
    throw new AppError(403, "초대 수락 또는 계정 활성화가 필요합니다.");
}

export async function requireActiveUser() {
  const account = await authenticatedUser();
  await assertActiveProfile(account.db, account.user.id);
  return account;
}

const viewer = cache(async () => {
  const { db, user } = await authenticatedUser();
  const [, { data: role }] = await Promise.all([
    assertActiveProfile(db, user.id),
    db.from("app_user_roles").select("role").eq("user_id", user.id).maybeSingle(),
  ]);
  return { db, user, isAdmin: role?.role === "admin" };
});

export async function requireUser(admin = false) {
  const account = await viewer();
  if (admin && !account.isAdmin)
    throw new AppError(403, "관리자만 사용할 수 있습니다.");
  return account;
}
export async function pageUser(admin = false) {
  try {
    return await requireUser(admin);
  } catch (e) {
    if (e instanceof ServiceConfigurationError) redirect("/setup");
    if (e instanceof AppError) {
      if (e.status === 401) redirect("/login");
      redirect("/login?notice=" + encodeURIComponent(e.message));
    }
    throw e;
  }
}
