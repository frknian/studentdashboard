import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  updateDoc,
  onSnapshot,
  query,
  serverTimestamp,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { ExamResult, SubjectScore } from "@/lib/types";

export function subscribeExams(
  studentId: string,
  cb: (exams: ExamResult[]) => void,
  teacherId?: string
): () => void {
  const q = query(
    collection(db(), "exam_results"),
    where("studentId", "==", studentId),
    ...(teacherId ? [where("teacherId", "==", teacherId)] : [])
  );
  return onSnapshot(q, (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as ExamResult);
    list.sort((a, b) => a.date.toMillis() - b.date.toMillis());
    cb(list);
  });
}

interface ExamFields {
  examType: string;
  examName: string;
  date: Date;
  scores: Record<string, SubjectScore>;
  totalNet: number;
  weakTopics?: string[];
}

export async function addExam(data: ExamFields & { studentId: string; teacherId: string }): Promise<void> {
  await addDoc(collection(db(), "exam_results"), {
    ...data,
    createdAt: serverTimestamp(),
  });
}

export async function updateExam(examId: string, data: Omit<ExamFields, "examType">): Promise<void> {
  await updateDoc(doc(db(), "exam_results", examId), data);
}

export async function deleteExam(examId: string): Promise<void> {
  await deleteDoc(doc(db(), "exam_results", examId));
}
