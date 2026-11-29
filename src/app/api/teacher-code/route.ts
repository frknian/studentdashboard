import { adminDb } from "@/lib/server/firebase";

export async function POST(request: Request) {
  try {
    const { code } = await request.json();
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(code)) {
      return Response.json({ valid: false }, { status: 400 });
    }

    const teacher = await adminDb().collection("users").doc(code).get();
    return Response.json({ valid: teacher.get("role") === "TEACHER" });
  } catch {
    return Response.json({ error: "Öğretmen kodu doğrulanamadı." }, { status: 503 });
  }
}
