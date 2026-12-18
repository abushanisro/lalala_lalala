interface HostedLine {
  machineClass: string;
  hostMachineClass?: string;
}
const hostedBy = (line: HostedLine, machineClass: string) =>
  line.machineClass === machineClass || line.hostMachineClass === machineClass;

export function ownMachineLines<L extends HostedLine>(
  lines: readonly L[],
  machineClass: string,
): L[] {
  const end = lines.findIndex((line) => !hostedBy(line, machineClass));
  return lines.slice(0, end < 0 ? lines.length : end);
}

export function afterOwnMachine(
  lines: readonly HostedLine[],
  machineClass: string,
): number {
  return (
    1 +
    lines.reduce((last, line, index) => (hostedBy(line, machineClass) ? index : last), -1)
  );
}

export type ComposedRouteCheck =
  'accessibility' | 'feasibility' | 'setups' | 'tolerances' | 'tooling' | 'inspection';

export interface ComposedRouteFacts {
  own: string;
  away: string;
  facesUnreached: number;
  ownHoldsThePart: boolean;
  awayHoldsThePart: boolean;
  unpricedLines: readonly string[];
  setups: { all: number | null; own: number; away: number };
  awaySetupCosted: boolean;
  tolerancesUnsettled: readonly string[];
  toolingUnsettled: readonly string[];
  inspectionCosted: boolean;
}

export interface ComposedRouteFinding {
  check: ComposedRouteCheck;
  reason: string;
}

export function composedRouteReview(facts: ComposedRouteFacts): ComposedRouteFinding[] {
  const findings: ComposedRouteFinding[] = [];
  const fail = (check: ComposedRouteCheck, reason: string) => {
    findings.push({ check, reason });
  };
  if (facts.facesUnreached > 0) {
    fail(
      'accessibility',
      `${facts.facesUnreached} face${facts.facesUnreached === 1 ? ' is' : 's are'} reached by none of the part's setups, so which of the two machines makes ${facts.facesUnreached === 1 ? 'it' : 'them'} was not read`,
    );
  }
  if (!facts.ownHoldsThePart)
    fail(
      'feasibility',
      `the ${facts.own} does not hold the part, or has no rate on file`,
    );
  if (!facts.awayHoldsThePart)
    fail(
      'feasibility',
      `the ${facts.away} does not hold the part, or has no rate on file`,
    );
  if (facts.unpricedLines.length > 0)
    fail('feasibility', `not costed: ${[...new Set(facts.unpricedLines)].join(', ')}`);
  if (facts.setups.all === null)
    fail('setups', 'the sides the part is cut from were not read');
  else if (facts.setups.own + facts.setups.away !== facts.setups.all) {
    fail(
      'setups',
      `the part is cut from ${facts.setups.all} side${facts.setups.all === 1 ? '' : 's'}, and the two machines are given ${facts.setups.own} and ${facts.setups.away}`,
    );
  }
  if (!facts.awaySetupCosted)
    fail(
      'setups',
      `the work on the ${facts.away} is not costed with a part setup of its own`,
    );
  for (const reason of facts.tolerancesUnsettled) fail('tolerances', reason);
  for (const reason of facts.toolingUnsettled) fail('tooling', reason);
  if (!facts.inspectionCosted) fail('inspection', 'the route has no costed inspection');
  return findings;
}

export function reviewSentence(findings: readonly ComposedRouteFinding[]): string {
  return `Requires review before it is recommended: ${findings.map((f) => `${f.check} (${f.reason})`).join('; ')}.`;
}
