// Tailwind theme for tw.css (build: npm run css). Colours come from CSS variables (see <style> in
// index.html), so dark mode only has to switch the variables. "ink" runs from text (950)
// to light surfaces (900/800). "white" is the card colour: in dark mode it becomes dark.
// Classes are searched in index.html and app.js: always write them in full there (not `text-${colour}`).
const v = (n) => `rgb(var(--${n}) / <alpha-value>)`;
module.exports = {
  content: ['./index.html', './app.js'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'system-ui', 'sans-serif'], logo: ['"Space Grotesk"', 'Inter', 'system-ui', 'sans-serif'] },
      colors: {
        white: v('wit'),
        ink: { 950: v('ink-950'), 900: v('ink-900'), 850: v('ink-850'), 800: v('ink-800'), 700: v('ink-700'), 500: v('ink-500'), 400: v('ink-400'), 300: v('ink-300') },
        up: v('up'),
        down: v('down'),
        warn: v('warn'),
        line: v('line'),
        btc: v('btc'),
      },
    },
  },
};
