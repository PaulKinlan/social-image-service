// Versioned Image Artifact Manifest
// Tracks provenance for each generated image: prompt, model, rationale, variants, source snapshot.
// Mock artifacts are unmistakably marked and can never be published as production.

export interface ImageArtifact {
  id: string; // unique hash
  postUrl: string;
  site: string;
  variant: string; // 'editorial-clean', 'conceptual', 'text-forward', or custom
  isDefault: boolean;
  isMock: boolean; // NEVER publish mock artifacts as production
  imageDataPath: string; // relative path to stored PNG
  thumbnailPath: string; // relative path to stored thumbnail
  generation: {
    provider: string; // 'gemini-interactions', 'mock', etc.
    model: string;
    prompt: string;
    rationale: string;
    referenceImages: { path: string; role: string }[]; // reference images used
    interactionId: string | null;
    thinking: string | null;
    generatedAt: string;
    estimatedCost: number | null; // USD
  };
  brand: {
    profileVersion: number;
    masterPromptHash: string;
  };
  post: {
    title: string;
    description: string;
    publishedDate: string | null;
    author: string;
  };
  dimensions: { width: number; height: number };
  fileSize: number; // bytes
  textPolicy: {
    embeddedText: boolean;
    overlayText: boolean;
    legibility: 'legible' | 'illegible' | 'unknown';
  };
  overrides: { intent: string; appliedAt: string; result?: string }[];
  validation: {
    valid: boolean;
    issues: string[];
    validatedAt: string;
  };
}

export interface ArtifactManifest {
  version: number;
  generatedAt: string;
  artifacts: ImageArtifact[];
}

export function createArtifact(
  postUrl: string,
  site: string,
  variant: string,
  imagePath: string,
  provider: string,
  model: string,
  prompt: string,
  rationale: string,
  post: { title: string; description: string; publishedDate: string | null; author: string },
  brandVersion: number,
  isMock: boolean = false,
  estimatedCost: number | null = null,
  measuredDimensions: { width: number; height: number } = { width: 0, height: 0 },
  measuredFileSize: number = 0,
): ImageArtifact {
  return {
    id: crypto.randomUUID(),
    postUrl,
    site,
    variant,
    isDefault: false,
    isMock,
    imageDataPath: imagePath,
    thumbnailPath: imagePath.replace('.png', '-thumb.png'),
    generation: {
      provider,
      model,
      prompt,
      rationale,
      referenceImages: [],
      interactionId: null,
      thinking: null,
      generatedAt: new Date().toISOString(),
      estimatedCost,
    },
    brand: {
      profileVersion: brandVersion,
      masterPromptHash: '',
    },
    post,
    dimensions: measuredDimensions.width > 0 ? measuredDimensions : { width: 0, height: 0 },
    fileSize: measuredFileSize,
    textPolicy: {
      embeddedText: false,
      overlayText: false,
      legibility: 'unknown',
    },
    overrides: [],
    validation: {
      valid: false,
      issues: [],
      validatedAt: new Date().toISOString(),
    },
  };
}

export function addOverride(artifact: ImageArtifact, intent: string): ImageArtifact {
  return {
    ...artifact,
    overrides: [...artifact.overrides, { intent, appliedAt: new Date().toISOString() }],
  };
}
