/** Shared registration rules. The button and registerUser both use this, so a crafted request cannot skip the form. */

export type SignupInput = {
  name: string;
  email: string;
  phone: string;
  password: string;
  confirm?: string;
  terms?: boolean;
};

const EMAIL = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

export function signupIssues(input: SignupInput): string[] {
  const issues: string[] = [];
  const name = String(input.name || "").trim();
  if (name.length < 2 || name.length > 80 || !/[a-z]/i.test(name)) issues.push("Enter your full name.");
  const email = String(input.email || "").trim();
  if (!EMAIL.test(email) || email.length > 120) issues.push("Enter a valid email address.");
  const phone = String(input.phone || "").trim();
  const digits = phone.replace(/\D/g, "");
  if (!/^\+?[\d\s().-]{8,22}$/.test(phone) || digits.length < 8 || digits.length > 15) issues.push("Enter a valid phone number.");
  if (String(input.password || "").length < 8) issues.push("Use at least 8 characters.");
  if (input.password !== input.confirm) issues.push("Passwords do not match.");
  if (input.terms !== true) issues.push("Agree to the terms to create an account.");
  return issues;
}

export function signupReady(input: SignupInput) {
  return signupIssues(input).length === 0;
}
