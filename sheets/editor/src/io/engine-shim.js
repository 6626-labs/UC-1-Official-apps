// The converter chunk is loaded on demand; it uses the engine already
// loaded by the main bundle (window.SheetsEngine) instead of a second copy.
const E = globalThis.SheetsEngine;
if (!E) throw new Error('Sheets engine not loaded');
export const { Book, Sheet, Cell, snap, MAXR, MAXC, colIndex, colName, parseRange, rangeName, isErr, errorFromCode, ERR, dateToSerial, shiftFormula, tokenize, BUILTIN } = E;
