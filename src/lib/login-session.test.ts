import assert from "node:assert/strict";
import test from "node:test";
import { freshData } from "./catalog.ts";
import { hashPassword, loginUser } from "./shop-logic.ts";

function customer(patch: { email: string; passwordHash: string; google: boolean }) {
  const data = freshData();
  return {
    ...data,
    users: [
      ...data.users,
      {
        id: "usr_customer",
        name: "Ada Buyer",
        email: patch.email,
        phone: "08031234567",
        passwordHash: patch.passwordHash,
        google: patch.google,
        role: "customer" as const,
        balance: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
}

test("a wrong password and an unknown email share one sentence", async () => {
  const hash = await hashPassword("correct-horse");
  const data = customer({ email: "ada@example.com", passwordHash: hash, google: false });
  const unknown = await loginUser(data, "missing@example.com", "correct-horse");
  const bad = await loginUser(data, "ada@example.com", "wrong-horse");
  assert.equal(unknown.reason, "unknown");
  assert.equal(bad.reason, "bad-password");
  assert.equal(unknown.error, bad.error);
  assert.equal(unknown.error, "Email or password is incorrect.");
  const ok = await loginUser(data, " Ada@Example.com ", "correct-horse");
  assert.equal(ok.error, null);
  assert.equal(ok.reason, "ok");
  assert.equal(ok.userId, "usr_customer");
});

test("a Google account is not told the password is wrong", async () => {
  const data = customer({ email: "ada@example.com", passwordHash: "", google: true });
  const out = await loginUser(data, "ada@example.com", "correct-horse");
  assert.equal(out.reason, "google-only");
  assert.match(out.error || "", /Google sign-in/);
  assert.equal((out.error || "").includes("incorrect"), false);
  const empty = customer({ email: "ada@example.com", passwordHash: "", google: false });
  const hidden = await loginUser(empty, "ada@example.com", "correct-horse");
  assert.equal(hidden.reason, "no-password");
  assert.equal(hidden.error, "Email or password is incorrect.");
});
