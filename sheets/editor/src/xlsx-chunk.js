// Lazily loaded: the Excel and OpenDocument converter.
import { readXlsx, writeXlsx } from './io/xlsx.js';
import { readOds } from './io/ods.js';
window.SheetsXlsx = { readXlsx, writeXlsx, readOds };
