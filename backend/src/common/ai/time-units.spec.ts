import { COPILOT_SYSTEM_PROMPT } from '../../modules/copilot/copilot.prompt';
import { STUDIO_SYSTEM_PROMPT } from '../../modules/cost-studio/studio-prompt';
import { INTAKE_ANSWER_SYSTEM } from '../../modules/drawing-readings/intake-answer';
import { INTAKE_PLAN_SYSTEM } from '../../modules/drawing-readings/intake-plan';

import { TIME_UNITS_RULE, timeInWords } from './time-units';

describe('times as the AI writes them', () => {
  it('are seconds under a minute, minutes under an hour, hours from an hour up', () => {
    expect([8.44, 45, 59.94, 59.97, 60, 750, 3594, 3597, 3600, 10404].map(timeInWords))
      .toEqual(['8.4 s', '45 s', '59.9 s', '1 min', '1 min', '12.5 min', '59.9 min', '1 h', '1 h', '2.89 h']);
  });

  it('is a rule of every chat: beside a part, the copilot, and the New page\'s Ask and Plan', () => {
    for (const prompt of [STUDIO_SYSTEM_PROMPT, COPILOT_SYSTEM_PROMPT, INTAKE_ANSWER_SYSTEM, INTAKE_PLAN_SYSTEM]) expect(prompt).toContain(TIME_UNITS_RULE);
  });
});
