import type { Agent } from "../../../server/types.ts";

// The login folder "default" says nothing to a person, so its email stands in for the name.
export const accountOf = (a: Agent): string => (a.account.name === "default" && a.account.email) || a.account.name;
// Which account and machine an agent runs on, always in this order: "work, desktop". An email is cut at the @.
export const placeOf = (a: Agent): string => [accountOf(a).replace(/(.)@.*/, "$1"), a.machine].filter(Boolean).join(", ");
export const fullPlace = (a: Agent): string => [accountOf(a), a.machine].filter(Boolean).join(", ");
// The whole email shows on hover, and when its row has the focus.
export function Place({ agent, className = "place mono" }: { agent: Agent; className?: string }) {
  const short = placeOf(agent), full = fullPlace(agent);
  return <span className={className} {...(full !== short && { title: full, "data-full": full })}>{short}</span>;
}

const unique = (words: string[]) => [...new Set(words)];
export const placesOf = (agents: Agent[]): string[] => unique(agents.map(placeOf));

