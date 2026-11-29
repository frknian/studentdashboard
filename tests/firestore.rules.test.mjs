import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setLogLevel,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

setLogLevel("silent");

const projectId = "demo-ogrenci-takip";
const teacherId = "teacher-a";
const studentId = "student-a";
const parentToken = "f58d69bb-4c36-470e-9fed-6d78e4e792b5";
let environment;

before(async () => {
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(emulator, "Run the tests with a local Firestore emulator.");
  const endpoint = new URL(`http://${emulator}`);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname), "A local emulator is required.");
  environment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: endpoint.hostname,
      port: Number(endpoint.port),
      rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8"),
    },
  });
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const batch = writeBatch(db);
    const fixtures = {
      "users/teacher-a": { uid: teacherId, role: "TEACHER" },
      "users/teacher-b": { uid: "teacher-b", role: "TEACHER" },
      "users/student-a": { uid: studentId, role: "STUDENT", teacherId, parentToken },
      "users/student-b": { uid: "student-b", role: "STUDENT", teacherId: "teacher-b" },
      "notes/for-parent": { studentId, teacherId, audience: "PARENT" },
      "notes/for-both": { studentId, teacherId, audience: "BOTH" },
      "tasks/task-a": { studentId, teacherId, isCompleted: false, completedQuestions: 6 },
      "exam_results/exam-a": { studentId, teacherId, examName: "Deneme" },
      "lessons/lesson-a": { studentId, teacherId, status: "CONFIRMED" },
      "parentViews/old-view": { studentId, teacherId },
    };
    for (const [path, fields] of Object.entries(fixtures)) batch.set(doc(db, path), fields);
    await batch.commit();
  });
});

after(async () => {
  await environment?.cleanup();
});

function as(uid) {
  return environment.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
}

test("teacher profile reads and queries stay within the teacher's own students", async () => {
  const teacher = as(teacherId);
  await assertSucceeds(getDoc(doc(teacher, "users", studentId)));
  await assertFails(getDoc(doc(teacher, "users", "student-b")));
  await assertFails(getDocs(collection(teacher, "users")));
  const result = await assertSucceeds(getDocs(query(
    collection(teacher, "users"),
    where("role", "==", "STUDENT"),
    where("teacherId", "==", teacherId),
  )));
  assert.deepEqual(result.docs.map((item) => item.id), [studentId]);
});

test("student registration checks the teacher and keeps profile ownership fields fixed", async () => {
  const student = as(studentId);
  const profile = doc(student, "users", studentId);
  await assertSucceeds(updateDoc(profile, { avatarIcon: "🎓" }));
  await assertFails(updateDoc(profile, { role: "TEACHER" }));
  await assertFails(updateDoc(profile, { teacherId: "teacher-b" }));
  await assertFails(updateDoc(profile, { parentToken: "new-token" }));
  const newStudent = as("new-student");
  const ref = doc(newStudent, "users", "new-student");
  const fields = {
    uid: "new-student",
    role: "STUDENT",
    email: "new-student@example.test",
    displayName: "Yeni Öğrenci",
    parentToken: "f58d69bb-4c36-470e-9fed-6d78e4e792b6",
    createdAt: serverTimestamp(),
    kvkkAcceptedAt: serverTimestamp(),
    kvkkVersion: "1",
  };
  await assertFails(setDoc(ref, { ...fields, teacherId: studentId }));
  await assertSucceeds(setDoc(ref, { ...fields, teacherId }));
  const teacher = as(teacherId);
  await assertSucceeds(updateDoc(doc(teacher, "users", "new-student"), {
    teacherId: deleteField(),
    parentToken: deleteField(),
  }));
});

test("notes use the correct audience and legacy public summaries are closed", async () => {
  const student = as(studentId);
  const teacher = as(teacherId);
  const anonymous = environment.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(student, "notes", "for-parent")));
  await assertSucceeds(getDoc(doc(teacher, "notes", "for-parent")));
  const result = await assertSucceeds(getDocs(query(
    collection(student, "notes"),
    where("studentId", "==", studentId),
    where("audience", "in", ["STUDENT", "BOTH"]),
  )));
  assert.deepEqual(result.docs.map((item) => item.id), ["for-both"]);
  await assertFails(getDoc(doc(anonymous, "parentViews", "old-view")));
  await assertFails(setDoc(doc(teacher, "parentViews", "new-view"), { teacherId, studentId }));
});

test("teacher and student can update the intended exercise and exam fields", async () => {
  const teacher = as(teacherId);
  const student = as(studentId);
  await assertSucceeds(updateDoc(doc(teacher, "tasks", "task-a"), { title: "Güncel ödev" }));
  const task = await getDoc(doc(student, "tasks", "task-a"));
  assert.equal(task.get("completedQuestions"), 6);
  await assertSucceeds(updateDoc(doc(student, "tasks", "task-a"), { isCompleted: true }));
  await assertFails(updateDoc(doc(student, "tasks", "task-a"), { title: "Ödev" }));
  await assertSucceeds(updateDoc(doc(student, "exam_results", "exam-a"), { examName: "Deneme 2" }));
  await assertFails(updateDoc(doc(as("teacher-b"), "exam_results", "exam-a"), { examName: "Deneme 3" }));
  await assertFails(updateDoc(doc(student, "lessons", "lesson-a"), { status: "COMPLETED" }));
});

test("schedule markers and related rows can be committed together by the linked teacher", async () => {
  const teacher = as(teacherId);
  const marker = doc(teacher, "users", teacherId, "scheduleImports", "row-a");
  const transaction = () => runTransaction(teacher, async (write) => {
    const current = await write.get(marker);
    if (current.exists()) return false;
    write.set(doc(teacher, "lessons", "schedule-lesson"), { studentId, teacherId });
    write.set(doc(teacher, "plans", "schedule-plan"), { studentId, teacherId });
    write.set(marker, { lesson: true, plan: true, updatedAt: serverTimestamp() });
    return true;
  });
  assert.equal(await assertSucceeds(transaction()), true);
  assert.equal(await assertSucceeds(transaction()), false);
  await assertFails(getDoc(doc(as("teacher-b"), marker.path)));
  await assertFails(setDoc(doc(teacher, "lessons", "out-of-scope"), { studentId: "student-b", teacherId }));
});

test("a failed write leaves the lesson unchanged and another student's notifications are inaccessible", async () => {
  const teacher = as(teacherId);
  const lesson = doc(teacher, "lessons", "lesson-a");
  const batch = writeBatch(teacher);
  batch.update(lesson, { status: "COMPLETED" });
  batch.set(doc(teacher, "materials", "invalid-material"), { studentId: "student-b", teacherId });
  await assertFails(batch.commit());
  assert.equal((await getDoc(lesson)).get("status"), "CONFIRMED");

  const fields = { senderId: teacherId, recipientId: studentId, read: false, link: "/panel/takvim" };
  const notification = doc(teacher, "notifications", "notification-a");
  await assertSucceeds(setDoc(notification, fields));
  await assertSucceeds(getDoc(doc(as(studentId), notification.path)));
  await assertFails(getDoc(doc(as("student-b"), notification.path)));
});
