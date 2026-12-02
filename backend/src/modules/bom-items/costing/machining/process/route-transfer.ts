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
