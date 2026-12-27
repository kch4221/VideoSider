export interface HostPlacementController {
  /** Move Shadow DOM host inline above Bilibili's Danmaku box (returns true if placed inline). */
  attachInline: () => boolean;
  /** Move Shadow DOM host onto document.documentElement for floating overlay mode. */
  attachFloating: () => void;
  /** Smoothly reveal the inline host card if scrolled outside viewport. */
  scrollIntoView: () => void;
  /** Returns whether a valid Bilibili sidebar anchor is currently available. */
  hasInlineAnchor: () => boolean;
}
