import Anthropic from '@anthropic-ai/sdk';

import { aiProviderError } from '../../common/ai/ai-service-errors';
import { AiBudgetExceededException, type AiSession } from '../../common/ai/ai-budget.service';
import { INTAKE_SEARCH_MODEL, SEARCH_SYSTEM, SEARCH_WEB, SEARCH_WEB_TOOL, searchKey, searchPrompt, searchRefusal, searchResultFrom } from './intake-search';

import type { PlanSource } from './intake-plan';
import type { IntakeToolOutcome } from './intake-tools';

/** Web searches one question may make. */
export const MAX_ASK_SEARCHES = 5;
const SEARCH_PARTS = 3;
const SEARCH_TIMEOUT_MS = 90_000;
/** Web research is on unless the installation switches it off (INTAKE_WEB_RESEARCH=off), as for the planner. */
const webResearchOn = (): boolean => (process.env.INTAKE_WEB_RESEARCH ?? 'on').toLowerCase() !== 'off';

/** The same search tool the planner has, worded for a question: tooling, fixtures and what things usually cost need current figures. */
export const ASK_SEARCH_WEB_TOOL: Anthropic.Tool = {
  ...SEARCH_WEB_TOOL,
  description: 'Search the public web once, for what the platform\'s own data does not hold: usual tooling and fixture designs for a kind of part, what tooling and fixtures of that kind usually cost, standards, supplier practice. You are given a short report of what the pages say, and the pages (title and link), which you must name beside any figure you take from them. Use general words about the kind of part and process: never a person\'s name, a company, a part number or a file name. A question has a few searches, and words searched before are answered from what was found then, so make each one a new question.',
};

/**
 * The web searches of one question (the planner's rules, kept for Ask): at most MAX_ASK_SEARCHES, words searched before are answered
 * from what was found, and words holding a number from the person's file names never go into a search. Each search is one small call
 * of its own that may search once and reports what the pages say.
 */
export class AskWeb {
  private readonly made = new Map<string, IntakeToolOutcome>();
  private readonly found: PlanSource[] = [];
  private count = 0;
  private off = false;

  /** `most`: how many searches may be made; a step the person waits at is given fewer than a question. */
  constructor(private readonly session: AiSession, private readonly secret: readonly string[], private readonly most = MAX_ASK_SEARCHES) {}

  /** Every page the searches made so far returned: what an answer may cite. */
  get pages(): readonly PlanSource[] { return this.found; }

  async run(rawInput: unknown): Promise<IntakeToolOutcome> {
    const input = (typeof rawInput === 'object' && rawInput !== null ? rawInput : {}) as { query?: unknown; wanted?: unknown };
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, 300) : '';
    const wanted = typeof input.wanted === 'string' ? input.wanted.trim().slice(0, 300) : '';
    const refused = (why: string): IntakeToolOutcome => ({ content: JSON.stringify({ error: why }), isError: true, looked: `Web: ${query || 'no words'}, not searched`, found: why });
    if (query === '') return refused('Not searched: there were no words to search.');
    if (!webResearchOn()) return refused('Web research is switched off for this installation, so nothing was searched. Answer from what you were given.');
    const private_ = searchRefusal(query, this.secret);
    if (private_) return refused(private_);
    const before = this.made.get(searchKey(query));
    if (before) return before;
    if (this.off) return refused('Web search is not switched on for this AI account, so nothing was searched.');
    if (this.count >= this.most) return refused(`This question has made its ${this.most} searches. Answer from what was found, and say what is still unknown.`);

    // The slot is taken before the first await: searches run side by side in one round, and a count made after them lets all pass.
    this.count++;
    let kept = false;
    try {
      const outcome = await this.search(query, wanted, refused);
      kept = !outcome.isError;
      return outcome;
    } finally {
      if (!kept) this.count--;
    }
  }

  /** One search, once its slot is held: the caller gives the slot back unless this returns a report. */
  private async search(query: string, wanted: string, refused: (why: string) => IntakeToolOutcome): Promise<IntakeToolOutcome> {
    const asked: Anthropic.MessageParam = { role: 'user', content: searchPrompt(query, wanted) };
    const content: Anthropic.ContentBlock[] = [];
    try {
      for (let part = 0; part < SEARCH_PARTS; part++) {
        const message = await this.session.create({
          model: INTAKE_SEARCH_MODEL,
          output_config: { effort: 'low' },
          system: SEARCH_SYSTEM,
          tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 1 }],
          messages: content.length > 0 ? [asked, { role: 'assistant', content: [...content] as Anthropic.ContentBlockParam[] }] : [asked],
        }, { timeout: SEARCH_TIMEOUT_MS, maxRetries: 0 });
        content.push(...message.content);
        if (message.stop_reason !== 'pause_turn') break;
      }
    } catch (error) {
      if (error instanceof AiBudgetExceededException) throw error;
      if (error instanceof Anthropic.BadRequestError && /web[ _]?search/i.test(error.message)) { this.off = true; return refused('Web search is not switched on for this AI account, so nothing was searched.'); }
      return refused(aiProviderError(error) instanceof Anthropic.RateLimitError ? 'The AI is busy just now, so nothing was searched.' : 'The search could not be made just now.');
    }
    const result = searchResultFrom(content);
    if (!result.ok) return refused(`The search did not work: ${result.why}.`);
    for (const page of result.pages) if (!this.found.some(known => known.url === page.url)) this.found.push(page);
    const outcome: IntakeToolOutcome = {
      content: JSON.stringify({ report: result.found, pages: result.pages.slice(0, 6) }),
      looked: `Web: ${query}, ${result.pages.length} page${result.pages.length === 1 ? '' : 's'}`,
      found: result.found,
    };
    this.made.set(searchKey(query), outcome);
    return outcome;
  }
}

export { SEARCH_WEB };
