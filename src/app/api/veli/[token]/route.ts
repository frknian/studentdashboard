import { adminDb } from "@/lib/server/firebase";
import { buildParentView, getParentStudent } from "@/lib/server/parent";
import type { MaterialFile } from "@/lib/types";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function notFound() {
  return new Response(null, { status: 404, headers: privateHeaders });
}

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const student = await getParentStudent(token);
    if (!student) return notFound();

    const params = new URL(request.url).searchParams;
    const materialId = params.get("materyal");
    const fileIndex = params.get("dosya");
    if (materialId === null && fileIndex === null) {
      return Response.json(await buildParentView(student), { headers: privateHeaders });
    }

    if (!materialId || !/^[A-Za-z0-9_-]{1,128}$/.test(materialId) || !fileIndex?.match(/^[0-4]$/)) {
      return notFound();
    }

    const material = await adminDb().collection("materials").doc(materialId).get();
    if (material.get("studentId") !== student.uid || material.get("teacherId") !== student.teacherId) {
      return notFound();
    }

    const file = (material.get("files") as MaterialFile[] | undefined)?.[Number(fileIndex)];
    if (!file) return notFound();
    const match = file.dataUrl.match(/^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([\s\S]+)$/);
    if (!match) return notFound();

    const filename = encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16)}`,
    );
    return new Response(Buffer.from(match[2], "base64"), {
      headers: {
        ...privateHeaders,
        "Content-Type": match[1],
        "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
      },
    });
  } catch (error) {
    console.error("Veli portalı verisi okunamadı:", error);
    return Response.json({ error: "Veli portalı şu anda yüklenemedi." }, {
      status: 503,
      headers: privateHeaders,
    });
  }
}
