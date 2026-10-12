/**
 * Factory for the pointer source of a channel. Construction is cheap and side-effect free; the
 * camera, models and worker are only acquired by `start()`. The heavy libraries stay out of the
 * main bundle: tasks-vision is imported dynamically by HeadSource, and webeyetrack only inside
 * the gaze worker.
 */
import type { ChannelKind } from '../core/types.ts';
import { GazeSource, type GazeSourceOptions } from './GazeSource.ts';
import { HeadSource, type HeadSourceOptions } from './HeadSource.ts';
import { MouseSource, type MouseSourceOptions } from './MouseSource.ts';

export interface CreateSourceOptions {
  mouse?: MouseSourceOptions;
  head?: HeadSourceOptions;
  gaze?: GazeSourceOptions;
}

export type AnySource = MouseSource | HeadSource | GazeSource;

export function createSource(kind: 'mouse', opts?: CreateSourceOptions): MouseSource;
export function createSource(kind: 'head', opts?: CreateSourceOptions): HeadSource;
export function createSource(kind: 'gaze', opts?: CreateSourceOptions): GazeSource;
export function createSource(kind: ChannelKind, opts?: CreateSourceOptions): AnySource;
export function createSource(kind: ChannelKind, opts: CreateSourceOptions = {}): AnySource {
  switch (kind) {
    case 'mouse':
      return new MouseSource(opts.mouse);
    case 'head':
      return new HeadSource(opts.head);
    case 'gaze':
      return new GazeSource(opts.gaze);
  }
}
