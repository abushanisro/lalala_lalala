import { describe, expect, it } from 'vitest';

import { stepSetups } from '@/lib/features/step-setups';

const LATHE = [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }];

describe('how many times the part is held for a step', () => {
  it("a line that states its own setups shows them, with the engine's reason", () => {
    expect(
      stepSetups(
        {
          machineClass: '3_axis_lathe',
          setups: {
            count: 2,
            basis: 'Reached from both ends of the part: one chucking for each end',
          },
        },
        LATHE,
      ),
    ).toEqual({
      text: '2 setups',
      why: 'Reached from both ends of the part: one chucking for each end',
    });
    expect(
      stepSetups(
        {
          machineClass: 'tapping',
          hostMachineClass: '3_axis_lathe',
          setups: { count: 1, basis: 'Reached from one end of the part: one chucking' },
        },
        LATHE,
      )?.text,
    ).toBe('1 setup');
  });

  it("a line with no count of its own is shown within its machine's setups, and says its share is not split out", () => {
    const turning = stepSetups({ machineClass: '3_axis_lathe' }, LATHE);
    expect(turning?.text).toBe('up to 2 setups');
    expect(turning?.why).toBe(
      "The 3 Axis Lathe holds the part 2 times for all of its work. This step's features do not say how they are reached, so its own share of those setups is not split out.",
    );
    expect(
      stepSetups({ machineClass: 'tapping', hostMachineClass: '3_axis_lathe' }, LATHE)
        ?.text,
    ).toBe('up to 2 setups');
    expect(
      stepSetups({ machineClass: '5_axis_mill' }, [
        { machineClass: '5_axis_mill', label: '5 Axis Mill', setups: 1 },
      ]),
    ).toEqual({
      text: 'up to 1 setup',
      why: "The 5 Axis Mill holds the part once for all of its work. This step's features do not say how they are reached, so its own share of those setups is not split out.",
    });
  });

  it('a step on another station, the setup step itself, and a route with no setups on file show nothing', () => {
    expect(stepSetups({ machineClass: 'manual_deburr' }, LATHE)).toBeNull();
    expect(
      stepSetups({ machineClass: '3_axis_lathe', actsOnWholePart: true }, LATHE),
    ).toBeNull();
    expect(stepSetups({ machineClass: '3_axis_lathe' }, undefined)).toBeNull();
    expect(stepSetups({ machineClass: '3_axis_lathe' }, [])).toBeNull();
    expect(stepSetups(undefined, LATHE)).toBeNull();
  });
});
