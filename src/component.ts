// Vue, Svelte and Astro files keep their code next to markup that TypeScript cannot read, so it gets only the code,
// under a name of its own. Everything else becomes spaces: each line and position is still the one in the file.
const COMPONENT = /\.(vue|svelte|astro)$/;
/** The code between `---` lines at the start of an Astro file, a comment, or a script with its attributes. */
const PARTS = /^\s*---(.*?\n)\s*---|<!--.*?-->|<script((?:"[^"]*"|'[^']*'|[^>"'])*)>(.*?)<\/script\s*>/gdis;

/** What TypeScript reads for a file: the file itself, or the code in a component. */
export function codeOf(file: string, text: string): { name: string; text: string }[] {
  if (!COMPONENT.test(file)) return [{ name: file, text }];
  const parts = [...text.matchAll(PARTS)].filter(({ indices }) => indices![1] ?? indices![3]);
  const keep = (own: typeof parts) => {
    const spans = own.map(({ indices }) => (indices![1] ?? indices![3])!);
    return text.replace(/[^\r\n]/g, (char, at: number) => (spans.some(([start, end]) => at >= start && at < end) ? char : ' '));
  };
  // Each script of an Astro page has its own variables. In Vue and Svelte they share them.
  if (file.endsWith('.astro')) return parts.map((part, i) => ({ name: `${file}.script${i}.ts`, text: keep([part]) }));
  const language = parts.map((part) => /\blang=["']?([jt]sx?)/.exec(part[2] ?? '')?.[1]).find(Boolean) ?? 'js';
  return parts.length ? [{ name: `${file}.script.${language}`, text: keep(parts) }] : [];
}

/** The file on disk that a name from `codeOf` stands for. */
export const fileOf = (name: string): string => name.replace(/(\.(?:vue|svelte|astro))\.script\d*\.[jt]sx?$/, '$1');
