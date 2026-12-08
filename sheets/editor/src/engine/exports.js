// What the lazily loaded converter chunk needs from the engine.
import { Book, Sheet, Cell, snap } from './book.js';
import { MAXR, MAXC, colIndex, colName, parseRange, rangeName, isErr, errorFromCode, ERR, dateToSerial } from './core.js';
import { shiftFormula, tokenize } from './parser.js';
import { BUILTIN } from './numfmt.js';
export const SheetsEngine = { Book, Sheet, Cell, snap, MAXR, MAXC, colIndex, colName, parseRange, rangeName, isErr, errorFromCode, ERR, dateToSerial, shiftFormula, tokenize, BUILTIN };
