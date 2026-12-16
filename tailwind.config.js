// Tailwind-thema voor tw.css (bouwen: npm run css). Kleuren komen uit CSS-variabelen (zie <style> in
// index.html), zodat de donkere modus alleen de variabelen hoeft om te zetten. "ink" loopt van tekst (950)
// naar lichte vlakken (900/800). "white" is de kaartkleur: in de donkere modus wordt dat donker.
// Klassen worden gezocht in index.html en app.js: schrijf ze daar altijd voluit (niet `text-${kleur}`).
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
