import { CategoryRulePack } from '../types';
import { BUILT_IN_PACKS, DEFAULT_PACK } from './category-packs';

export class CategoryRuleRegistry {
  private readonly packs = new Map<string, CategoryRulePack>();

  constructor(packs: readonly CategoryRulePack[] = BUILT_IN_PACKS, private readonly fallback: CategoryRulePack = DEFAULT_PACK) {
    packs.forEach((p) => this.register(p));
  }

  register(pack: CategoryRulePack): void {
    if (this.packs.has(pack.categoryCode)) throw new Error(`Category pack already registered: ${pack.categoryCode}`);
    this.packs.set(pack.categoryCode, pack);
  }

  resolve(categoryCode: string): CategoryRulePack {
    return this.packs.get(categoryCode) ?? this.fallback;
  }

  registeredCategories(): string[] {
    return [...this.packs.keys()].sort();
  }
}
