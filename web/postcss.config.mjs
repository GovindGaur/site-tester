// Tailwind v4 is a PostCSS plugin and nothing else — there is no tailwind.config.js
// in v4, because the theme is declared in CSS. See styles/tailwind.css, which is
// where the palette, the fonts and the cascade-layer order live.
//
// Next picks this file up for both `next dev` and `next build`; adding it is what
// makes the `@import "tailwindcss/…"` lines in that stylesheet resolve.
export default {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};
