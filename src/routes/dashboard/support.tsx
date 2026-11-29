import { createFileRoute, redirect } from "@tanstack/react-router";
import { SUPPORT_CHAT } from "@/lib/support-link";

export const Route = createFileRoute("/dashboard/support")({
  beforeLoad: () => {
    throw redirect({ href: SUPPORT_CHAT });
  },
  component: () => null,
});