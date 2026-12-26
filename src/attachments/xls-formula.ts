/**
 * The formulas of an old Excel file (.xls): it keeps them as steps of a calculator, first the numbers and cells, then what
 * is done with them. Here they become what a person would type: =SUM(B2:B10)*1.2
 */
import { colName } from './office.js';

/** Excel's own functions by their numbers: "name" or "name/how many values it takes" when that is fixed; a number says where to go on */
const FUNCTIONS =
  'COUNT,IF,ISNA/1,ISERROR/1,SUM,AVERAGE,MIN,MAX,ROW,COLUMN,NA/0,NPV,STDEV,DOLLAR,FIXED,SIN/1,COS/1,TAN/1,ATAN/1,PI/0,SQRT/1,EXP/1,LN/1,LOG10/1,ABS/1,' +
  'INT/1,SIGN/1,ROUND/2,LOOKUP,INDEX,REPT/2,MID/3,LEN/1,VALUE/1,TRUE/0,FALSE/0,AND,OR,NOT/1,MOD/2,DCOUNT/3,DSUM/3,DAVERAGE/3,DMIN/3,DMAX/3,DSTDEV/3,VAR,' +
  'DVAR/3,TEXT/2,LINEST,TREND,LOGEST,GROWTH,GOTO/1,55 RETURN/1,PV,FV,NPER,PMT,RATE,MIRR/3,IRR,RAND/0,MATCH,DATE/3,TIME/3,DAY/1,MONTH/1,YEAR/1,WEEKDAY,' +
  'HOUR/1,MINUTE/1,SECOND/1,NOW/0,AREAS/1,ROWS/1,COLUMNS/1,OFFSET,ABSREF/2,RELREF/2,ARGUMENT,SEARCH,TRANSPOSE/1,ERROR,STEP/0,TYPE/1,97 ATAN2/2,ASIN/1,' +
  'ACOS/1,CHOOSE,HLOOKUP,VLOOKUP,105 ISREF/1,109 LOG,EXEC,CHAR/1,LOWER/1,UPPER/1,PROPER/1,LEFT,RIGHT,EXACT/2,TRIM/1,REPLACE/4,SUBSTITUTE,CODE/1,124 FIND,' +
  'CELL,ISERR/1,ISTEXT/1,ISNUMBER/1,ISBLANK/1,T/1,N/1,140 DATEVALUE/1,TIMEVALUE/1,SLN/3,SYD/4,DDB,148 INDIRECT,150 CALL,162 CLEAN/1,MDETERM/1,MINVERSE/1,' +
  'MMULT/2,167 IPMT,PPMT,COUNTA,183 PRODUCT,FACT/1,GET.CELL,GET.WORKSPACE/1,GET.WINDOW,GET.DOCUMENT,DPRODUCT/3,ISNONTEXT/1,193 STDEVP,VARP,DSTDEVP/3,' +
  'DVARP/3,TRUNC,ISLOGICAL/1,DCOUNTA/3,204 USDOLLAR,FINDB,SEARCHB,REPLACEB/4,LEFTB,RIGHTB,MIDB/3,LENB/1,ROUNDUP/2,ROUNDDOWN/2,ASC/1,DBCS/1,RANK,' +
  '219 ADDRESS,DAYS360,TODAY/0,VDB,225 END.IF/0,227 MEDIAN,SUMPRODUCT,SINH/1,COSH/1,TANH/1,ASINH/1,ACOSH/1,ATANH/1,DGET/3,238 LAST.ERROR/0,244 INFO/1,' +
  '247 DB,252 FREQUENCY/2,257 EVALUATE/1,261 ERROR.TYPE/1,APP.TITLE,WINDOW.TITLE,SAVE.TOOLBAR,ENABLE.TOOL/3,PRESS.TOOL/3,REGISTER.ID,GET.WORKBOOK,AVEDEV,' +
  'BETADIST,GAMMALN/1,BETAINV,BINOMDIST/4,CHIDIST/2,CHIINV/2,COMBIN/2,CONFIDENCE/3,CRITBINOM/3,EVEN/1,EXPONDIST/3,FDIST/3,FINV/3,FISHER/1,FISHERINV/1,' +
  'FLOOR/2,GAMMADIST/4,GAMMAINV/3,CEILING/2,HYPGEOMDIST/4,LOGNORMDIST/3,LOGINV/3,NEGBINOMDIST/3,NORMDIST/4,NORMSDIST/1,NORMINV/3,NORMSINV/1,STANDARDIZE/3,' +
  'ODD/1,PERMUT/2,POISSON/3,TDIST/3,WEIBULL/4,SUMXMY2/2,SUMX2MY2/2,SUMX2PY2/2,CHITEST/2,CORREL/2,COVAR/2,FORECAST/3,FTEST/2,INTERCEPT/2,PEARSON/2,RSQ/2,' +
  'STEYX/2,SLOPE/2,TTEST/4,PROB,DEVSQ,GEOMEAN,HARMEAN,SUMSQ,KURT,SKEW,ZTEST,LARGE/2,SMALL/2,QUARTILE/2,PERCENTILE/2,PERCENTRANK,MODE,TRIMMEAN/2,TINV/2,' +
  '336 CONCATENATE,POWER/2,342 RADIANS/1,DEGREES/1,SUBTOTAL,SUMIF,COUNTIF/2,COUNTBLANK/1,350 ISPMT/4,DATEDIF/3,DATESTRING/1,NUMBERSTRING/2,ROMAN,' +
  '358 GETPIVOTDATA,HYPERLINK,PHONETIC/1,AVERAGEA,MAXA,MINA,STDEVPA,VARPA,STDEVA,VARA,' +
  'BAHTTEXT/1,THAIDAYOFWEEK/1,THAIDIGIT/1,THAIMONTHOFYEAR/1,THAINUMSOUND/1,THAINUMSTRING/1,THAISTRINGLENGTH/1,ISTHAIDIGIT/1,ROUNDBAHTDOWN/1,ROUNDBAHTUP/1,' +
  'THAIYEAR/1,RTD';
const BY_NUMBER = new Map<number, { name: string; takes?: number }>();
let no = 0;
for (const f of FUNCTIONS.split(',')) {
  const [, from, name, takes] = /^(?:(\d+) )?([^/]+)(?:\/(\d+))?$/.exec(f)!;
  if (from) no = Number(from);
  BY_NUMBER.set(no++, { name, ...(takes ? { takes: Number(takes) } : {}) });
}

export const ERRORS: Record<number, string> = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A' };
const BETWEEN: Record<number, string> = { 3: '+', 4: '-', 5: '*', 6: '/', 7: '^', 8: '&', 9: '<', 10: '<=', 11: '=', 12: '>=', 13: '>', 14: '<>', 15: ' ', 16: ',', 17: ':' };

/** what a formula can name besides cells */
export interface Names {
  /** Excel 5 and 95 write cells and texts otherwise */
  old: boolean;
  text(b: Uint8Array): string;
  /** a name given to cells or to a value, by its number (the first is 1) */
  name(n: number): string | undefined;
  /** what stands before a cell of another sheet: "Rates!" */
  sheet(n: number): string | undefined;
  /** a function or a name of another file, or of an add-in */
  outside(n: number, name: number): string | undefined;
  /** the sheet's own name, by its place in the file */
  own(from: number, to: number): string | undefined;
}

const quoted = (name: string): string => (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && !/^[a-z]{1,3}\d+$/i.test(name) ? name : `'${name.replaceAll("'", "''")}'`);
/** "Rates!", "'My sheet'!", "'[prices.xls]Sheet1'!", "Jan:Mar!" */
export const before = (first: string, last = first, file = ''): string => `${quoted(`${file ? `[${file}]` : ''}${first}${last === first ? '' : `:${last}`}`)}!`;

/** the formula as text; undefined when there is a step in it that is not known here */
export function formulaText(steps: Buffer, values: Buffer, at: { row: number; col: number }, names: Names): string | undefined {
  const { old } = names;
  const s: string[] = [];
  let i = 0;
  let v = 0;
  const pop = (): string => { const x = s.pop(); if (x === undefined) throw new RangeError('no value'); return x; };
  const few = (n: number): string[] => { const l = s.splice(s.length - n, n); if (l.length !== n) throw new RangeError('no value'); return l; };
  const u8 = (): number => steps.readUInt8(i++);
  const u16 = (): number => { i += 2; return steps.readUInt16LE(i - 2); };
  /** a cell: its row and column as numbers, and which of them move along when the formula is filled down */
  const cellOf = (row: number, col: number, from: boolean): { r: number; c: number; rowMoves: boolean; colMoves: boolean } => {
    const flags = old ? row : col;
    const rowMoves = !!(flags & 0x8000);
    const colMoves = !!(flags & 0x4000);
    let r = old ? row & 0x3fff : row;
    let c = col & 0xff;
    // (in a formula shared by many cells: so many rows and columns away from the cell it stands in)
    if (from && rowMoves) r = (at.row + r) & (old ? 0x3fff : 0xffff);
    if (from && colMoves) c = (at.col + c) & 0xff;
    return { r, c, rowMoves, colMoves };
  };
  const rowText = (x: { r: number; rowMoves: boolean }): string => `${x.rowMoves ? '' : '$'}${x.r + 1}`;
  const colText = (x: { c: number; colMoves: boolean }): string => `${x.colMoves ? '' : '$'}${colName(x.c)}`;
  const ref = (from: boolean): string => { const row = u16(); const x = cellOf(row, old ? u8() : u16(), from); return colText(x) + rowText(x); };
  const area = (from: boolean): string => {
    const [r1, r2] = [u16(), u16()];
    const [c1, c2] = old ? [u8(), u8()] : [u16(), u16()];
    const [a, b] = [cellOf(r1, c1, from), cellOf(r2, c2, from)];
    if (a.r === 0 && b.r === (old ? 0x3fff : 0xffff)) return `${colText(a)}:${colText(b)}`;
    if (a.c === 0 && b.c === 0xff) return `${rowText(a)}:${rowText(b)}`;
    return `${colText(a)}${rowText(a)}:${colText(b)}${rowText(b)}`;
  };
  const place = (): string => {
    let where: string | undefined;
    if (old) {
      const file = steps.readInt16LE(i);
      i += 10;
      const [a, b] = [u16(), u16()];
      where = file < 0 ? names.own(a, b) : undefined;
    } else where = names.sheet(u16());
    if (where === undefined) throw new RangeError('no such sheet');
    return where;
  };
  /** a list of values written into the formula: {1,2;3,4} */
  const list = (): string => {
    const cols = (values.readUInt8(v) || (old ? 256 : 0)) + (old ? 0 : 1);
    const rows = values.readUInt16LE(v + 1) + (old ? 0 : 1);
    v += 3;
    if (cols * rows > values.length) throw new RangeError('too many values');
    return `{${Array.from({ length: rows }, () => Array.from({ length: cols }, () => {
      const kind = values.readUInt8(v++);
      if (kind === 2) {
        const n = old ? values.readUInt8(v) : values.readUInt16LE(v);
        const wide = !old && values.readUInt8(v + 2) & 1;
        v += old ? 1 : 3;
        const b = values.subarray(v, v += wide ? n * 2 : n);
        return `"${(old ? names.text(b) : wide ? b.toString('utf16le') : b.toString('latin1')).replaceAll('"', '""')}"`;
      }
      v += 8;
      return kind === 1 ? String(values.readDoubleLE(v - 8)) : kind === 4 ? (values[v - 8] ? 'TRUE' : 'FALSE') : kind === 16 ? ERRORS[values[v - 8]] ?? '#N/A' : '';
    }).join(',')).join(';')}}`;
  };
  try {
    while (i < steps.length) {
      const step = u8();
      if (BETWEEN[step]) { const b = pop(); s.push(`${pop()}${BETWEEN[step]}${b}`); continue; }
      // (0x24, 0x44 and 0x64 are the same: a cell, for its value or for itself)
      switch (step < 0x20 ? step : (step & 0x1f) | 0x20) {
        case 0x12: s.push(`+${pop()}`); break;
        case 0x13: s.push(`-${pop()}`); break;
        case 0x14: s.push(`${pop()}%`); break;
        case 0x15: s.push(`(${pop()})`); break;
        case 0x16: s.push(''); break;
        case 0x17: {
          const n = u8();
          const wide = !old && u8() & 1;
          const b = steps.subarray(i, i += wide ? n * 2 : n);
          s.push(`"${(old ? names.text(b) : wide ? b.toString('utf16le') : b.toString('latin1')).replaceAll('"', '""')}"`);
          break;
        }
        case 0x19: {
          const kind = u8();
          const n = u16();
          if (kind & 0x04) i += (n + 1) * 2; // (CHOOSE: where each of its values begins)
          else if (kind & 0x10) s.push(`SUM(${pop()})`);
          break;
        }
        case 0x1c: s.push(ERRORS[u8()] ?? '#N/A'); break;
        case 0x1d: s.push(u8() ? 'TRUE' : 'FALSE'); break;
        case 0x1e: s.push(String(u16())); break;
        case 0x1f: s.push(String(steps.readDoubleLE(i))); i += 8; break;
        case 0x20: s.push(list()); i += 7; break;
        case 0x21: { const f = BY_NUMBER.get(u16()); if (!f || f.takes === undefined) return undefined; s.push(`${f.name}(${few(f.takes).join(',')})`); break; }
        case 0x22: {
          const n = u8() & 0x7f;
          const which = u16() & 0x7fff;
          const given = few(n);
          // (255: a function that is not Excel's own, or a later Excel's: its name is the first value)
          const name = which === 255 ? given.shift()?.replace(/^_xl(?:fn|l)\./, '') : BY_NUMBER.get(which)?.name;
          if (!name) return undefined;
          s.push(`${name}(${given.join(',')})`);
          break;
        }
        case 0x23: { const n = names.name(u16()); i += old ? 12 : 2; if (!n) return undefined; s.push(n); break; }
        case 0x24: s.push(ref(false)); break;
        case 0x25: s.push(area(false)); break;
        // (areas joined to one: which they come to stands among the values, before those of a list)
        case 0x26: i += 6; if (v + 2 <= values.length) v += 2 + values.readUInt16LE(v) * (old ? 6 : 8); break;
        case 0x27: case 0x28: i += 6; break;
        case 0x29: i += 2; break;
        case 0x2a: s.push('#REF!'); i += old ? 3 : 4; break;
        case 0x2b: s.push('#REF!'); i += old ? 6 : 8; break;
        case 0x2c: s.push(ref(true)); break;
        case 0x2d: s.push(area(true)); break;
        case 0x39: {
          if (old) return undefined;
          const file = u16();
          const n = names.outside(file, u16());
          i += 2;
          if (!n) return undefined;
          s.push(n);
          break;
        }
        case 0x3a: { const w = place(); s.push(w + ref(false)); break; }
        case 0x3b: { const w = place(); s.push(w + area(false)); break; }
        case 0x3c: s.push('#REF!'); i += old ? 17 : 6; break;
        case 0x3d: s.push('#REF!'); i += old ? 20 : 10; break;
        default: return undefined;
      }
    }
  } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_OUT_OF_RANGE') return undefined;
    throw e;
  }
  return s.length === 1 ? s[0] : undefined;
}
