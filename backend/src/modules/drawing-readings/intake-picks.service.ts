import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';

import { INTAKE_PICK_SCHEMA, INTAKE_PICK_SYSTEM, IntakePickError, pickPrompt, pickRequestFrom, picksFrom, type IntakePick, type PickRequest } from './intake-pick';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { classWords, compatVerdict, groupsThatMake, resolveStatedMaterial, whyNotMade } from '../raw-materials/process-material-compat';
import { ProcessMaterialCompatService } from '../raw-materials/process-material-compat.service';

/** A pick is a short choice from a list, made while the person waits at a question: the model the page's answers come from. */
export const INTAKE_PICK_MODEL = 'claude-sonnet-5-5';

/**
 * `ruledOut`: why nothing was picked, when the material the part is stated to be made of rules it out (no listed process makes a
 * part of that material, or the part's process does not): a sentence for the person. No model was asked then.
 */
export interface IntakePicks { picks: IntakePick[]; model: string; ruledOut?: string }

/**
 * Picks from a list for the intake page (a likely material, or the answer the person's words mean), through AiBudgetService like
 * every other AI call: the caller's budget pays for it. Nothing is saved and nothing is created; no picks is a valid answer.
 *
 * Before the model is asked, what the part is stated to be made of rules processes in or out by Master Data
 * (process-material-compat.ts): the model is never offered a process that cannot make the part's material, and is not asked for a
 * grade of a process the material rules out. A pack named "Vacuum Casting" once got the metal Casting group, and then an aluminium
 * alloy "for a cast part", for a polycarbonate cover.
 */
@Injectable()
export class IntakePicksService {
  constructor(private readonly ai: AiBudgetService, private readonly compat: ProcessMaterialCompatService) {}

  async pick(raw: unknown, caller: AiCaller): Promise<IntakePicks> {
    let request: PickRequest;
    try {
      request = pickRequestFrom(raw);          // refused here, before any AI is spent
    } catch (error) {
      if (error instanceof IntakePickError) throw new BadRequestException({ code: 'bad_pick_request', message: error.message });
      throw error;
    }

    const narrowed = await this.byMaterial(request, caller);
    if ('ruledOut' in narrowed) return { picks: [], model: INTAKE_PICK_MODEL, ruledOut: narrowed.ruledOut };   // decided by Master Data: no AI is spent
    request = narrowed.request;

    const session = await this.ai.open(caller, 'drawing_pick');
    try {
      const message = await session.create({
        model: INTAKE_PICK_MODEL,
        system: INTAKE_PICK_SYSTEM[request.purpose],
        output_config: { effort: 'low', format: { type: 'json_schema', schema: INTAKE_PICK_SCHEMA } },
        messages: [{ role: 'user', content: pickPrompt(request) }],
      }, { timeout: 60_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to pick.');
      if (message.stop_reason === 'max_tokens') throw new BadGatewayException('The AI service did not finish its pick.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      try {
        return { picks: picksFrom(JSON.parse(answer), request), model: INTAKE_PICK_MODEL };
      } catch (error) {
        if (error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return a pick.');
        throw error;
      }
    } finally {
      session.close();
    }
  }

  /**
   * The request with the processes the stated material rules out taken off its choices, or why nothing can be picked. The material
   * is what the drawing states, else what the person wrote; when neither names one material, nothing is ruled out.
   */
  private async byMaterial(request: PickRequest, caller: AiCaller): Promise<{ request: PickRequest } | { ruledOut: string }> {
    if (request.purpose !== 'process' && request.purpose !== 'material') return { request };
    const { part } = request;
    if (!part.materialRead && !part.note) return { request };
    const rules = await this.compat.rules(caller);
    const stated = resolveStatedMaterial(part.materialRead, rules) ?? resolveStatedMaterial(part.note, rules);
    if (!stated) return { request };
    if (request.purpose === 'process') {
      const choices = groupsThatMake(rules, request.choices, stated);
      if (choices.length === 0) return { ruledOut: `None of the listed processes makes ${classWords(stated.materialClass)} parts, and the part is stated to be ${stated.type}.` };
      return { request: { ...request, choices } };
    }
    if (part.processGroup && compatVerdict(rules, part.processGroup, stated.materialClass) === 'not_made') {
      return { ruledOut: `${whyNotMade(rules, part.processGroup, stated)} No grade is suggested: choose a process that makes ${classWords(stated.materialClass)} parts, or say that the material has changed.` };
    }
    return { request };
  }
}
