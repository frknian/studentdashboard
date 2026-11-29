import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { StudyTask, TaskFeedback } from "@/lib/types";

export function subscribeWeekTasks(
  studentId: string,
  week: string,
  cb: (tasks: StudyTask[]) => void,
  teacherId?: string
): () => void {
  const q = query(
    collection(db(), "tasks"),
    where("studentId", "==", studentId),
    ...(teacherId ? [where("teacherId", "==", teacherId)] : []),
    where("week", "==", week)
  );
  return onSnapshot(q, (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StudyTask);
    list.sort((a, b) => Number(a.isCompleted) - Number(b.isCompleted));
    cb(list);
  });
}

export function subscribeAllTasksForStudent(
  studentId: string,
  cb: (tasks: StudyTask[]) => void,
  teacherId?: string
): () => void {
  const q = query(
    collection(db(), "tasks"),
    where("studentId", "==", studentId),
    ...(teacherId ? [where("teacherId", "==", teacherId)] : [])
  );
  return onSnapshot(q, (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StudyTask);
    cb(list);
  });
}

interface TaskFields {
  title: string;
  subject?: string;
  topic?: string;
  description?: string;
  driveLink?: string;
  targetQuestions: number;
  dueDate: Date | null;
}

function taskFields(data: TaskFields) {
  return {
    title: data.title,
    subject: data.subject || null,
    topic: data.topic || null,
    description: data.description || null,
    driveLink: data.driveLink?.trim() || null,
    targetQuestions: data.targetQuestions,
    dueDate: data.dueDate,
  };
}

export function newTaskFields(data: TaskFields & { teacherId: string; studentId: string; week: string }) {
  return {
    ...taskFields(data),
    teacherId: data.teacherId,
    studentId: data.studentId,
    week: data.week,
    completedQuestions: 0,
    isCompleted: false,
    createdAt: serverTimestamp(),
  };
}

export async function addTask(data: Parameters<typeof newTaskFields>[0]): Promise<void> {
  await addDoc(collection(db(), "tasks"), newTaskFields(data));
}

export async function updateTask(taskId: string, data: TaskFields): Promise<void> {
  await updateDoc(doc(db(), "tasks", taskId), taskFields(data));
}

export async function deleteTask(taskId: string): Promise<void> {
  await deleteDoc(doc(db(), "tasks", taskId));
}

export async function addTaskProgress(taskId: string, amount: number): Promise<void> {
  await updateDoc(doc(db(), "tasks", taskId), {
    completedQuestions: increment(amount),
  });
}

export async function completeTask(taskId: string, feedback: TaskFeedback): Promise<void> {
  await updateDoc(doc(db(), "tasks", taskId), {
    isCompleted: true,
    feedback,
  });
}

export async function uncompleteTask(taskId: string): Promise<void> {
  await updateDoc(doc(db(), "tasks", taskId), {
    isCompleted: false,
  });
}
