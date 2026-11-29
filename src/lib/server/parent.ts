import { adminDb } from "@/lib/server/firebase";
import type {
  ExamResult,
  Lesson,
  LessonMaterial,
  NoteItem,
  ParentView,
  PlanItem,
  QuestionItem,
  QuestionLog,
  StudyTask,
  UserProfile,
} from "@/lib/types";
import { QUESTION_TOPICS } from "@/lib/examConfig";
import { getSubjects, getTopics } from "@/lib/curriculum";
import { addDays, dateKey, mondayOf, weekKey } from "@/lib/utils";

export async function getParentStudent(token: string): Promise<UserProfile | null> {
  if (!/^[A-Za-z0-9-]{16,128}$/.test(token)) return null;

  const db = adminDb();
  const matches = await db.collection("users").where("parentToken", "==", token).limit(2).get();
  if (matches.size !== 1) return null;

  const [match] = matches.docs;
  const student = { ...match.data(), uid: match.id } as UserProfile;
  if (student.role !== "STUDENT" || !student.teacherId) return null;

  const teacher = await db.collection("users").doc(student.teacherId).get();
  return teacher.get("role") === "TEACHER" ? student : null;
}

export async function buildParentView(student: UserProfile): Promise<ParentView> {
  const studentId = student.uid;
  const teacherId = student.teacherId!;
  const db = adminDb();
  const currentTime = new Date();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(currentTime);
  const now = new Date(`${today}T12:00:00`);
  const records = (name: string) => db.collection(name)
    .where("studentId", "==", studentId)
    .where("teacherId", "==", teacherId);
  const mapDocs = <T,>(snapshot: FirebaseFirestore.QuerySnapshot): T[] =>
    snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as T);

  const [lessons, tasks, exams, plans, logs, notes, materials, bankQuestions] = await Promise.all([
    records("lessons").get().then(mapDocs<Lesson>),
    records("tasks").where("week", "==", weekKey(now)).get().then(mapDocs<StudyTask>),
    records("exam_results").get().then(mapDocs<ExamResult>),
    records("plans").get().then(mapDocs<PlanItem>),
    records("question_logs").get().then(mapDocs<QuestionLog>),
    records("notes").where("audience", "in", ["PARENT", "BOTH"]).get().then(mapDocs<NoteItem>),
    records("materials").get().then(mapDocs<LessonMaterial>),
    records("questions").select("topic", "status").get().then(mapDocs<QuestionItem>),
  ]);

  const monthFormatter = new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul",
    month: "numeric",
    year: "numeric",
  });
  const monthLessons = lessons.filter(
    (l) => monthFormatter.format(l.startTime.toDate()) === monthFormatter.format(currentTime) && l.status === "COMPLETED"
  );
  const monthHours =
    Math.round(
      (monthLessons.reduce((sum, l) => sum + l.durationMinutes, 0) / 60) * 10
    ) / 10;
  const monthPaidTotal = monthLessons
    .filter((l) => l.paymentStatus === "PAID")
    .reduce((s, l) => s + l.price, 0);
  const monthUnpaidTotal = monthLessons
    .filter((l) => l.paymentStatus === "UNPAID")
    .reduce((s, l) => s + l.price, 0);

  const completedAll = lessons.filter((l) => l.status === "COMPLETED");
  const totalPaidAll = completedAll
    .filter((l) => l.paymentStatus === "PAID")
    .reduce((s, l) => s + l.price, 0);
  const totalUnpaidAll = completedAll
    .filter((l) => l.paymentStatus === "UNPAID")
    .reduce((s, l) => s + l.price, 0);

  lessons.sort((a, b) => b.startTime.toMillis() - a.startTime.toMillis());
  const nextLesson = lessons.findLast((lesson) =>
    lesson.status !== "CANCELLED" && lesson.startTime.toMillis() > currentTime.getTime(),
  );
  const recentLessons = lessons.slice(0, 40);
  if (nextLesson && !recentLessons.includes(nextLesson)) recentLessons.push(nextLesson);
  exams.sort((a, b) => a.date.toMillis() - b.date.toMillis());
  plans.sort((a, b) => b.periodKey.localeCompare(a.periodKey));

  // Haftalık soru çözümü (Pzt-Paz)
  const DAY_NAMES = ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"];
  const weekStart = mondayOf(now);
  const weeklyQuestions = DAY_NAMES.map((day, i) => {
    const key = dateKey(addDays(weekStart, i));
    const count = logs.filter((l) => l.date === key).reduce((s, l) => s + l.count, 0);
    return { day, count };
  });

  // Doğru / Yanlış / Boş toplamları
  let tDogru = 0,
    tYanlis = 0,
    tBos = 0;
  for (const exam of exams) {
    for (const s of Object.values(exam.scores)) {
      tDogru += s.dogru;
      tYanlis += s.yanlis;
      tBos += s.bos ?? 0;
    }
  }

  // Anlaşılmayan konular frekansı
  const freq = new Map<string, number>();
  for (const exam of exams) {
    for (const t of exam.weakTopics ?? []) {
      const key = t.trim();
      if (key) freq.set(key, (freq.get(key) ?? 0) + 1);
    }
  }
  const weakTopics = [...freq.entries()]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  // Hiç çalışılmayan konular (öğrencinin aldığı dersler ve sınıf müfredatı taranır)
  const studentSubs =
    student.enrolledSubjects && student.enrolledSubjects.length > 0
      ? student.enrolledSubjects
      : getSubjects(student.grade, student.targetGroup);

  const curriculumTopics: string[] = [];
  for (const s of studentSubs) {
    const ts = getTopics(s, student.grade, student.targetGroup);
    for (const t of ts) {
      if (!curriculumTopics.includes(t)) curriculumTopics.push(t);
    }
  }

  const group = student.targetGroup ?? "LGS";
  const allTopics =
    curriculumTopics.length > 0
      ? curriculumTopics
      : QUESTION_TOPICS[group].filter((t) => t !== "Diğer");

  const unstudiedTopics = allTopics.filter((topic) => {
    const needle = topic.toLocaleLowerCase("tr");
    const inQuestions = bankQuestions.some((q) =>
      q.topic.toLocaleLowerCase("tr").includes(needle)
    );
    const inPlans = plans.some((p) =>
      p.title.toLocaleLowerCase("tr").includes(needle)
    );
    const inExams = exams.some((e) =>
      Object.keys(e.scores).some((k) =>
        k.toLocaleLowerCase("tr").includes(needle)
      )
    );
    return !inQuestions && !inPlans && !inExams;
  }).slice(0, 12);

  // Veliye yönelik notlar
  notes.sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0));
  const parentNotes = notes
    .filter((n) => n.audience !== "STUDENT")
    .slice(0, 10)
    .map((n) => ({
      text: n.text,
      date: n.createdAt ? n.createdAt.toDate().toISOString() : "",
    }));

  // Ders içerikleri (yapılanlar, Google Drive linki, dosya özetleri)
  materials.sort(
    (a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)
  );
  const parentMaterials = materials.slice(0, 15).map((material) => ({
    id: material.id,
    title: material.title,
    description: material.description,
    date: material.createdAt?.toDate().toISOString() ?? "",
    driveLink: material.driveLink || undefined,
    files: (material.files ?? []).map((file, index) => ({
      name: file.name,
      kind: file.kind,
      href: `/api/veli/${student.parentToken}?materyal=${encodeURIComponent(material.id)}&dosya=${index}`,
    })),
  }));

  // Ödevler / Görevler (Veli takibi)
  const parentTasks = tasks.map((t) => ({
    id: t.id,
    title: t.title,
    subject: t.subject || undefined,
    topic: t.topic || undefined,
    description: t.description || undefined,
    driveLink: t.driveLink || undefined,
    targetQuestions: t.targetQuestions,
    completedQuestions: t.completedQuestions,
    isCompleted: t.isCompleted,
    dueDate: t.dueDate ? t.dueDate.toDate().toISOString() : undefined,
  }));

  return {
    studentName: student.displayName,
    avatarIcon: student.avatarIcon || "",
    grade: student.grade,
    enrolledSubjects: studentSubs || [],
    schoolName: student.schoolName || "",
    targetGroup: student.targetGroup || "LGS",
    weeklyCompleted: tasks.reduce((s, t) => s + t.completedQuestions, 0),
    weeklyTarget:
      student.weeklyTarget ?? tasks.reduce((s, t) => s + t.targetQuestions, 0),
    monthHours,
    monthPaidTotal,
    monthUnpaidTotal,
    totalPaidAll,
    totalUnpaidAll,
    lessons: recentLessons.map((l) => ({
      startTime: l.startTime.toDate().toISOString(),
      durationMinutes: l.durationMinutes,
      subject: l.subject,
      status: l.status,
      paymentStatus: l.paymentStatus,
      price: l.price,
      parentNote: l.parentNote ?? "",
    })),
    exams: exams.slice(-12).map((e) => ({
      examName: e.examName,
      date: e.date.toDate().toISOString(),
      totalNet: e.totalNet,
    })),
    plans: plans.slice(0, 30).map((p) => ({
      title: p.title,
      type: p.type,
      periodKey: p.periodKey,
      targetQuestions: p.targetQuestions,
      isCompleted: p.isCompleted,
      solvedQuestions: p.solvedQuestions ?? 0,
      studentNote: p.studentNote ?? "",
    })),
    weeklyQuestions,
    examTotals: { dogru: tDogru, yanlis: tYanlis, bos: tBos },
    weakTopics,
    unstudiedTopics,
    notes: parentNotes,
    materials: parentMaterials,
    tasks: parentTasks,
  };

}
