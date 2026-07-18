// Candidate Generation with Budget Control
// Generates a configurable number of image candidates, stays within budget,
// and selects the best using a defined rubric.

import type { ProviderTransport, ImageGenerationConfig, ImageGenerationResult } from './provider.ts';
import type { PostCreativeBrief } from './creative-brief.ts';

export interface BudgetConfig {
  maxCandidates: number;
  maxCostPerPost: number;
  costPerImage: number;
}

export const DEFAULT_BUDGET: BudgetConfig = {
  maxCandidates: 2,
  maxCostPerPost: 0.10,
  costPerImage: 0.034,
};

export interface CandidateResult {
  variant: string;
  result: ImageGenerationResult;
  prompt: string;
  rationale: string;
  score?: number;
  selected: boolean;
}

export interface SelectionRubric {
  visualQuality: number;
  brandConsistency: number;
  textLegibility: number;
  contentRelevance: number;
}

export const DEFAULT_RUBRIC: SelectionRubric = {
  visualQuality: 0.3,
  brandConsistency: 0.3,
  textLegibility: 0.2,
  contentRelevance: 0.2,
};

export async function generateCandidates(
  transport: ProviderTransport,
  brief: PostCreativeBrief,
  _budget: BudgetConfig = DEFAULT_BUDGET,
  _rubric: SelectionRubric = DEFAULT_RUBRIC,
  model: string = 'gemini-3.1-flash-image',
): Promise<CandidateResult[]> {
  const budget = _budget;
  const affordableCount = Math.min(
    budget.maxCandidates,
    Math.floor(budget.maxCostPerPost / budget.costPerImage),
  );

  if (affordableCount < 1) {
    throw new Error(`Budget insufficient: max $${budget.maxCostPerPost} / $${budget.costPerImage} per image`);
  }

  const variants = brief.variants.slice(0, affordableCount);
  const candidates: CandidateResult[] = [];

  for (const variant of variants) {
    const config: ImageGenerationConfig = {
      model,
      prompt: `${brief.siteBrand.masterPrompt}\n\n${variant.prompt}`,
      aspectRatio: '16:9',
      imageSize: '1K',
      mimeType: 'image/png',
    };

    const result = await transport.generate(config);
    const candidate: CandidateResult = {
      variant: variant.name,
      result,
      prompt: variant.prompt,
      rationale: variant.rationale,
      selected: false,
    };

    candidate.score = scoreCandidate(candidate);
    candidates.push(candidate);
  }

  // Select the highest-scoring NON-MOCK candidate. If all are mock/unscored, select none. Fail closed.
  const selectable = candidates.filter(c => !c.result.isMock && c.score !== undefined && c.score > 0);
  if (selectable.length > 0) {
    selectable.sort((a, b) => (b.score || 0) - (a.score || 0));
    selectable[0].selected = true;
  }

  return candidates;
}

function scoreCandidate(candidate: CandidateResult): number | undefined {
  if (candidate.result.isMock) return 0;
  // TODO: implement real scoring via vision analysis (Gemini vision, human review)
  // Until then: undefined = unscored = not selectable
  return undefined;
}

export function estimateBatchCost(
  postCount: number,
  budget: BudgetConfig = DEFAULT_BUDGET,
): { perPost: number; total: number; candidateCount: number } {
  const candidatesPerPost = Math.min(
    budget.maxCandidates,
    Math.floor(budget.maxCostPerPost / budget.costPerImage),
  );
  const perPost = candidatesPerPost * budget.costPerImage;
  return { perPost, total: perPost * postCount, candidateCount: candidatesPerPost };
}
