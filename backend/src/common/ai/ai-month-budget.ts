/**
 * The monthly budget in US dollars: what the deployment may spend on AI in a UTC calendar month before it stops calling the model.
 *
 * Why it exists: the Anthropic account has a monthly spend limit of its own. When that is reached Anthropic refuses every call of
 * every customer at once, in the middle of whatever was being done, with an error that says nothing to the person. The app stops
 * a little earlier, between calls, and says why.
 *
 * Pure: no network, no database.
 */

/**
 * The share of the account's monthly limit the app spends before it stops. The rest covers what the app cannot see when it checks:
 * calls already running, and what other deployments on the same account have spent since Anthropic's cost report was last complete
 * (the report runs behind by half an hour to a few hours).
 */
export const AI_MONTH_BUDGET_SHARE = 0.9;

/**
 * The month's budget. `setting` is AI_MONTHLY_BUDGET_USD: a positive number is the budget. With none set (or 0, which is what an
 * empty setting reads as) it is AI_MONTH_BUDGET_SHARE of the account's monthly limit. Null: no budget, because neither is known.
 */
export function monthBudgetUsd(setting: number | null | undefined, accountLimitUsd: number | null): number | null {
  if (typeof setting === 'number' && Number.isFinite(setting) && setting > 0) return setting;
  if (accountLimitUsd === null || !Number.isFinite(accountLimitUsd) || accountLimitUsd <= 0) return null;
  return Math.round(accountLimitUsd * AI_MONTH_BUDGET_SHARE * 100) / 100;
}

/** The first moment of the UTC calendar month `now` is in. */
export function monthStartOf(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Anthropic's own figure for the month, as last read: what every key of the account spent, complete up to `asOf`. */
export interface ReportedMonth { startsAt: string; spendUsd: number; asOf: string | null }

/**
 * The moment the deployment's own calls are added from, on top of Anthropic's figure: the moment that figure is complete up to, and
 * never before the month began. Null when there is no figure for this month or it does not say how far it is complete.
 */
export function reportedSince(reported: ReportedMonth | null, now: Date): string | null {
  const month = monthStartOf(now);
  if (reported?.startsAt !== month.toISOString() || reported.asOf === null) return null;
  const asOf = Date.parse(reported.asOf);
  if (!Number.isFinite(asOf)) return null;
  return new Date(Math.max(asOf, month.getTime())).toISOString();
}

/**
 * What has been spent this month, as far as it can be known now. The deployment's own calls are counted the moment they are made;
 * Anthropic's figure also covers the account's other keys (another deployment, a developer's machine) but runs behind. So: its
 * figure plus this deployment's calls since it was complete, and never less than this deployment's own month. A figure for another
 * month is not used.
 */
export function monthSpentUsd(input: { now: Date; ownMonthUsd: number; ownSinceReportUsd: number | null; reported: ReportedMonth | null }): number {
  const own = Math.max(0, input.ownMonthUsd);
  const reported = input.reported;
  if (reported?.startsAt !== monthStartOf(input.now).toISOString()) return own;
  const since = reportedSince(reported, input.now) !== null && input.ownSinceReportUsd !== null ? Math.max(0, input.ownSinceReportUsd) : 0;
  return Math.max(own, Math.max(0, reported.spendUsd) + since);
}
