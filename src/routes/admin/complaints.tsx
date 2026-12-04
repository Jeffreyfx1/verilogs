import { createFileRoute, Outlet } from "@tanstack/react-router";

// The list is complaints.index.tsx and the conversation is complaints.$id.tsx.
// Both are children of this route. Without Outlet, a tap updates the URL and
// the list stays on screen, which is what made the cards feel dead.
export const Route = createFileRoute("/admin/complaints")({
  component: AdminComplaintsLayout,
});

function AdminComplaintsLayout() {
  return <Outlet />;
}
