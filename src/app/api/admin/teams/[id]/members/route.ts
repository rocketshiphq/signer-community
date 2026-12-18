import { handleAddTeamMember } from "@/lib/team-routes";

type TeamMembersRouteContext = {
  params: Promise<{
    id: string;
  }>;
};

// Puts someone in the folder as a plain member: { email }. The membership
// service checks the caller's authority and the address's eligibility.
export async function POST(request: Request, context: TeamMembersRouteContext) {
  const { id } = await context.params;

  return handleAddTeamMember(request, id);
}
