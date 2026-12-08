// Short help for the formula autocomplete, argument hints and the function
// browser: "arguments|what it does". Optional arguments are in brackets.
const D = `
Math
ABS=number|Absolute value of a number.
AGGREGATE=function_num, options, ref1, [ref2], …|An aggregate that can ignore errors and hidden rows.
CEILING=number, significance|Rounds up to a multiple of significance.
CEILING.MATH=number, [significance], [mode]|Rounds up to the nearest integer or multiple.
COMBIN=number, number_chosen|Number of combinations.
EVEN=number|Rounds up to the nearest even integer.
EXP=number|e raised to a power.
FACT=number|Factorial.
FLOOR=number, significance|Rounds down to a multiple of significance.
FLOOR.MATH=number, [significance], [mode]|Rounds down to the nearest integer or multiple.
GCD=number1, [number2], …|Greatest common divisor.
INT=number|Rounds down to the nearest integer.
LCM=number1, [number2], …|Least common multiple.
LN=number|Natural logarithm.
LOG=number, [base]|Logarithm to a base (10 by default).
LOG10=number|Base-10 logarithm.
MDETERM=array|Determinant of a matrix.
MINVERSE=array|Inverse of a matrix.
MMULT=array1, array2|Matrix product.
MOD=number, divisor|Remainder after division.
MROUND=number, multiple|Rounds to the nearest multiple.
ODD=number|Rounds up to the nearest odd integer.
PI=|The number π.
POWER=number, power|A number raised to a power.
PRODUCT=number1, [number2], …|Multiplies numbers.
QUOTIENT=numerator, denominator|Integer part of a division.
RAND=|Random number between 0 and 1.
RANDARRAY=[rows], [columns], [min], [max], [whole_number]|An array of random numbers.
RANDBETWEEN=bottom, top|Random integer between two numbers.
ROMAN=number|Roman numeral as text.
ROUND=number, num_digits|Rounds to a number of digits.
ROUNDDOWN=number, num_digits|Rounds towards zero.
ROUNDUP=number, num_digits|Rounds away from zero.
SEQUENCE=rows, [columns], [start], [step]|A list of sequential numbers.
SIGN=number|Sign of a number: 1, 0 or -1.
SQRT=number|Square root.
SUBTOTAL=function_num, ref1, [ref2], …|A subtotal that skips filtered rows.
SUM=number1, [number2], …|Adds numbers.
SUMIF=range, criteria, [sum_range]|Adds the cells that meet a condition.
SUMIFS=sum_range, criteria_range1, criteria1, …|Adds the cells that meet several conditions.
SUMPRODUCT=array1, [array2], …|Sum of the products of corresponding values.
SUMSQ=number1, [number2], …|Sum of squares.
TRUNC=number, [num_digits]|Cuts off the decimal part.
SIN=number|Sine of an angle in radians.
COS=number|Cosine of an angle in radians.
TAN=number|Tangent of an angle in radians.
ATAN2=x_num, y_num|Arctangent from x and y coordinates.
DEGREES=angle|Radians to degrees.
RADIANS=angle|Degrees to radians.
Statistical
AVERAGE=number1, [number2], …|Arithmetic mean.
AVERAGEA=value1, [value2], …|Mean counting text as 0 and TRUE as 1.
AVERAGEIF=range, criteria, [average_range]|Mean of the cells that meet a condition.
AVERAGEIFS=average_range, criteria_range1, criteria1, …|Mean of the cells that meet several conditions.
CORREL=array1, array2|Correlation coefficient.
COUNT=value1, [value2], …|Counts the numbers.
COUNTA=value1, [value2], …|Counts the cells that are not empty.
COUNTBLANK=range|Counts empty cells.
COUNTIF=range, criteria|Counts the cells that meet a condition.
COUNTIFS=criteria_range1, criteria1, …|Counts the cells that meet several conditions.
FORECAST.LINEAR=x, known_ys, known_xs|A future value along a linear trend.
FREQUENCY=data_array, bins_array|How often values occur within ranges.
GEOMEAN=number1, [number2], …|Geometric mean.
LARGE=array, k|The k-th largest value.
MAX=number1, [number2], …|Largest value.
MAXIFS=max_range, criteria_range1, criteria1, …|Largest value meeting conditions.
MEDIAN=number1, [number2], …|Middle value.
MIN=number1, [number2], …|Smallest value.
MINIFS=min_range, criteria_range1, criteria1, …|Smallest value meeting conditions.
MODE.SNGL=number1, [number2], …|Most frequent value.
NORM.DIST=x, mean, standard_dev, cumulative|Normal distribution.
NORM.INV=probability, mean, standard_dev|Inverse of the normal distribution.
PERCENTILE.INC=array, k|The k-th percentile (0 to 1 inclusive).
QUARTILE.INC=array, quart|Quartile of a data set.
RANK.EQ=number, ref, [order]|Rank of a number in a list.
SLOPE=known_ys, known_xs|Slope of the regression line.
SMALL=array, k|The k-th smallest value.
STDEV.P=number1, [number2], …|Standard deviation of a population.
STDEV.S=number1, [number2], …|Standard deviation of a sample.
T.TEST=array1, array2, tails, type|Probability from Student's t-test.
TREND=known_ys, [known_xs], [new_xs], [const]|Values along a linear trend.
VAR.P=number1, [number2], …|Variance of a population.
VAR.S=number1, [number2], …|Variance of a sample.
Text
CHAR=number|Character from a code.
CLEAN=text|Removes non-printing characters.
CODE=text|Code of the first character.
CONCAT=text1, [text2], …|Joins text from ranges and values.
CONCATENATE=text1, [text2], …|Joins text.
EXACT=text1, text2|TRUE when two texts are identical (case-sensitive).
FIND=find_text, within_text, [start_num]|Position of text (case-sensitive).
FIXED=number, [decimals], [no_commas]|A number as text with fixed decimals.
LEFT=text, [num_chars]|First characters of text.
LEN=text|Number of characters.
LOWER=text|Lower case.
MID=text, start_num, num_chars|Characters from the middle of text.
NUMBERVALUE=text, [decimal_separator], [group_separator]|Text to a number, any locale.
PROPER=text|Capitalises each word.
REGEXEXTRACT=text, pattern, [return_mode], [case_sensitivity]|Text matching a regular expression.
REGEXREPLACE=text, pattern, replacement, [occurrence], [case_sensitivity]|Replaces text matching a regular expression.
REGEXTEST=text, pattern, [case_sensitivity]|TRUE when text matches a regular expression.
REPLACE=old_text, start_num, num_chars, new_text|Replaces part of text by position.
REPT=text, number_times|Repeats text.
RIGHT=text, [num_chars]|Last characters of text.
SEARCH=find_text, within_text, [start_num]|Position of text (wildcards, any case).
SUBSTITUTE=text, old_text, new_text, [instance_num]|Replaces text by content.
TEXT=value, format_text|A number formatted as text.
TEXTAFTER=text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]|Text after a delimiter.
TEXTBEFORE=text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]|Text before a delimiter.
TEXTJOIN=delimiter, ignore_empty, text1, [text2], …|Joins text with a delimiter.
TEXTSPLIT=text, col_delimiter, [row_delimiter], [ignore_empty], [match_mode], [pad_with]|Splits text into rows and columns.
TRIM=text|Removes extra spaces.
UPPER=text|Upper case.
VALUE=text|Text to a number.
Date and time
DATE=year, month, day|A date from its parts.
DATEDIF=start_date, end_date, unit|Difference between dates in "Y", "M", "D", "MD", "YM" or "YD".
DATEVALUE=date_text|Date text to a serial number.
DAY=serial_number|Day of the month.
DAYS=end_date, start_date|Days between two dates.
EDATE=start_date, months|Same day some months away.
EOMONTH=start_date, months|Last day of a month some months away.
HOUR=serial_number|Hour of a time.
ISOWEEKNUM=date|ISO week number.
MINUTE=serial_number|Minute of a time.
MONTH=serial_number|Month of a date.
NETWORKDAYS=start_date, end_date, [holidays]|Working days between dates.
NETWORKDAYS.INTL=start_date, end_date, [weekend], [holidays]|Working days with custom weekends.
NOW=|Current date and time.
SECOND=serial_number|Second of a time.
TIME=hour, minute, second|A time from its parts.
TIMEVALUE=time_text|Time text to a fraction of a day.
TODAY=|Today's date.
WEEKDAY=serial_number, [return_type]|Day of the week as a number.
WEEKNUM=serial_number, [return_type]|Week number in the year.
WORKDAY=start_date, days, [holidays]|Date some working days away.
WORKDAY.INTL=start_date, days, [weekend], [holidays]|Working day with custom weekends.
YEAR=serial_number|Year of a date.
YEARFRAC=start_date, end_date, [basis]|Fraction of a year between dates.
Lookup and reference
ADDRESS=row_num, column_num, [abs_num], [a1], [sheet_text]|A cell address as text.
CHOOSE=index_num, value1, [value2], …|Picks a value from a list.
CHOOSECOLS=array, col_num1, [col_num2], …|Columns from an array.
CHOOSEROWS=array, row_num1, [row_num2], …|Rows from an array.
COLUMN=[reference]|Column number.
COLUMNS=array|Number of columns.
DROP=array, rows, [columns]|An array without its first or last rows/columns.
FILTER=array, include, [if_empty]|Rows that meet a condition.
HLOOKUP=lookup_value, table_array, row_index_num, [range_lookup]|Looks across the top row.
HSTACK=array1, [array2], …|Arrays side by side.
INDEX=array, row_num, [column_num]|Value at a position.
INDIRECT=ref_text, [a1]|A reference from text.
LOOKUP=lookup_value, lookup_vector, [result_vector]|Approximate lookup in a sorted list.
MATCH=lookup_value, lookup_array, [match_type]|Position of a value in a list.
OFFSET=reference, rows, cols, [height], [width]|A reference moved from another.
ROW=[reference]|Row number.
ROWS=array|Number of rows.
SORT=array, [sort_index], [sort_order], [by_col]|Sorts an array.
SORTBY=array, by_array1, [sort_order1], …|Sorts by other arrays.
TAKE=array, rows, [columns]|First or last rows/columns.
TOCOL=array, [ignore], [scan_by_column]|An array as one column.
TOROW=array, [ignore], [scan_by_column]|An array as one row.
TRANSPOSE=array|Swaps rows and columns.
UNIQUE=array, [by_col], [exactly_once]|Distinct values.
VLOOKUP=lookup_value, table_array, col_index_num, [range_lookup]|Looks down the first column.
VSTACK=array1, [array2], …|Arrays on top of each other.
XLOOKUP=lookup_value, lookup_array, return_array, [if_not_found], [match_mode], [search_mode]|Finds a value and returns the matching item.
XMATCH=lookup_value, lookup_array, [match_mode], [search_mode]|Position of a value, with modern options.
Logical
AND=logical1, [logical2], …|TRUE when all are true.
IF=logical_test, [value_if_true], [value_if_false]|One value when a condition is true, another when not.
IFERROR=value, value_if_error|A value, or another when it is an error.
IFNA=value, value_if_na|A value, or another when it is #N/A.
IFS=logical_test1, value_if_true1, …|The value of the first true condition.
LAMBDA=[parameter1], …, calculation|A reusable custom function.
LET=name1, value1, …, calculation|Names values inside a formula.
MAP=array1, …, lambda|Applies a LAMBDA to each value.
NOT=logical|Reverses TRUE and FALSE.
OR=logical1, [logical2], …|TRUE when any is true.
REDUCE=initial_value, array, lambda|Reduces an array to one value.
SWITCH=expression, value1, result1, …, [default]|Matches a value against a list.
XOR=logical1, [logical2], …|Exclusive or.
Information
CELL=info_type, [reference]|Information about a cell.
ERROR.TYPE=error_val|Number of an error type.
ISBLANK=value|TRUE when empty.
ISERROR=value|TRUE for any error.
ISFORMULA=reference|TRUE when the cell has a formula.
ISNUMBER=value|TRUE for numbers.
ISTEXT=value|TRUE for text.
NA=|The #N/A error.
TYPE=value|Type of a value.
Financial
CUMIPMT=rate, nper, pv, start_period, end_period, type|Interest paid between two periods.
CUMPRINC=rate, nper, pv, start_period, end_period, type|Principal paid between two periods.
DB=cost, salvage, life, period, [month]|Fixed-declining balance depreciation.
DDB=cost, salvage, life, period, [factor]|Double-declining balance depreciation.
EFFECT=nominal_rate, npery|Effective annual interest rate.
FV=rate, nper, pmt, [pv], [type]|Future value of an investment.
IPMT=rate, per, nper, pv, [fv], [type]|Interest part of a payment.
IRR=values, [guess]|Internal rate of return.
MIRR=values, finance_rate, reinvest_rate|Modified internal rate of return.
NOMINAL=effect_rate, npery|Nominal annual interest rate.
NPER=rate, pmt, pv, [fv], [type]|Number of periods.
NPV=rate, value1, [value2], …|Net present value.
PMT=rate, nper, pv, [fv], [type]|Payment for a loan.
PPMT=rate, per, nper, pv, [fv], [type]|Principal part of a payment.
PV=rate, nper, pmt, [fv], [type]|Present value.
RATE=nper, pmt, pv, [fv], [type], [guess]|Interest rate per period.
SLN=cost, salvage, life|Straight-line depreciation.
SYD=cost, salvage, life, per|Sum-of-years' digits depreciation.
XIRR=values, dates, [guess]|Internal rate of return for irregular cash flows.
XNPV=rate, values, dates|Net present value for irregular cash flows.
Engineering
BIN2DEC=number|Binary to decimal.
CONVERT=number, from_unit, to_unit|Converts between units.
DEC2BIN=number, [places]|Decimal to binary.
DEC2HEX=number, [places]|Decimal to hexadecimal.
HEX2DEC=number|Hexadecimal to decimal.
Database
DAVERAGE=database, field, criteria|Average of matching records.
DCOUNT=database, field, criteria|Counts matching numbers.
DGET=database, field, criteria|The one matching value.
DMAX=database, field, criteria|Largest matching value.
DMIN=database, field, criteria|Smallest matching value.
DSUM=database, field, criteria|Sum of matching records.
`;

export const DOCS = new Map();
export const CATEGORIES = [];
let cat = 'Other';
for (const line of D.trim().split('\n')) {
  const i = line.indexOf('=');
  if (i < 0) { cat = line.trim(); CATEGORIES.push(cat); continue; }
  const name = line.slice(0, i), [args, desc] = line.slice(i + 1).split('|');
  DOCS.set(name, { name, args: args ? args.split(', ') : [], desc, cat });
}
CATEGORIES.push('Other');

export function docFor(name, def) {
  const d = DOCS.get(name);
  if (d) return d;
  // Generic help from the registry's arity.
  if (!def) return null;
  const args = [];
  const n = Math.min(def.max, Math.max(def.min, def.kinds.length));
  for (let i = 0; i < n; i++) args.push(i < def.min ? 'value' + (i + 1) : '[value' + (i + 1) + ']');
  if (def.repeat) args.push('…');
  return { name, args, desc: '', cat: 'Other' };
}
