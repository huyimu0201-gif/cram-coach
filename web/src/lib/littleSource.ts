import type { LittleSource } from './types';

export const sourceTextRegistry = new Map<string, string>();

export function registerLittleSourceText(
  source: Exclude<LittleSource, 'text'>,
  id: number,
  rawText: string,
) {
  sourceTextRegistry.set(`${source}:${id}`, rawText);
}

