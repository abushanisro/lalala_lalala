import { COPILOT_SYSTEM_PROMPT } from '../../modules/copilot/copilot.prompt';
import { STUDIO_SYSTEM_PROMPT } from '../../modules/cost-studio/studio-prompt';
import { INTAKE_ANSWER_SYSTEM } from '../../modules/drawing-readings/intake-answer';
import { INTAKE_PLAN_SYSTEM } from '../../modules/drawing-readings/intake-plan';

import { TIME_UNITS_RULE, timeInWords, timesInWords } from './time-units';

describe('times as the AI writes them', () => {
  it('are seconds under a minute, minutes under an hour, hours from an hour up', () => {
    expect(
      [8.44, 45, 59.94, 59.97, 60, 750, 3594, 3597, 3600, 10404].map(timeInWords),
    ).toEqual([
      '8.4 s',
      '45 s',
      '59.9 s',
      '1 min',
      '1 min',
      '12.5 min',
      '59.9 min',
      '1 h',
      '1 h',
      '2.89 h',
    ]);
  });

  it("is a rule of every chat: beside a part, the copilot, and the New page's Ask and Plan", () => {
    for (const prompt of [
      STUDIO_SYSTEM_PROMPT,
      COPILOT_SYSTEM_PROMPT,
      INTAKE_ANSWER_SYSTEM,
      INTAKE_PLAN_SYSTEM,
    ])
      expect(prompt).toContain(TIME_UNITS_RULE);
  });

  it('are already written in a tool result, so the chat copies "2.89 h" instead of 10404 seconds', () => {
    expect(
      timesInWords({
        operations: [
          {
            operation: 'Rough Milling',
            estimatedSeconds: 10404,
            measured: { seconds: 45, from: 'a time study' },
            phases: [{ phase: 'Cooling', seconds: 12 }],
          },
        ],
        routes: [
          {
            cycleMinutes: 12.5,
            setupTimeMin: 90,
            savedCycleSec: 8.44,
            estimatedSecondsInAll: 900,
            machineTimeHr: 2,
          },
        ],
      }),
    ).toEqual({
      operations: [
        {
          operation: 'Rough Milling',
          estimated: '2.89 h',
          measured: { time: '45 s', from: 'a time study' },
          phases: [{ phase: 'Cooling', time: '12 s' }],
        },
      ],
      routes: [
        {
          cycle: '12.5 min',
          setupTime: '1.5 h',
          savedCycle: '8.4 s',
          estimatedInAll: '15 min',
          machineTime: '2 h',
        },
      ],
    });
  });

  it('leave what is not a time as it is: a minimum, a rate, a count, a time that is not a number, and a key already taken', () => {
    const kept = {
      thicknessMin: 2,
      machineRatePerHr: 40,
      costPerMinute: 1.5,
      setups: 3,
      cycleSeconds: null,
      seconds: 'not timed',
      cycle: 'kept',
      cycleMinutes: 3,
    };
    expect(timesInWords(kept)).toEqual({ ...kept, cycleMinutes: '3 min' });
  });
});
