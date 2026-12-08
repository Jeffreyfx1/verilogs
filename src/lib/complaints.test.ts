import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import {
  adminComplaintDesk,
  listMyComplaints,
  noteAdminComplaint,
  readComplaint,
  readComplaintFile,
  replyAdminComplaint,
  replyComplaint,
  setComplaintStatus,
  submitComplaint,
} from "@/lib/complaints.server";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const ada = { id: "usr_cmp_a", role: "customer" as const, name: "Ada", email: "ada-cmp@example.com" };
const bola = { id: "usr_cmp_b", role: "customer" as const, name: "Bola", email: "bola-cmp@example.com" };
const admin = { id: "usr_cmp_admin", role: "admin" as const, name: "Desk", email: "desk-cmp@example.com" };

function shopDoc() {
  return {
    users: [
      { id: ada.id, name: ada.name, email: ada.email, phone: "08031112222", role: "customer", passwordHash: "x", balance: 0, createdAt: "2026-11-01T00:00:00.000Z" },
      { id: bola.id, name: bola.name, email: bola.email, role: "customer", passwordHash: "x", balance: 0, createdAt: "2026-11-01T00:00:00.000Z" },
      { id: admin.id, name: admin.name, email: admin.email, role: "admin", passwordHash: "x", balance: 0, createdAt: "2026-11-01T00:00:00.000Z" },
    ],
    orders: [
      { id: "ord_cmp_a", userId: ada.id, title: "WhatsApp UK", status: "completed", amount: 500, createdAt: "2026-11-20T00:00:00.000Z", phone: "SECRETPHONE", code: "SECRETCODE", delivery: "SECRETDELIVERY" },
      { id: "ord_cmp_b", userId: bola.id, title: "Other person", status: "completed", amount: 900, createdAt: "2026-11-20T00:00:00.000Z", phone: "LEAKPHONE", code: "LEAKCODE", delivery: "LEAKDELIVERY" },
    ],
    notifications: [],
  };
}

async function wipe(sql: Awaited<ReturnType<typeof getSql>>) {
  await sql.query("delete from shop_complaint_attachments where complaint_id in (select id from shop_complaints where user_id in ('usr_cmp_a', 'usr_cmp_b'))");
  await sql.query("delete from shop_complaint_events where complaint_id in (select id from shop_complaints where user_id in ('usr_cmp_a', 'usr_cmp_b'))");
  await sql.query("delete from shop_complaint_messages where complaint_id in (select id from shop_complaints where user_id in ('usr_cmp_a', 'usr_cmp_b'))");
  await sql.query("delete from shop_complaints where user_id in ('usr_cmp_a', 'usr_cmp_b')");
}

async function notesFor(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const doc = JSON.parse(String(rows[0]?.doc || "{}")) as { notifications?: { userId: string; title: string; body: string; href?: string }[] };
  return (doc.notifications || []).filter((note) => note.userId === userId);
}

test("a complaint is stored, replied to, hidden from another customer, and notified", async () => {
  const sql = await getSql();
  const before = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  await wipe(sql);
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [JSON.stringify(shopDoc())]);
  try {
    const badOrder = await submitComplaint(ada, { subject: "Wrong order", category: "Order", body: "This is not my order at all.", orderRef: "ord_cmp_b", clientKey: "client-key-bad-order" });
    assert.equal(badOrder.error, "That order is not on your account.");

    const badShot = await submitComplaint(ada, { subject: "Bad file", category: "Other", body: "This screenshot is not an image.", screenshot: "data:image/png;base64,AAAA", clientKey: "client-key-bad-shot" });
    assert.match(badShot.error || "", /PNG, JPG or WebP/);

    const created = await submitComplaint(ada, {
      subject: "Number never arrived",
      category: "Number",
      body: "I paid for a WhatsApp number and no code arrived.",
      orderRef: "ord_cmp_a",
      screenshot: png,
      clientKey: "client-key-ada-1",
    });
    assert.equal(created.error, null);
    assert.match(created.reference, /^VL-/);
    const again = await submitComplaint(ada, {
      subject: "Number never arrived",
      category: "Number",
      body: "I paid for a WhatsApp number and no code arrived.",
      orderRef: "ord_cmp_a",
      screenshot: png,
      clientKey: "client-key-ada-1",
    });
    assert.equal(again.duplicate, true);
    assert.equal(again.id, created.id);
    const count = await sql.query<{ n: number }>("select count(*)::int as n from shop_complaints where user_id = 'usr_cmp_a'");
    assert.equal(Number(count[0]?.n), 1);

    const desk = await adminComplaintDesk(admin, { q: created.reference, sort: "newest", page: 1 });
    assert.equal(desk.error, null);
    assert.equal(desk.rows.length, 1);
    assert.equal(desk.rows[0]?.userId, ada.id);
    assert.equal(desk.rows[0]?.userName, "Ada");
    assert.equal(desk.rows[0]?.orderRef, "ord_cmp_a");
    assert.equal(desk.stats.fresh >= 1, true);
    assert.equal(desk.stats.unread >= 1, true);
    const deniedDesk = await adminComplaintDesk(ada, { q: created.reference });
    assert.match(deniedDesk.error || "", /admin/);

    const byEmail = await adminComplaintDesk(admin, { q: ada.email, sort: "newest", page: 1 });
    assert.equal(byEmail.rows.some((row) => row.id === created.id), true);
    const unread = await adminComplaintDesk(admin, { q: created.reference, unread: true });
    assert.equal(unread.rows.length, 1);

    const opened = await readComplaint(admin, created.id);
    assert.equal(opened.error, null);
    assert.equal(opened.detail?.order?.title, "WhatsApp UK");
    assert.equal(opened.detail?.order?.amount, 500);
    assert.match(opened.detail?.screenshot || "", /^data:image\/png;base64,/);
    assert.equal(opened.detail?.phone, "08031112222");
    const openedText = JSON.stringify(opened.detail);
    assert.equal(openedText.includes("SECRETPHONE"), false);
    assert.equal(openedText.includes("SECRETCODE"), false);
    assert.equal(openedText.includes("SECRETDELIVERY"), false);
    assert.equal(openedText.includes("LEAKCODE"), false);

    const noted = await noteAdminComplaint(admin, created.id, "Checked the provider. Internal only.");
    assert.equal(noted.error, null);
    const customerBeforeReply = await readComplaint(ada, created.id);
    assert.equal(JSON.stringify(customerBeforeReply.detail).includes("Internal only"), false);
    assert.equal(JSON.stringify(customerBeforeReply.detail).includes("08031112222"), false);
    assert.equal(customerBeforeReply.detail?.complaint.userEmail, "");
    assert.equal(customerBeforeReply.detail?.phone, "");

    const replied = await replyAdminComplaint(admin, created.id, "We are checking that number with the provider.", "awaiting_customer");
    assert.equal(replied.error, null);
    const adaNotes = await notesFor(ada.id);
    assert.ok(adaNotes.some((note) => note.href === `/dashboard/complaints/${created.id}` && note.body.includes(created.reference) && note.title === "Complaint reply"));
    const seen = await readComplaint(ada, created.id);
    assert.equal(seen.detail?.complaint.status, "awaiting_customer");
    assert.ok(seen.detail?.messages.some((item) => item.role === "admin" && item.body.includes("checking that number")));
    assert.equal(JSON.stringify(seen.detail).includes("Internal only"), false);

    const follow = await replyComplaint(ada, created.id, "The code is still missing this morning.");
    assert.equal(follow.error, null);
    const adminView = await readComplaint(admin, created.id);
    assert.ok(adminView.detail?.messages.some((item) => item.body.includes("still missing")));
    assert.ok(adminView.detail?.messages.some((item) => item.internal && item.body.includes("Internal only")));
    const adminNotes = await notesFor(admin.id);
    assert.ok(adminNotes.some((note) => note.href === `/admin/complaints/${created.id}` && note.body.includes(created.reference)));

    const resolved = await setComplaintStatus(admin, created.id, "resolved");
    assert.equal(resolved.error, null);
    const after = await readComplaint(ada, created.id);
    assert.equal(after.detail?.complaint.status, "resolved");
    assert.ok(after.detail?.events.some((event) => event.toStatus === "resolved"));
    const resolvedNotes = await notesFor(ada.id);
    assert.ok(resolvedNotes.some((note) => note.title === "Complaint resolved" && note.href === `/dashboard/complaints/${created.id}`));
    const reopened = await setComplaintStatus(admin, created.id, "under_review");
    assert.equal(reopened.error, null);
    const afterReopen = await readComplaint(ada, created.id);
    assert.equal(afterReopen.detail?.complaint.status, "under_review");
    assert.ok(afterReopen.detail?.events.some((event) => event.note === "Reopened" && event.toStatus === "under_review"));

    const stranger = await readComplaint(bola, created.id);
    assert.equal(stranger.detail, null);
    assert.equal(stranger.error, "Complaint not found.");
    const bolaList = await listMyComplaints(bola);
    assert.equal(bolaList.rows.length, 0);
    const adaList = await listMyComplaints(ada);
    assert.equal(adaList.rows.length, 1);
    assert.equal(adaList.rows[0]?.reference, created.reference);
    const impersonate = await replyAdminComplaint(ada, created.id, "I am pretending to be staff.", "resolved");
    assert.match(impersonate.error || "", /admin/);
    const still = await readComplaint(ada, created.id);
    assert.equal(JSON.stringify(still.detail).includes("pretending"), false);
  } finally {
    await wipe(sql);
    if (before[0]?.doc) await sql.query("update shop_state set doc = $1 where id = 'main'", [before[0].doc]);
    else await sql.query("delete from shop_state where id = 'main'");
  }
});

test("complaint images and voice notes persist for the owner and are refused otherwise", async () => {
  // Local PGLite only. File bytes are crafted headers, not a live microphone or production upload.
  const sql = await getSql();
  const before = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  await wipe(sql);
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [JSON.stringify(shopDoc())]);
  const webm = `data:audio/webm;base64,${Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64")}`;
  const elf = `data:audio/webm;base64,${Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64")}`;
  try {
    const created = await submitComplaint(ada, {
      subject: "Payment not showing",
      category: "Payment",
      body: "I paid and the wallet did not update.",
      clientKey: "client-key-media-1",
    });
    assert.equal(created.error, null);
    const beforeBad = await sql.query<{ n: number }>("select count(*)::int as n from shop_complaint_messages where complaint_id = $1", [created.id]);
    const notesBefore = (await notesFor(ada.id)).length;
    const rejected = await replyAdminComplaint(admin, created.id, "This should not send", "awaiting_customer", { audio: elf, clientKey: "client-key-elf" });
    assert.match(rejected.error || "", /voice note/);
    const tooBig = await replyComplaint(ada, created.id, "", { image: "too-large", clientKey: "client-key-big" });
    assert.match(tooBig.error || "", /1\.2MB/);
    const afterBad = await sql.query<{ n: number }>("select count(*)::int as n from shop_complaint_messages where complaint_id = $1", [created.id]);
    assert.equal(Number(afterBad[0]?.n), Number(beforeBad[0]?.n));
    assert.equal((await notesFor(ada.id)).length, notesBefore);

    const text = await replyAdminComplaint(admin, created.id, "We can see the payment.", "awaiting_customer", { clientKey: "client-key-text-1" });
    assert.equal(text.error, null);
    const textAgain = await replyAdminComplaint(admin, created.id, "We can see the payment.", "awaiting_customer", { clientKey: "client-key-text-1" });
    assert.equal(textAgain.duplicate, true);
    const copies = await sql.query<{ n: number }>("select count(*)::int as n from shop_complaint_messages where complaint_id = $1 and body = $2", [created.id, "We can see the payment."]);
    assert.equal(Number(copies[0]?.n), 1);
    const adaNotes = await notesFor(ada.id);
    assert.equal(adaNotes.filter((note) => note.title === "Complaint reply" && note.href === `/dashboard/complaints/${created.id}`).length, 1);

    const image = await replyAdminComplaint(admin, created.id, "", "awaiting_customer", { image: png, clientKey: "client-key-img-1" });
    assert.equal(image.error, null);
    const voice = await replyAdminComplaint(admin, created.id, "Here is a voice note.", "awaiting_customer", { audio: webm, durationMs: 3200, clientKey: "client-key-aud-1" });
    assert.equal(voice.error, null);
    const seen = await readComplaint(ada, created.id);
    const imageMsg = seen.detail?.messages.find((item) => item.attachments.some((file) => file.kind === "image"));
    const voiceMsg = seen.detail?.messages.find((item) => item.attachments.some((file) => file.kind === "audio"));
    assert.ok(imageMsg);
    assert.equal(imageMsg?.role, "admin");
    assert.equal(voiceMsg?.attachments[0]?.mime, "audio/webm");
    assert.equal(voiceMsg?.attachments[0]?.durationMs, 3200);
    assert.equal(JSON.stringify(seen.detail?.messages).includes("iVBORw0KGgo"), false);
    const times = (seen.detail?.messages || []).map((item) => item.createdAt);
    assert.deepEqual(times, [...times].sort());
    const imageFile = await readComplaintFile(ada, imageMsg?.attachments[0]?.id || "");
    assert.match(imageFile.dataUrl, /^data:image\/png;base64,/);
    const voiceFile = await readComplaintFile(ada, voiceMsg?.attachments[0]?.id || "");
    assert.match(voiceFile.dataUrl, /^data:audio\/webm;base64,/);
    const denied = await readComplaintFile(bola, imageMsg?.attachments[0]?.id || "");
    assert.equal(denied.dataUrl, "");
    assert.equal(denied.error, "File not found.");
    const hidden = await readComplaint(bola, created.id);
    assert.equal(hidden.detail, null);

    const customerVoice = await replyComplaint(ada, created.id, "My reply with audio", { audio: webm, durationMs: 1500, clientKey: "client-key-cust-aud" });
    assert.equal(customerVoice.error, null);
    const adminView = await readComplaint(admin, created.id);
    const fromCustomer = adminView.detail?.messages.find((item) => item.body.includes("My reply with audio"));
    assert.equal(fromCustomer?.role, "customer");
    assert.equal(fromCustomer?.attachments[0]?.kind, "audio");
    const adminPlay = await readComplaintFile(admin, fromCustomer?.attachments[0]?.id || "");
    assert.match(adminPlay.dataUrl, /^data:audio\/webm;base64,/);
    assert.equal(adminView.detail?.complaint.status, "under_review");

    const waiting = await setComplaintStatus(admin, created.id, "awaiting_customer");
    assert.equal(waiting.error, null);
    const resolved = await setComplaintStatus(admin, created.id, "resolved");
    assert.equal(resolved.error, null);
    const reopened = await setComplaintStatus(admin, created.id, "under_review");
    assert.equal(reopened.error, null);
    const end = await readComplaint(admin, created.id);
    assert.equal(end.detail?.complaint.status, "under_review");
    assert.ok(end.detail?.events.some((event) => event.note === "Reopened"));
    const noted = await noteAdminComplaint(admin, created.id, "Do not show this voice note note.");
    assert.equal(noted.error, null);
    const secretEvent = await sql.query(
      `insert into shop_complaint_events (id, complaint_id, from_status, to_status, actor_id, actor_role, note)
       values ('cevt-secret-note', $1, 'under_review', 'under_review', $2, 'admin', 'Supplier key sk-live-do-not-show')`,
      [created.id, admin.id],
    );
    assert.equal(secretEvent.length >= 0, true);
    const internalRow = await sql.query<{ id: string }>("select id from shop_complaint_messages where complaint_id = $1 and internal = true order by created_at desc limit 1", [created.id]);
    await sql.query(
      `insert into shop_complaint_attachments (id, complaint_id, message_id, kind, mime, size_bytes, duration_ms, bytes)
       values ('catt-internal-note', $1, $2, 'image', 'image/png', 3, 0, $3)`,
      [created.id, internalRow[0]?.id || "", Buffer.from([0x89, 0x50, 0x4e])],
    );
    const customerEnd = await readComplaint(ada, created.id);
    assert.equal(JSON.stringify(customerEnd.detail).includes("Do not show this voice note note"), false);
    assert.equal(JSON.stringify(customerEnd.detail).includes("sk-live-do-not-show"), false);
    const adminEnd = await readComplaint(admin, created.id);
    assert.equal(JSON.stringify(adminEnd.detail).includes("sk-live-do-not-show"), true);
    const hiddenFile = await readComplaintFile(ada, "catt-internal-note");
    assert.equal(hiddenFile.dataUrl, "");
    assert.equal(hiddenFile.error, "File not found.");
    const adminFile = await readComplaintFile(admin, "catt-internal-note");
    assert.match(adminFile.dataUrl, /^data:image\/png;base64,/);
    const strangerFile = await readComplaintFile(bola, imageMsg?.attachments[0]?.id || "");
    assert.equal(strangerFile.dataUrl, "");
  } finally {
    await wipe(sql);
    if (before[0]?.doc) await sql.query("update shop_state set doc = $1 where id = 'main'", [before[0].doc]);
    else await sql.query("delete from shop_state where id = 'main'");
  }
});
