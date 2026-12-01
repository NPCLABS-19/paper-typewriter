export const COLUMNS = 68;
export const TAB_SIZE = 5;
export const STORAGE_KEY = 'paper.typewriter.v1';

/** Soft wraps are layout only; stored lines contain explicit paragraph breaks. */
export function wrapOffsets(line, columns = COLUMNS) {
  const characters = Array.from(line);
  const offsets = [0];
  const width = Math.max(1, Math.floor(columns));
  let contentLength = characters.length;
  while (contentLength && characters[contentLength - 1] === ' ') contentLength--;
  let start = 0;
  while (contentLength - start > width) {
    const limit = start + width;
    let space = limit;
    while (space > start && characters[space] !== ' ') space--;
    start = space > start ? space + 1 : limit;
    offsets.push(start);
  }
  return offsets;
}

export function wrappedPosition(offsets, column, columns = COLUMNS) {
  const row = offsets.findLastIndex(start => start <= column);
  return [Math.min(column - offsets[row], columns), row];
}

/** Text is entered and erased at the current end of the sheet. */
export class Typewriter {
  constructor(saved) {
    this.documents = [];
    this.activeId = '';
    if (saved?.version === 1 && Array.isArray(saved.documents)) {
      this.documents = saved.documents.filter(d => typeof d.id === 'string' && Array.isArray(d.lines))
        .map(restoreDraft);
      this.activeId = saved.activeId;
    }
    if (!this.documents.length) this.newDocument();
    if (!this.documents.some(d => d.id === this.activeId)) this.activeId = this.documents.at(-1).id;
    if (!this.current.lines.length) this.current.lines = [''];
  }
  get current() { return this.documents.find(d => d.id === this.activeId); }
  get row() { return this.current.lines.length - 1; }
  get column() { return Array.from(this.current.lines.at(-1)).length; }
  get text() { return this.current.lines.join('\n'); }
  ribbonAt(row, column) { return this.current.ribbons[row]?.[column] || 'o'; }
  markEdited() {
    const previous=Date.parse(this.current.updated) || 0;
    this.current.updated=new Date(Math.max(Date.now(),previous+1)).toISOString();
  }
  type(char, ribbon = 'o') {
    if (!char || /[\r\n\t\x00-\x1f\x7f]/.test(char)) return { accepted: false };
    char = Array.from(char)[0];
    const column = this.column;
    const marks = this.current.ribbons[this.row] || '';
    this.current.ribbons[this.row] = marks.slice(0,column).padEnd(column,'o') + ribbon;
    this.current.lines[this.row] += char;
    this.markEdited();
    return { accepted: true, char, row: this.row, column: this.column - 1 };
  }
  eraseLast() {
    const line = this.current.lines[this.row];
    if (line.length) {
      const characters = Array.from(line);
      const char = characters.pop();
      this.current.lines[this.row] = characters.join('');
      if (this.current.ribbons[this.row]) this.current.ribbons[this.row] = this.current.ribbons[this.row].slice(0,characters.length);
      this.markEdited();
      return { char, row: this.row, column: characters.length };
    }
    if (this.row === 0) return null;
    this.current.lines.pop();
    this.current.ribbons.length = Math.min(this.current.ribbons.length,this.current.lines.length);
    this.markEdited();
    return { char: '\n' };
  }
  returnCarriage() {
    const distance = this.column;
    this.current.lines.push('');
    this.markEdited();
    return distance;
  }
  tab() {
    const count = TAB_SIZE - this.column % TAB_SIZE;
    return Array.from({length: count}, () => this.type(' '));
  }
  newDocument() {
    const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const number = (this.documents.at(-1)?.number || 0) + 1;
    this.documents.push({ id, number, created: new Date().toISOString(), flowVersion: 1, lines: [''], ribbons: [] });
    this.activeId = id;
    return id;
  }
  select(id) { if (this.documents.some(d => d.id === id)) this.activeId = id; }
  serialize() { return { version: 1, activeId: this.activeId, documents: this.documents }; }
}

function restoreDraft(draft, index) {
  const source = draft.lines.map(line => typeof line === 'string' ? line : '');
  const marks = Array.isArray(draft.ribbons) ? draft.ribbons.map(line => typeof line === 'string' ? line : '') : [];
  const lines = [], ribbons = [];
  source.forEach((line, row) => {
    // The old Selectric always inserted a hard return after its 68th character.
    // Only legacy rows ending in Selectric ink have that generated boundary.
    const automatic = draft.flowVersion !== 1 && row > 0 &&
      Array.from(source[row - 1]).length === COLUMNS && marks[row - 1]?.[COLUMNS - 1] === 's';
    if (automatic) {
      const last = lines.length - 1;
      ribbons[last] = ribbons[last].padEnd(Array.from(lines[last]).length,'o') + (marks[row] || '');
      lines[last] += line;
    } else {
      lines.push(line);
      ribbons.push(marks[row] || '');
    }
  });
  return {id:draft.id,number:Number.isInteger(draft.number) ? draft.number : index + 1,
    created:validTime(draft.created) ? draft.created : new Date().toISOString(),
    updated:validTime(draft.updated) ? draft.updated : undefined,
    flowVersion:1,lines,ribbons};
}

function validTime(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
