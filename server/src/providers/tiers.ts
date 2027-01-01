import type { ModelInfo } from '../types.ts';

/** The names that makers give to their small, middle and large models. */
const TIERS = { fast: /luna|haiku/, balanced: /sol|sonnet/, smart: /astra|opus/ } as const;
const FAMILY = /(?:^|\/|:)(?:gpt-(\d+(?:\.\d+)?)-(\w+)|claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?)$/;
/** Marks the newest of each size, so that not everyone has to know dozens of names. */
export function markTiers(models: ModelInfo[]) {
  for (const provider of new Set(models.map((m) => m.provider))) {
    for (const [tier, names] of Object.entries(TIERS) as [keyof typeof TIERS, RegExp][]) {
      const [best] = models.flatMap((model) => {
        const found = model.provider === provider ? FAMILY.exec(model.id) : null;
        return found && names.test(found[2] ?? found[3]) ? [{ model, version: found[1] ? Number(found[1]) : Number(`${found[4]}.${found[5] ?? 0}`), own: found[1] ? 1 : 0 }] : [];
      }).sort((a, b) => b.own - a.own || b.version - a.version);
      if (best) best.model.tier = tier;
    }
  }
}
