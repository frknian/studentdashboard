import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

export default async function config(phase: string): Promise<NextConfig> {
  if (phase === PHASE_PRODUCTION_BUILD && process.env.VERCEL_ENV === "production") {
    try {
      const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
      const secret = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (!projectId || !secret) throw new Error();
      const serviceAccount = JSON.parse(secret);
      if (serviceAccount.project_id !== projectId) throw new Error();

      const { cert } = await import("firebase-admin/app");
      const { access_token } = await cert(serviceAccount).getAccessToken();
      const route = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/users/studentdashboard-release-healthcheck`;
      const response = await fetch(route, {
        headers: { Authorization: `Bearer ${access_token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok && response.status !== 404) throw new Error();
      console.info("Production Firestore access verified.");
    } catch {
      throw new Error("Production release stopped: the Firebase Admin credential could not access Firestore.");
    }
  }
  return {};
}
