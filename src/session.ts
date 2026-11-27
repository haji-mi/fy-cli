import type { Preferences } from './config.js';

export interface Turn {
  source: string;
  translation: string;
  targetLanguage: string;
  at: number;
}

export const MAX_TURNS = 6;

export class Session {
  prefs: Preferences;
  turns: Turn[] = [];

  constructor(prefs: Preferences) {
    this.prefs = prefs;
  }

  get last(): Turn | undefined {
    return this.turns[this.turns.length - 1];
  }

  record(turn: Turn): void {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS);
  }

  clear(): void {
    this.turns = [];
  }
}