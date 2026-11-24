/** SQLite LOWER only folds ASCII. Fold the Unicode case pairs present in the
 * query, then use INSTR with a bound literal instead of LIKE/GLOB (D1 caps their
 * patterns at 50 bytes). columnSql must be a trusted, code-owned column name.
 * Batches keep SQL parser nesting shallow even for a 100-character query.
 */
export function caseFoldSearchSql(columnSql: string, query: string): string {
  const pairs = new Map<string, string>();
  for (const character of query.toLocaleLowerCase("ru")) {
    const upper = character.toLocaleUpperCase("ru");
    if (character !== upper && character.charCodeAt(0) > 127 && Array.from(upper).length === 1) {
      pairs.set(upper, character);
    }
  }
  if (!pairs.size) return `lower(coalesce(${columnSql}, ''))`;
  const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const entries = [...pairs];
  const stages = [`fold0(value) AS (SELECT lower(coalesce(${columnSql}, '')))`];
  for (let start = 0; start < entries.length; start += 12) {
    let expression = "value";
    for (const [upper, lower] of entries.slice(start, start + 12)) {
      expression = `replace(${expression}, ${literal(upper)}, ${literal(lower)})`;
    }
    const previous = stages.length - 1;
    stages.push(`fold${previous + 1}(value) AS (SELECT ${expression} FROM fold${previous})`);
  }
  return `(WITH ${stages.join(", ")} SELECT value FROM fold${stages.length - 1})`;
}
