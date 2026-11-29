import { apiClient } from "./client";

/** A part's look that is ready: a mesh made from the part's picture (backend look-models/look-model.ts ReadyLook). */
export interface ReadyLook {
  id: string;
  /** A link to the mesh (GLB), good for an hour. The same link comes back while it has life left. */
  url: string;
  createdAt: string;
  /** The model that made it. */
  model: string;
  /** The part's picture was replaced since: this look shows the earlier picture. */
  stale: boolean;
}

/** The newest asking for a look when it is not the look shown: one being made, or one that failed. */
export interface LookAttempt { id: string; status: "generating" | "failed"; createdAt: string; failure: string | null }

/** What the page needs to show a part's look and to offer making one (backend LookState). */
export interface LookState {
  /** A generator is set up on the server. */
  enabled: boolean;
  /** The part has a picture a look can be made from (PNG or JPEG). */
  picture: boolean;
  look: ReadyLook | null;
  attempt: LookAttempt | null;
}

/** A part's 3D model rebuilt as a solid with true faces, at the stated size (backend look-models/look-solids.service.ts LookSolid). */
export interface LookSolid {
  fileName: string;
  /** The solid as a STEP file, to upload as the part's 3D model like any other. */
  stepBase64: string;
  volumeMm3: number;
  surfaceAreaMm2: number;
  /** The size it has: the stated length, width and height. A model whose width is more than 15% off the stated one keeps the width its own proportions give it. */
  sizeMm: [number, number, number];
  holes: { xMm: number; yMm: number; diameterMm: number; fromMm: number; toMm: number }[];
  kept: number;
}

export const lookModelsApi = {
  /**
   * GET /look-models/setup: whether this server can make a 3D model from a picture at all. Null when it cannot be read (a server
   * from before there was such a route, or no answer): the page then goes on as if it cannot.
   */
  setup: () => apiClient.get<{ enabled: boolean }>("/look-models/setup", { timeout: 10_000, silent: true }),
  /**
   * GET /bom-items/:id/look-models/latest: the part's look as it stands. While one is being made, this is also what collects it: the
   * server asks its generator and stores the mesh when it is done, so the call can take as long as the mesh takes to fetch. Null when
   * it could not be read: the preview then shows the costed model alone, as it did before there were looks.
   */
  latest: (itemId: string) => apiClient.get<LookState>(`/bom-items/${itemId}/look-models/latest`, { timeout: 120_000, silent: true }),
  /**
   * POST /bom-items/:id/look-models: asks for a look of the part's stored picture, and answers at once. A look being made, or (unless
   * `again`) a ready look of the same picture, is handed back instead (`reused`). Not retried: each asking is minutes of the generator's time.
   */
  make: (itemId: string, again = false) => apiClient.post<LookState & { reused: boolean }>(`/bom-items/${itemId}/look-models`, { again }, { timeout: 60_000, retry: false }),
  /**
   * POST /bom-items/:id/look-solids: the part's ready 3D model rebuilt by the CAD engine as a solid the analysis can read, at the
   * stated size. Refused (422 not_a_stack) for a domed or free-form part. Nothing is saved: the STEP is uploaded as the part's model.
   */
  solid: (itemId: string, body: { sizeMm: [number, number, number]; name: string }) => apiClient.post<LookSolid>(`/bom-items/${itemId}/look-solids`, body, { timeout: 200_000, retry: false }),
};
