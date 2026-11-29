import type { PictureType } from './look-model';

/** Where a request stands at the generator. */
export type GenerationState =
  | { state: 'running' }
  /** Done: where its mesh can be fetched from. */
  | { state: 'done'; meshUrl: string }
  /** No mesh will come of it: why, in words for the person. */
  | { state: 'failed'; reason: string };

/**
 * An image-to-3D generator: a service that makes a triangle mesh from one picture. The backend talks to it and nothing else does: the
 * CAD engine has no way out to the network, and the browser never reaches it. One adapter per kind of service, so another one is one
 * new class. The one in use is our own look engine (look-engine/): an open model run on our own machines, with no fee per look.
 */
export interface ImageTo3dProvider {
  /** The kind of service, kept with every look it makes. */
  readonly name: string;
  /** Whether the service answers now, and the model it runs (kept with every look). Throws GeneratorError when it cannot be reached. */
  describe(): Promise<{ model: string }>;
  /**
   * Sends the picture and answers with the service's own id of the request. It does not wait for the mesh. `key` is our own name for
   * the request (the look's id): sent again with the same key, a service makes one look, not two, so a send whose answer was lost can
   * be repeated safely.
   */
  start(picture: { bytes: Buffer; type: PictureType }, key: string): Promise<{ requestId: string }>;
  /** Where the request stands. A request the service no longer knows is failed. */
  check(requestId: string): Promise<GenerationState>;
  /** The mesh's bytes: only from the service itself, following no redirect, and never more than `maxBytes`. */
  fetchMesh(meshUrl: string, maxBytes: number): Promise<Buffer>;
  /** The request's mesh is stored with the part: the service may drop its own copy. Never fails the look. */
  forget(requestId: string): Promise<void>;
}

/** The generator this server is set up with, or null when it has none. */
export const IMAGE_TO_3D = Symbol('IMAGE_TO_3D');

/**
 * The generator did not take or answer a request: it could not be reached, it refused the picture, its queue is full, or it answered
 * in a way that was not understood. The look is not made, and the part is untouched.
 */
export class GeneratorError extends Error {
  constructor(message: string, readonly reason: 'unreachable' | 'refused' | 'busy' | 'bad_answer') {
    super(message);
  }
}
