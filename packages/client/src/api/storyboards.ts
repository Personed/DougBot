export type StoryboardFormat = "mp4" | "gif";

export interface StoryboardSelection {
  version: number;
  part: string;
}

export interface StoryboardReview {
  rev: number;
  digest: string;
  composition: {
    template: { id: "portrait-captions"; version: 1 };
    seconds: number;
    scenes: { position: number; seconds: number; title: string; caption: string; transition: "cut"; asset: null }[];
  };
}

export interface StoryboardJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  format: StoryboardFormat;
  artifactId: string | null;
  error: string | null;
}

export interface StoryboardApi {
  get(
    orgId: string,
    artifactId: string,
    query: StoryboardSelection,
  ): Promise<{ available: boolean; stale: boolean; blocked: boolean; job: StoryboardJob | null }>;
  review(orgId: string, artifactId: string, query: StoryboardSelection): Promise<StoryboardReview>;
  request(
    orgId: string,
    artifactId: string,
    input: StoryboardSelection &
      Pick<StoryboardReview, "rev" | "digest"> & { clientRequestId: string; format: StoryboardFormat },
  ): Promise<StoryboardJob>;
  change(orgId: string, artifactId: string, jobId: string, action: "cancel" | "retry"): Promise<StoryboardJob>;
}
