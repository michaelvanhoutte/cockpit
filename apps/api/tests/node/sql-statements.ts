/**
 * What SQLite's own parser knows about a text and `node:sqlite` does not say:
 * where each statement ends, and how many values it takes. Node runs the first
 * statement of a text and drops the rest, and reads a value nobody gave as
 * NULL; Cloudflare runs them all and refuses a wrong count.
 */
export interface Statement {
  readonly sql: string;
  /** How many values it takes. */
  readonly parameters: number;
  /** What it does, as its first word in capitals: `SELECT`, `INSERT`, `CREATE`. A `WITH` is named for the statement it leads into. */
  readonly verb: string;
}

/** Comments, then quoted text and names, then parameters, words and the rest: what a `;` or `?` inside the first two hides behind. */
const TOKENS = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])|(\?\d*|[:@$][A-Za-z_]\w*)|([A-Za-z_]\w*)|(\s+)|([\s\S])/g;

const parsed = new Map<string, readonly Statement[]>();

/** The statements of `text` in order. One that is only a comment is kept with an empty `verb`, since Cloudflare refuses it. */
export function statementsOf(text: string): readonly Statement[] {
  const known = parsed.get(text);
  if (known) return known;
  const statements = split(text);
  parsed.set(text, statements);
  return statements;
}

function split(text: string): Statement[] {
  const statements: Statement[] = [];
  let words: string[] = [];
  let parameters = 0;
  const named = new Set<string>();
  let start = 0;
  /** Open `BEGIN`s and `CASE`s of a trigger, whose body holds semicolons of its own. */
  let depth = 0;

  const close = (end: number) => {
    const sql = text.slice(start, end);
    if (sql.trim() !== '') statements.push({ sql, parameters, verb: verbOf(words) });
    words = [];
    parameters = 0;
    named.clear();
  };

  for (const token of text.matchAll(TOKENS)) {
    const [whole, , , parameter, word, , other] = token;
    if (parameter !== undefined) {
      if (parameter === '?') parameters += 1;
      else if (parameter.startsWith('?')) parameters = Math.max(parameters, Number(parameter.slice(1)));
      else if (!named.has(parameter)) {
        named.add(parameter);
        parameters += 1;
      }
    } else if (word !== undefined) {
      const said = word.toUpperCase();
      words.push(said);
      if (isTrigger(words)) {
        if (said === 'BEGIN' || said === 'CASE') depth += 1;
        if (said === 'END') depth -= 1;
      }
    } else if (other === ';' && depth === 0) {
      close(token.index);
      start = token.index + whole.length;
    }
  }
  close(text.length);
  return statements;
}

const verbOf = (words: readonly string[]) =>
  words[0] === 'WITH' ? (words.find((word) => word === 'INSERT' || word === 'UPDATE' || word === 'DELETE') ?? 'SELECT') : (words[0] ?? '');

const isTrigger = (words: readonly string[]) =>
  words[0] === 'CREATE' && (words[1] === 'TRIGGER' || (words[1]?.startsWith('TEMP') === true && words[2] === 'TRIGGER'));
