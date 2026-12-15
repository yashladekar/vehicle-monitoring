import { WorkspaceSettings } from "@/components/workspace/workspace-settings";

export default async function WorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkspaceSettings id={id} />;
}
