// Versioned Image Artifact Manifest
// Tracks provenance for each generated image: prompt, model, rationale, variants, source snapshot.

export interface ImageArtifact {
  id: string; // unique hash
  postUrl: string;
  site: string;
  variant: string; // 'editorial-clean', 'conceptual', 'text-forward', or custom
  isDefault: boolean;
  imageDataPath: string; // relative path to stored PNG
  thumbnailPath: string; // relative path to stored thumbnail
  generation: {
    model: string;
    prompt: string;
    rationale: string;
    referenceImages: string[]; // paths to reference images used
    interactionId: string | null;
    thinking: string | null;
    generatedAt: string;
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
  overrides: { intent: string; appliedAt: string }[];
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
  model: string,
  prompt: string,
  rationale: string,
  post: { title: string; description: string; publishedDate: string | null; author: string },
  brandVersion: number,
): ImageArtifact {
  return {
    id: crypto.randomUUID(),
    postUrl,
    site,
    variant,
    isDefault: false,
    imageDataPath: imagePath,
    thumbnailPath: imagePath.replace('.png', '-thumb.png'),
    generation: {
      model,
      prompt,
      rationale,
      referenceImages: [],
      interactionId: null,
      thinking: null,
      generatedAt: new Date().toISOString(),
    },
    brand: {
      profileVersion: brandVersion,
      masterPromptHash: '',
    },
    post,
    dimensions: { width: 1200, height: 630 },
    fileSize: 0,
    overrides: [],
  };
}

export function addOverride(artifact: ImageArtifact, intent: string): ImageArtifact {
  return {
    ...artifact,
    overrides: [...artifact.overrides, { intent, appliedAt: new Date().toISOString() }],
  };
}
