// Draws the charts in the README from results.json and survey.json: node metrics/charts.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const load = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const [results, survey] = [load('results.json'), load('survey.json')];
const out = new URL('../media/charts/', import.meta.url);
mkdirSync(out, { recursive: true });

const THEMES = {
  light: { ink: '#191919', quiet: '#5f6368', line: '#e1e4e8', other: '#a3abb3', bad: '#b3261e', ledger: '#f07b3f', some: '#ffd54a', good: '#0b7a4b', faint: '#e3f1ea', check: '#0b7a4b' },
  dark: { ink: '#efefef', quiet: '#9c9c9c', line: '#30363d', other: '#6e7781', bad: '#c22a2b', ledger: '#f07b3f', some: '#ffd54a', good: '#0aac23', faint: '#12301a', check: '#53c556' },
};
const W = 860;
const text = (x, y, content, fill, { size = 14, weight = 400, anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${content}</text>`;
const box = (x, y, width, height, fill, radius = 3) => `<rect x="${x.toFixed(1)}" y="${y}" width="${width.toFixed(1)}" height="${height}" rx="${radius}" fill="${fill}"/>`;

function save(name, height, draw) {
  for (const [mode, theme] of Object.entries(THEMES)) {
    writeFileSync(new URL(`${name}-${mode}.svg`, out), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" font-family="system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">\n${draw(theme).join('\n')}\n</svg>\n`);
  }
}
const legend = (theme, y, entries) => entries.flatMap(([color, label], i) => [box((i % 2) * 400, y + Math.floor(i / 2) * 24 - 11, 13, 13, theme[color]), text((i % 2) * 400 + 21, y + Math.floor(i / 2) * 24, label, theme.quiet)]);

// 1. Who still downloads what. The wallet library is left out: it uses only Horizon, which works with the versions it installs.
const has = (entry, id) => entry.testnet[id] === 'broken';
const group = (entry) => has(entry, 'payment') || has(entry, 'own-result') ? 'bad' : has(entry, 'latest-ledger') ? 'ledger' : has(entry, 'read-muxed') ? 'some' : 'good';
const majors = [...new Set(results.versions.map(({ version }) => parseInt(version)))];
const byLibrary = results.npm.library;
const total = results.npm.total - Object.values(byLibrary).reduce((sum, n) => sum + n, 0);
const downloads = (entries) => entries.reduce((sum, { version, downloads }) => sum + downloads - (byLibrary[version] ?? 0), 0);
const share = (n) => (100 * n) / total;
const week = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).formatRange(new Date(results.npm.start), new Date(results.npm.end));
save('downloads', 118 + majors.length * 34, (theme) => [
  text(0, 18, `SDK downloads by major version, ${week}, without one wallet library`, theme.ink, { size: 17, weight: 600 }),
  ...legend(theme, 48, [['bad', 'Cannot read the result of its own payment'], ['ledger', 'Reads its payment, cannot read the latest ledger'], ['some', 'Reads both, but not the new kinds of transactions'], ['good', 'Reads everything on the network today']]),
  ...majors.flatMap((major, row) => {
    const [y, own] = [100 + row * 34, results.versions.filter(({ version }) => parseInt(version) === major)];
    let x = 74;
    const parts = ['bad', 'ledger', 'some', 'good'].flatMap((kind) => {
      const width = share(downloads(own.filter((entry) => group(entry) === kind))) * 18;
      if (!width) return [];
      x += width + 2;
      return [box(x - width - 2, y, width, 22, theme[kind])];
    });
    return [text(0, y + 16, `SDK ${major}`, theme.ink, { weight: 600 }), ...parts, text(x + 6, y + 16, `${share(downloads(own)).toFixed(1)}%`, theme.ink)];
  }),
]);

// 2. What breaks where. Versions with the same row are one row.
const COLUMNS = [['own-result', 'Its own', 'payment'], ['events', 'Token', 'events'], ['latest-ledger', 'Latest', 'ledger'], ['read-delegated', 'Delegated', 'approval'], ['read-shared', 'Shared', 'code'], ['read-muxed', 'Payment', 'to W...'], ['transactions', 'Everyone’s', 'transactions'], ['address', 'Show a W...', 'address']];
const column = (i) => 200 + i * 88;
const rows = [];
for (const entry of results.versions) {
  const cells = COLUMNS.map(([id]) => entry.testnet[id] ?? (id === 'own-result' ? 'broken' : 'absent')); // the oldest cannot even send one
  const last = rows.at(-1);
  if (last && String(last.cells) === String(cells)) last.to = entry.version;
  else rows.push({ from: entry.version, to: entry.version, cells });
}
save('versions', 76 + rows.length * 32, (theme) => [
  ...COLUMNS.flatMap(([, top, bottom], i) => [text(column(i), 16, top, theme.ink, { size: 13, weight: 600, anchor: 'middle' }), text(column(i), 34, bottom, theme.ink, { size: 13, weight: 600, anchor: 'middle' })]),
  text(0, 34, 'SDK version', theme.ink, { weight: 600 }),
  ...rows.flatMap(({ from, to, cells }, row) => {
    const y = 50 + row * 32;
    return [`<line x1="0" x2="${W}" y1="${y - 4}" y2="${y - 4}" stroke="${theme.line}"/>`, text(0, y + 17, from === to ? from : `${from} – ${to}`, theme.ink),
      ...cells.flatMap((verdict, i) => {
        const x = column(i);
        if (verdict === 'absent') return [`<path d="M${x - 6} ${y + 12}h12" stroke="${theme.quiet}" stroke-width="2" stroke-linecap="round"/>`];
        const failed = verdict === 'broken';
        const mark = failed ? `<path d="M${x - 5} ${y + 7}l10 10m0 -10l-10 10" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>` : `<path d="M${x - 5.5} ${y + 12}l4 4.5l7.5 -9" fill="none" stroke="${theme.check}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
        return [box(x - 36, y, 72, 24, failed ? theme.bad : theme.faint, 4), mark];
      })];
  }),
  box(0, 58 + rows.length * 32, 13, 13, theme.bad), text(21, 69 + rows.length * 32, 'Fails', theme.quiet), box(80, 58 + rows.length * 32, 13, 13, theme.faint), text(101, 69 + rows.length * 32, 'Works', theme.quiet),
  `<path d="M166 ${65 + rows.length * 32}h12" stroke="${theme.quiet}" stroke-width="2" stroke-linecap="round"/>`, text(186, 69 + rows.length * 32, 'Not in this version yet, or not tried because it cannot pay', theme.quiet),
]);

// 3. The survey: one square is one project.
const COLORS = { Broken: 'bad', 'At risk': 'some', 'Check by hand': 'other', 'Could not test': 'line', Works: 'good' };
save('survey', 40 + Object.keys(survey.projects).length * 32, (theme) => [
  text(0, 18, `${Object.values(survey.projects).reduce((sum, n) => sum + n, 0)} active public projects on SDK 15 or older, one square each`, theme.ink, { size: 17, weight: 600 }),
  ...Object.entries(survey.projects).flatMap(([name, n], row) => {
    const y = 40 + row * 32;
    return [text(0, y + 16, name, theme.ink), text(150, y + 16, n, theme.ink, { weight: 600, anchor: 'end' }), ...Array.from({ length: n }, (_, i) => box(168 + i * 26, y, 22, 22, theme[COLORS[name]]))];
  }),
]);
