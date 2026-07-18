// Candidate Generation with Budget Control
// Generates a configurable number of image candidates, stays within budget,
// and selects the best using a defined rubric.

import type { ProviderTransport, ImageGenerationConfig, ImageGenerationResult } from './provider.ts';
import type { PostCreativeBrief } from './creative-brief.ts';

export interface BudgetConfig {
  /** Maximum number of candidates to generate per post. */
  maxCandidates: number;
  /** Maximum cost in USD per post. */
  maxCostPerPost: number;
  /** Cost per image (varies by model). */
  costPerImage: number;
}

export const DEFAULT_BUDGET: BudgetConfig = {
  maxCandidates: 2, // Generate 2 candidates, not always 3
  maxCostPerPost: 0.10, // $0.10 max per post
  costPerImage: 0.034, // NB2 Lite rate; adjust for NB2/Pro
};

export interface CandidateResult {
  variant: string;
  result: ImageGenerationResult;
  prompt: string;
  rationale: string;
  score?: number; // selection rubric score (0-100)
  selected: boolean;
}

export interface SelectionRubric {
  /** Weight for visual quality (0-1). */
  visualQuality: number;
  /** Weight for brand consistency (0-1). */
  brandConsistency: number;
  /** Weight for text legibility (0-1). */
  textLegibility: number;
  /** Weight for content relevance (0-1). */
  contentRelevance: number;
}

export const DEFAULT_RUBRIC: SelectionRubric = {
  visualQuality: 0.3,
  brandConsistency: 0.3,
  textLegibility: 0.2,
  contentRelevance: 0.2,
};

/**
 * Generate candidates for a post within budget.
 * Selects the best candidate using the rubric.
 */
export async function generateCandidates(
  transport: ProviderTransport,
  brief: PostCreativeBrief,
  budget: BudgetConfig = DEFAULT_BUDGET,
  rubric: SelectionRubric = DEFAULT_RUBRIC,
  model: string = 'gemini-3.1-flash-image',
): Promise<CandidateResult[]> {
  // Determine how many candidates we can afford
  const affordableCount = Math.min(
    budget.maxCandidates,
    Math.floor(budget.maxCostPerPost / budget.costPerImage),
  );

  if (affordableCount < 1) {
    throw new Error(`Budget insufficient: max $${budget.maxCostPerPost} / $${budget.costPerImage} per image`);
  }

  // Select which variants to try (from the brief's variant list)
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

    // Score the candidate (in production, this uses vision analysis)
    candidate.score = scoreCandidate(candidate, rubric);
    candidates.push(candidate);
  }

  // Select the highest-scoring candidate
  if (candidates.length > 0) {
    candidates.sort((a, b) => (b.score || 0) - (a.score || 0));
    candidates[0].selected = true;
  }

  return candidates;
}

/**
 * Score a candidate using the rubric.
 * In production, this uses vision analysis (Gemini vision, human review, or heuristics).
 * For now, mock candidates get score 0; real candidates get a placeholder score.
 */
function scoreCandidate(candidate: CandidateResult, rubric: SelectionRubric): number {
  if (candidate.result.isMock) {
    return 0; // Mock candidates always score 0 — should never be selected for production
  }

  // TODO: implement real scoring via vision analysis
  // For now, return a neutral score that can be overridden by manual selection
  return 50;
}

/**
 * Calculate total cost for a batch of posts.
 */
export function estimateBatchCost(
  postCount: number,
  budget: BudgetConfig = DEFAULT_BUDGET,
): { perPost: number; total: number; candidateCount: number } {
  const candidatesPerPost = Math.min(
    budget.maxCandidates,
    Math.floor(budget.maxCostPerPost / budget.costPerImage),
  );
  const perPost = candidatesPerPost * budget.costPerImage;
  return {
    perPost,
    total: perPost * postCount,
    candidateCount: candidatesPerPost,
  };
}
