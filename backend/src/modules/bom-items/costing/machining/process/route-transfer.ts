// Work a machined route's machine cannot make, made on another machine (user decision 2026-12-03): the pieces that say which lines
// of a quote are a machine's own, and where another machine's lines go in a route. Pure.

interface HostedLine { machineClass: string; hostMachineClass?: string }
const hostedBy = (line: HostedLine, machineClass: string) => line.machineClass === machineClass || line.hostMachineClass === machineClass;

/**
 * The lines at the head of a milling quote that its machine itself runs: its cutting, its drilling, its part setup and the tapping it
 * hosts. They are what the engine prices from the operations it was given, and they come before the lines of every other machine
 * (deburring, grinding, inspection), which a quote of some of a part's operations states again and which are the route's own to state.
 */
export function ownMachineLines<L extends HostedLine>(lines: readonly L[], machineClass: string): L[] {
  const end = lines.findIndex((line) => !hostedBy(line, machineClass));
  return lines.slice(0, end < 0 ? lines.length : end);
}

/** Where another machine's lines go in a route: after the last line the route's own machine runs, or first when it runs none. */
export function afterOwnMachine(lines: readonly HostedLine[], machineClass: string): number {
  return 1 + lines.reduce((last, line, index) => (hostedBy(line, machineClass) ? index : last), -1);
}

/**
 * What a route that leaves work to another machine is checked for before it may be recommended (project owner's decision of
 * 2026-12-03: "recommend the cheaper route automatically, but only after checking feature accessibility, machining feasibility,
 * setups, tolerances, tooling and inspection; show unverified alternatives as requiring review").
 */
export type ComposedRouteCheck = 'accessibility' | 'feasibility' | 'setups' | 'tolerances' | 'tooling' | 'inspection';

/** The facts of one such route. Each is what the engines computed; nothing here is judged by a threshold of this file's own. */
export interface ComposedRouteFacts {
  /** The names of the two machines, for the reasons. */
  own: string;
  away: string;
  /** The part's flat faces and walls that none of its setups reaches by direction (setup-axis-rule.ts placeFaces): which machine makes them was not read. */
  facesUnreached: number;
  /** Each machine holds the part (its envelope and weight) and has a rate on file. */
  ownHoldsThePart: boolean;
  awayHoldsThePart: boolean;
  /** The processes of the route's lines that could not be costed. */
  unpricedLines: readonly string[];
  /**
   * The sides the part is cut from in all (its approach directions; null: not read), and how many of them each machine is given. Every
   * side must be one machine's: the clampings each machine needs for its sides are its own count (setup-axis-rule.ts clampingsOnMill).
   */
  setups: { all: number | null; own: number; away: number };
  /** The other machine's work is costed with a part setup of its own. */
  awaySetupCosted: boolean;
  /** Why a tolerance of the part is not settled: not judged, or the finer operation it needs could not be priced. */
  tolerancesUnsettled: readonly string[];
  /** Why the workholding of a setup is not settled, on either machine: no holder chosen, or an item made for the part not costed. */
  toolingUnsettled: readonly string[];
  /** The route has an inspection line, and it is costed. */
  inspectionCosted: boolean;
}

export interface ComposedRouteFinding { check: ComposedRouteCheck; reason: string }

/** The checks the route does not pass, each with why, in the order they are named. None: the route is verified and may be recommended. */
export function composedRouteReview(facts: ComposedRouteFacts): ComposedRouteFinding[] {
  const findings: ComposedRouteFinding[] = [];
  const fail = (check: ComposedRouteCheck, reason: string) => { findings.push({ check, reason }); };
  if (facts.facesUnreached > 0) {
    fail('accessibility', `${facts.facesUnreached} face${facts.facesUnreached === 1 ? ' is' : 's are'} reached by none of the part's setups, so which of the two machines makes ${facts.facesUnreached === 1 ? 'it' : 'them'} was not read`);
  }
  if (!facts.ownHoldsThePart) fail('feasibility', `the ${facts.own} does not hold the part, or has no rate on file`);
  if (!facts.awayHoldsThePart) fail('feasibility', `the ${facts.away} does not hold the part, or has no rate on file`);
  if (facts.unpricedLines.length > 0) fail('feasibility', `not costed: ${[...new Set(facts.unpricedLines)].join(', ')}`);
  if (facts.setups.all === null) fail('setups', "the sides the part is cut from were not read");
  else if (facts.setups.own + facts.setups.away !== facts.setups.all) {
    fail('setups', `the part is cut from ${facts.setups.all} side${facts.setups.all === 1 ? '' : 's'}, and the two machines are given ${facts.setups.own} and ${facts.setups.away}`);
  }
  if (!facts.awaySetupCosted) fail('setups', `the work on the ${facts.away} is not costed with a part setup of its own`);
  for (const reason of facts.tolerancesUnsettled) fail('tolerances', reason);
  for (const reason of facts.toolingUnsettled) fail('tooling', reason);
  if (!facts.inspectionCosted) fail('inspection', 'the route has no costed inspection');
  return findings;
}

/** The findings as one sentence for the route's row: "Requires review before it is recommended: tooling (...); inspection (...)." */
export function reviewSentence(findings: readonly ComposedRouteFinding[]): string {
  return `Requires review before it is recommended: ${findings.map((f) => `${f.check} (${f.reason})`).join('; ')}.`;
}
