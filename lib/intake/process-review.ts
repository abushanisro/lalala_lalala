import type { ProcessReview, ProcessSuggestion } from '@/lib/api/drawing-readings';

import {
  FLAT_DXF_REASON,
  shapeSummary,
  sized,
  type IntakePlan,
  type PlanPart,
} from './plan';

import type { Entry } from './conversation';

export const processName = (group: string): string =>
  /forging|casting/i.test(group) ? `${group} + Machining` : group;

export const preselected = (suggestion: ProcessSuggestion): string | null =>
  suggestion.options.find((option) => option.available)?.processGroup ?? null;

export const preselection = (review: ProcessReview): (string | null)[] =>
  review.suggestions.map(preselected);

export function approvedFrom(
  review: ProcessReview,
  chosen: readonly (string | null | undefined)[],
): (string | null)[] {
  return review.suggestions.map((suggestion, index) => {
    const asked = chosen[index];
    return suggestion.options.some(
      (option) => option.available && option.processGroup === asked,
    )
      ? (asked ?? null)
      : preselected(suggestion);
  });
}

export const TYPED_WHY = 'The process you typed for this part.';

export function withProcess(
  review: ProcessReview,
  at: number,
  processGroup: string,
): ProcessReview {
  const suggestion = review.suggestions[at];
  if (
    !suggestion ||
    suggestion.options.some((option) => option.processGroup === processGroup)
  )
    return review;
  const options = [
    ...suggestion.options,
    { processGroup, why: TYPED_WHY, available: true },
  ];
  return {
    ...review,
    suggestions: review.suggestions.map((was, index) =>
      index === at ? { ...was, options } : was,
    ),
  };
}

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const processNamed = (typed: string, groups: readonly string[]): string | null =>
  groups.find((group) => plain(group) === plain(typed)) ??
  groups.find((group) => plain(processName(group)) === plain(typed)) ??
  null;

const MAX_READ_ENTRIES = 30;

export const COMMON_PROCESSES: readonly { processGroup: string; why: string }[] = [
  {
    processGroup: 'Stock Machining',
    why: 'Cut from bar or plate stock and machined all over: suits most metal parts at any quantity.',
  },
  {
    processGroup: 'Forging',
    why: 'Closed-die forged, then machined: suits strong metal parts made in larger quantities.',
  },
  {
    processGroup: 'Sheet Metal',
    why: 'Cut and bent from sheet: suits a part of one even thickness.',
  },
  {
    processGroup: 'Plastic Molding',
    why: 'Injection molded: suits a plastic part made in larger quantities.',
  },
];

export function reviewFromReadings(
  parts: readonly PlanPart[],
  groups: readonly string[],
): ProcessReview | null {
  const suggestions: ProcessSuggestion[] = parts
    .filter(sized)
    .slice(0, MAX_READ_ENTRIES)
    .map((part) => {
      const read = part.processGroup
        ? [
            {
              processGroup: part.processGroup,
              why: part.processReason?.trim()
                ? part.processReason.trim()
                : `Its drawing was read as made by ${part.processGroup}.`,
            },
          ]
        : [];
      const sheet =
        part.shape?.kind === 'sheet'
          ? COMMON_PROCESSES.filter((option) => option.processGroup === 'Sheet Metal')
          : [];
      const options = [...read, ...sheet, ...COMMON_PROCESSES]
        .filter(
          (option, i, all) =>
            all.findIndex((other) => other.processGroup === option.processGroup) === i,
        )
        .map((option) => ({
          ...option,
          available: groups.includes(option.processGroup),
        }));
      const material = part.materialRead ? `${part.materialRead}. ` : '';
      return {
        part: part.name,
        refs: [
          part.file,
          ...(part.model && part.model !== part.file ? [part.model] : []),
        ],
        understood: `${material}${shapeSummary(part.shape, part.holes)}. The AI could not check these processes against the part: choose the one it is made by.`,
        options,
      };
    });
  return suggestions.length > 0 ? { suggestions, sources: [] } : null;
}

const reviewed = (part: PlanPart): boolean => sized(part) && part.earlier === undefined;

const fileKey = (name: string): string =>
  (name.split('/').pop() ?? name)
    .replace(/ \(as STEP\)$/i, '')
    .trim()
    .toLowerCase();

export function suggestionFor(
  review: ProcessReview,
  part: Pick<PlanPart, 'file' | 'model'>,
  parts: number,
): number {
  const own = new Set([part.file, ...(part.model ? [part.model] : [])].map(fileKey));
  const at = review.suggestions.findIndex((suggestion) =>
    suggestion.refs.some((ref) => own.has(fileKey(ref))),
  );
  return at >= 0 ? at : parts === 1 && review.suggestions.length === 1 ? 0 : -1;
}

const SHEET_METAL = 'Sheet Metal';

export function withFlatPatterns(
  review: ProcessReview,
  parts: readonly PlanPart[],
  groups: readonly string[],
): ProcessReview {
  if (!groups.includes(SHEET_METAL)) return review;
  let now = review;
  for (const part of parts) {
    if (part.flatDxf === undefined) continue;
    const at = suggestionFor(now, part, parts.length);
    const suggestion = now.suggestions[at];
    if (!suggestion) continue;
    const had = suggestion.options.find((option) => option.processGroup === SHEET_METAL);
    const first = {
      processGroup: SHEET_METAL,
      why: FLAT_DXF_REASON,
      available: true,
      ...(had?.dfm ? { dfm: had.dfm } : {}),
    };
    const options = [
      first,
      ...suggestion.options.filter((option) => option.processGroup !== SHEET_METAL),
    ];
    now = {
      ...now,
      suggestions: now.suggestions.map((was, index) =>
        index === at ? { ...was, options } : was,
      ),
    };
  }
  return now;
}

export function withApproved(
  plan: IntakePlan,
  review: ProcessReview,
  approved: readonly (string | null)[],
): { plan: IntakePlan; left: PlanPart[] } {
  const costed = plan.parts.filter(reviewed).length;
  const left: PlanPart[] = [];
  const parts = plan.parts.map((part) => {
    if (!reviewed(part)) return part;
    const at = suggestionFor(review, part, costed);
    const suggestion = review.suggestions[at];
    if (!suggestion) return part;
    const processGroup = approved[at] ?? null;
    if (processGroup === null) {
      left.push(part);
      return { ...part, processGroup: null, grade: null };
    }
    const why =
      suggestion.options.find((option) => option.processGroup === processGroup)?.why ??
      null;
    return {
      ...part,
      processGroup,
      processReason: why ?? part.processReason,
      ...(part.processGroup === processGroup ? {} : { grade: null }),
    };
  });
  return { plan: { ...plan, parts }, left };
}

export function withoutRemoved(
  review: ProcessReview,
  removed: readonly boolean[],
): { review: ProcessReview; names: string[] } {
  if (!removed.some(Boolean)) return { review, names: [] };
  return {
    review: {
      ...review,
      suggestions: review.suggestions.filter((_, at) => removed[at] !== true),
    },
    names: review.suggestions
      .filter((_, at) => removed[at] === true)
      .map((suggestion) => suggestion.part),
  };
}

export function planWithout(
  plan: IntakePlan,
  review: ProcessReview,
  removed: readonly boolean[],
): IntakePlan {
  const costed = plan.parts.filter(reviewed).length;
  return {
    ...plan,
    parts: plan.parts.filter(
      (part) => !reviewed(part) || removed[suggestionFor(review, part, costed)] !== true,
    ),
  };
}

export const fromFile = (suggestion: ProcessSuggestion, file: string): boolean =>
  suggestion.refs.some((ref) => fileKey(ref) === fileKey(file));

const named = (suggestion: ProcessSuggestion): string =>
  `${suggestion.part}${suggestion.refs.length > 0 ? ` [${suggestion.refs.join(', ')}]` : ''}`;

export function reviewInWords(review: ProcessReview): string {
  return `I gave these processes to review, each part's first my recommendation:\n${review.suggestions
    .map(
      (suggestion) =>
        `- ${named(suggestion)}: ${suggestion.options.map((option) => `${option.processGroup}${option.available ? '' : ' (not available here)'}`).join(', ')}`,
    )
    .join('\n')}`;
}

export function approvedInWords(
  review: ProcessReview,
  approved: readonly (string | null)[],
): string {
  return `I approve these processes:\n${review.suggestions.map((suggestion, index) => `- ${named(suggestion)}: ${approved[index] ?? 'none of them is costed here, so leave it without a cost'}`).join('\n')}`;
}

export function passedBy(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex((entry) => entry.id === entryId);
  const entry = thread[at];
  if (entry?.kind !== 'processes' || entry.from !== 'planner' || entry.approved)
    return false;
  return thread
    .slice(at + 1)
    .some(
      (later) =>
        later.kind === 'user' ||
        later.kind === 'plan' ||
        later.kind === 'assembly_plan' ||
        later.kind === 'question',
    );
}
