// How a Figma token's state reads on screen, in one place.
//
// The token is entered under Administration → Settings and reported on the
// Compare bar, which is two screens describing the same three-way answer. They
// used to be one screen, so the wording was written once by accident; now it is
// written once on purpose. The distinction that matters most — "we could not ask
// Figma" is not "your token is wrong" — is the kind that goes quietly wrong when
// two copies of it drift, and the whole reason `valid` is nullable.

import type { FigmaTokenCheck } from '@/types';

export interface FigmaTokenLabel {
  /** The state, in the few words that fit beside a field label. */
  text: string;
  /**
   * Whether to draw it as a fault. Only a definite `valid: false` — there is no
   * token, or Figma rejected the one there is. `valid === null` means Figma
   * could not be asked, which is not the token's fault and must not be dressed
   * in the warning colour.
   */
  bad: boolean;
}

export function figmaTokenLabel(
  state: FigmaTokenCheck | null,
  saving = false
): FigmaTokenLabel {
  if (saving) return { text: 'saving…', bad: false };
  if (!state) return { text: 'checking…', bad: false };
  if (state.valid) {
    return {
      text: `✓ ${state.from === 'environment' ? '.env' : 'saved'}${state.handle ? ' · ' + state.handle : ''}`,
      bad: false,
    };
  }
  // Checked before `configured`, because this is the case where we could not
  // find out. Saying "not set" here is what cost people a retype of a token that
  // was already saved.
  if (state.valid === null) return { text: '✓ saved, unverified', bad: false };
  return state.configured
    ? { text: '⚠ Figma rejected it', bad: true }
    : { text: 'not set', bad: true };
}

/** What the empty field invites, which depends on whether one is already held. */
export function figmaTokenPlaceholder(state: FigmaTokenCheck | null): string {
  if (state && state.editable === false) return 'Set by FIGMA_TOKEN in .env';
  // `valid === null` means we could not check, so we cannot claim there is
  // nothing here — inviting a paste is the whole bug.
  return state?.configured || state?.valid === null
    ? 'Paste a new token to replace'
    : 'Paste your Figma token';
}

/**
 * The one piece of news a save produces. Saving and verifying are one moment for
 * the user, so they are one message — and saved-but-unverified is not a failure:
 * the token is written and will be used. Only Figma actually rejecting it is bad
 * news, which is what the second element says.
 */
export function figmaTokenSavedMessage(state: FigmaTokenCheck): [string, boolean] {
  const text = state.valid
    ? state.handle
      ? `Figma token saved and verified — signed in as ${state.handle}.`
      : 'Figma token saved and verified.'
    : `Figma token saved, but ${state.reason}`;
  return [text, state.valid !== false];
}
