import { NextRequest, NextResponse } from "next/server";

import { adminDb, verifyRequestUser } from "@/lib/server/firebase";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_FILE_BYTES + 8192;

async function readUpload(request: Request): Promise<FormData | null> {
  const contentType = request.headers.get("content-type");
  if (!contentType?.startsWith("multipart/form-data") || !request.body) throw new Error("INVALID_UPLOAD");
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }

  return new Response(Buffer.concat(chunks), { headers: { "Content-Type": contentType } }).formData();
}

function getMimeType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

async function takeQuota(uid: string, sharedKey: boolean) {
  const db = adminDb();
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const day = Math.floor(now / 86_400_000);
  const teacherRef = db.collection("scheduleApiQuotas").doc(`teacher-${uid}`);
  const sharedRef = db.collection("scheduleApiQuotas").doc("shared");
  return db.runTransaction(async (transaction) => {
    const teacher = await transaction.get(teacherRef);
    const shared = sharedKey ? await transaction.get(sharedRef) : null;
    const teacherMinute = teacher.get("minute") === minute ? Number(teacher.get("minuteCount")) : 0;
    const teacherDay = teacher.get("day") === day ? Number(teacher.get("dayCount")) : 0;
    const sharedDay = shared?.get("day") === day ? Number(shared.get("dayCount")) : 0;
    if (teacherMinute >= 5 || teacherDay >= 40 || sharedDay >= 200) return false;

    transaction.set(teacherRef, { minute, minuteCount: teacherMinute + 1, day, dayCount: teacherDay + 1 });
    if (shared) transaction.set(sharedRef, { day, dayCount: sharedDay + 1 });
    return true;
  });
}

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    if (!user) return NextResponse.json({ error: "Giriş yapmanız gerekiyor." }, { status: 401 });
    const profile = await adminDb().collection("users").doc(user.uid).get();
    if (profile.get("role") !== "TEACHER") {
      return NextResponse.json({ error: "Bu işlem öğretmen hesabı gerektirir." }, { status: 403 });
    }

    const formData = await readUpload(req).catch(() => undefined);
    if (formData === undefined) return NextResponse.json({ error: "Dosya yüklemesi geçersiz." }, { status: 400 });
    const file = formData?.get("file");
    if (formData === null || (file instanceof File && file.size > MAX_FILE_BYTES)) {
      return NextResponse.json({ error: "En fazla 4 MB dosya yükleyebilirsiniz." }, { status: 413 });
    }
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Dosya bulunamadı." }, { status: 400 });
    }

    const submittedKey = formData.get("apiKey");
    const clientApiKey = typeof submittedKey === "string" ? submittedKey.trim() : "";
    const apiKey = clientApiKey || process.env.GEMINI_API_KEY?.trim() || "";
    if (!apiKey) {
      return NextResponse.json({ error: "Gemini API anahtarı bulunamadı." }, { status: 400 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const mimeType = getMimeType(bytes);
    if (!mimeType) {
      return NextResponse.json({ error: "PDF, JPEG, PNG veya WebP dosyası yükleyin." }, { status: 415 });
    }
    if (!(await takeQuota(user.uid, !clientApiKey))) {
      return NextResponse.json({ error: "Analiz sınırına ulaşıldı. Daha sonra tekrar deneyin." }, {
        status: 429,
        headers: { "Retry-After": "60" },
      });
    }
    const base64Data = bytes.toString("base64");
    const year = new Intl.DateTimeFormat("en", { timeZone: "Europe/Istanbul", year: "numeric" }).format(new Date());

    const prompt = `
Sen Türkiye müfredatına ve sınav hazırlık sistemine (LGS, YKS, TYT, AYT, KPSS, Koçluk) tam hakim uzman bir eğitim asistanısın.
Sana bir ders çalışma veya kamp programı görseli (ekran görüntüsü, fotoğraf) veya PDF belgesi verildi.
Bu görseldeki veya belgedeki programı çok dikkatli bir şekilde satır satır ve blok blok incele.

ÖNEMLİ KURAL:
Program yalnızca 1 haftalık (7 günlük) olmak zorunda DEĞİLDİR!
10 günlük, 15 günlük, 2-3 haftalık veya 1 aylık uzun periyotlu kamp veya çalışma programları olabilir.
Tabloda kaç gün veya satır varsa HEPSİNİ baştan sona, hiçbir günü atlamadan eksiksiz çıkar.

GÖREVİN:
Tablodaki her bir günü, her bir tarihi ve her bir bloktaki dersi/etüdü ayrıştırarak aşağıdaki JSON formatında çıkar.

DİKKAT EDİLECEK HUSUSLAR:
1. "date": Tablodaki veya metindeki kesin tarihi "YYYY-MM-DD" formatında yaz (örn: "2026-09-24", "2026-10-02"). Görselde yıl yazmıyorsa geçerli yılı (${year}) kabul et. Tarih sütunu veya metni varsa bunu ASLA atlama.
2. "day": Pazartesi, Salı, Çarşamba, Perşembe, Cuma, Cumartesi, Pazar (tarihe veya satıra karşılık gelen gün adı).
3. Bir günde birden fazla blok (örn: "Blok 1: 20 Paragraf", "Blok 2: Fen Bilimleri Okul Konusu Tekrarı + 30 Soru", "Blok 3: Din Kültürü + 20 Soru") varsa, BUNLARIN HER BİRİNİ AYRI BİRER DERS/GÖREV NESNESİ OLARAK EKLE!
4. "time": Belirtilmişse başlangıç saati (örn: "17:00"). Belirtilmemişse günün blok sırasına göre mantıklı bir saat ver (Blok 1 için "16:00", Blok 2 için "17:30", Blok 3 için "19:00", Blok 4 için "20:30" gibi).
5. "durationMinutes": Belirtilmişse o süre, belirtilmemişse 45 veya 60 dk.
6. "subject": Ders adı (Matematik, Fen Bilimleri, Türkçe, Paragraf, Fizik, Kimya, Biyoloji, Geometri, Din Kültürü, T.C. İnkılap Tarihi, İngilizce, Hata Analizi, vb.).
7. "topic": Konu başlığı, detay veya ödev açıklaması (örn: "Okul Konusu Tekrarı", "Okul Konusu & Haftalık Tarama", "Yeni Nesile Geçiş").
8. "targetQuestions": Metinde geçen soru hedefi sayısı (örn: "30 Soru" -> 30, "20 Paragraf" -> 20, "50 Soru" -> 50). Yoksa 0.
9. "note": Ek not veya açıklama.

Yalnızca ve yalnızca GEÇERLİ bir JSON çıktısı üret. Markdown formatında \`\`\`json veya düz JSON olarak ver. Başka hiçbir açıklama yazma.

ÖRNEK ÇIKTI FORMATI:
{
  "items": [
    {
      "date": "2026-09-24",
      "day": "Perşembe",
      "time": "16:00",
      "durationMinutes": 45,
      "subject": "Türkçe",
      "topic": "Paragraf Rutini",
      "targetQuestions": 20,
      "note": "20 Paragraf"
    },
    {
      "date": "2026-09-24",
      "day": "Perşembe",
      "time": "17:30",
      "durationMinutes": 60,
      "subject": "Fen Bilimleri",
      "topic": "Okul Konusu Tekrarı",
      "targetQuestions": 30,
      "note": "30 Soru"
    },
    {
      "date": "2026-09-25",
      "day": "Cuma",
      "time": "16:00",
      "durationMinutes": 45,
      "subject": "Türkçe",
      "topic": "Paragraf Rutini",
      "targetQuestions": 20,
      "note": "20 Paragraf"
    }
  ]
}
`;

    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const geminiPayload = {
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
      },
    };

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(geminiPayload),
      signal: AbortSignal.timeout(45_000),
    });

    if (!response.ok) {
      return NextResponse.json(
        { error: response.status === 429 ? "Gemini istek sınırına ulaşıldı." : "Gemini dosyayı işleyemedi. Anahtarı ve dosyayı kontrol edin." },
        { status: response.status === 429 ? 429 : 502 },
      );
    }

    const geminiResult = await response.json();
    const candidateText =
      geminiResult?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!candidateText) {
      return NextResponse.json(
        { error: "Yapay zeka görselden ders programı içeriği çıkaramadı." },
        { status: 422 }
      );
    }

    let parsedJson;
    try {
      const cleaned = candidateText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();
      parsedJson = JSON.parse(cleaned);
    } catch {
      return NextResponse.json(
        { error: "AI yanıtı JSON formatına dönüştürülemedi." },
        { status: 422 }
      );
    }

    const items = Array.isArray(parsedJson?.items) ? parsedJson.items : [];
    return NextResponse.json({ items });
  } catch {
    return NextResponse.json({ error: "Program şu anda analiz edilemedi. Lütfen tekrar deneyin." }, { status: 502 });
  }
}
