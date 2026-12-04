import { createFileRoute, Outlet } from "@tanstack/react-router";

// The list is complaints.index.tsx and the conversation is complaints.$id.tsx.
// This parent has to render Outlet or the conversation route never appears.
export const Route = createFileRoute("/dashboard/complaints")({
  component: ComplaintsLayout,
});

function ComplaintsLayout() {
  return <Outlet />;
}
