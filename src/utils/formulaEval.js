/**
 * Safe recursive-descent arithmetic parser for custom sheet formula columns.
 * Supports [column_key] references, numbers, +, -, *, /, parentheses.
 * Never uses eval() or Function().
 */

function tokenize(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      tokens.push({ type: 'NUM', value: parseFloat(numStr) || 0 });
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ type: ch, value: ch });
      i++;
      continue;
    }
    // Unexpected character -> abort safely
    return null;
  }
  return tokens;
}

function evaluateExpression(expr) {
  const tokens = tokenize(expr);
  if (!tokens || tokens.length === 0) return 0;
  let pos = 0;

  function peek() {
    return tokens[pos];
  }
  function consume() {
    return tokens[pos++];
  }

  function parseExpr() {
    let left = parseTerm();
    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const op = consume().type;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseFactor();
    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const op = consume().type;
      const right = parseFactor();
      if (op === '*') left = left * right;
      else left = right === 0 ? 0 : left / right;
    }
    return left;
  }

  function parseFactor() {
    const t = peek();
    if (!t) return 0;
    if (t.type === '+') {
      consume();
      return parseFactor();
    }
    if (t.type === '-') {
      consume();
      return -parseFactor();
    }
    if (t.type === '(') {
      consume();
      const val = parseExpr();
      if (peek() && peek().type === ')') consume();
      return val;
    }
    if (t.type === 'NUM') {
      consume();
      return t.value;
    }
    return 0;
  }

  const result = parseExpr();
  return Number.isFinite(result) ? Math.round(result * 100) / 100 : 0;
}

function evaluateFormula(formula, rowValues) {
  if (!formula || typeof formula !== 'string') return 0;
  const substituted = formula.replace(/\[([a-zA-Z0-9_]+)\]/g, (_, key) => {
    const raw = rowValues[key];
    const num = parseFloat(raw);
    return Number.isFinite(num) ? String(num) : '0';
  });
  return evaluateExpression(substituted);
}

module.exports = { evaluateFormula };
