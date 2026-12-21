export function millPartOnLathe(lathe: string): string {
  return `${lathe} cannot make this part: the CAD analysis reads it as a milled part, with no turned shape to hold and turn it by, so a lathe has no work of its own on it. Listed, not priced.`;
}
